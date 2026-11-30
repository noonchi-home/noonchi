// 실제 폰 제어(controller.ts)를 가짜 소켓·가짜 음성 인식·가짜 XR로 돌린다.
// 늘 듣기(AR 중 이어서 듣고, 끝나면 다시 켜고, 명령을 소리로 읽는 동안 멈춤), 명령·질문·승인, 연결·마이크 문제, 시작 위치 맞추기·물건 자리 맞추기,
// 명령 대상 고리(명령이 떠 있을 때 첫 대상 하나)와 조준점(찍기·맞추기 때만)을 본다.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPhoneController, type ControllerDeps, type ControllerDraw } from "../src/phone/controller";
import { handOf, supportText } from "../src/phone/state";
import { PHONE_PROTOCOL } from "../src/phone/protocol";

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket;
  readyState = 0;
  sent: Record<string, any>[] = [];
  private on: Record<string, ((e: any) => void)[]> = {};
  constructor(readonly url: string) { FakeSocket.last = this; }
  addEventListener(t: string, f: (e: any) => void) { (this.on[t] ??= []).push(f); }
  send(d: string) { this.sent.push(JSON.parse(d)); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; for (const f of this.on.open ?? []) f({}); }
  /** 서버가 끊음: close 이벤트까지. */
  drop() { this.readyState = 3; for (const f of this.on.close ?? []) f({}); }
  push(m: unknown) { for (const f of this.on.message ?? []) f({ data: JSON.stringify(m) }); }
}

class Rec {
  static all: Rec[] = [];
  lang = ""; continuous = false; interimResults = true; maxAlternatives = 0;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  started = 0;
  aborted = 0;
  constructor() { Rec.all.push(this); }
  start() { this.started += 1; }
  stop() { this.onend?.(); }
  abort() { this.aborted += 1; this.onend?.(); }
  hear(transcript: string) { this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript }], { isFinal: true })] }); }
  /** 말이 시작됨(인식 speechstart). */
  speechStart() { this.onspeechstart?.(); }
}
const rec = () => Rec.all.at(-1)!;

type Fn = (...a: any[]) => void;
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** 가짜 XR 세션: requestAnimationFrame으로 받은 고리를 step으로 한 번씩 돌린다. */
function fakeSession() {
  const on: Record<string, Fn[]> = {};
  let raf: Fn | null = null;
  return {
    /** 첫 프레임 고리를 받았다(AR 시작이 끝남). */
    looping: () => raf !== null,
    renderState: { baseLayer: { framebuffer: null } },
    updateRenderState() {},
    requestReferenceSpace: async () => ({ addEventListener() {} }),
    requestHitTestSource: async () => ({}),
    addEventListener: (t: string, f: Fn) => { (on[t] ??= []).push(f); },
    requestAnimationFrame(f: Fn) { raf = f; },
    end() { raf = null; for (const f of on.end ?? []) f(); },
    step(time: number, frame: unknown) { const f = raf; raf = null; f?.(time, frame); },
  };
}
/** 조준점이 바닥(0,0,-1)에 닿는 XR 프레임. emulated면 추적 약함. */
const frame = (emulated = false) => ({
  getHitTestResults: () => [{ getPose: () => ({ transform: { position: { x: 0, y: 0, z: -1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }) }],
  getViewerPose: () => ({
    emulatedPosition: emulated,
    transform: { position: { x: 0, y: 1.5, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
    views: [{ projectionMatrix: identity, transform: { inverse: { matrix: identity } } }],
  }),
});
/** hit-test 점이 없고 45° 아래를 보는 XR 프레임: 조준점은 폰 1.5m 아래 어림 바닥 (0, 0, -1.5). */
const looseFloor = () => ({
  getHitTestResults: () => [],
  getViewerPose: () => ({
    emulatedPosition: false,
    transform: { position: { x: 0, y: 1.5, z: 0 }, orientation: { x: -Math.sin(Math.PI / 8), y: 0, z: 0, w: Math.cos(Math.PI / 8) } },
    views: [{ projectionMatrix: identity, transform: { inverse: { matrix: identity } } }],
  }),
});
const gl = { FRAMEBUFFER: 1, COLOR_BUFFER_BIT: 2, bindFramebuffer() {}, clearColor() {}, clear() {} };

const made: { close(): void }[] = [];
beforeEach(() => { Rec.all = []; });
afterEach(() => { while (made.length) made.pop()!.close(); vi.useRealTimers(); });

function make(over: Partial<ControllerDeps> = {}) {
  const spoken: string[] = [];
  const dones: (() => void)[] = [];
  const session = fakeSession();
  const c = createPhoneController({
    location: { protocol: "https:", host: "pc.ts.net:8443", search: "" },
    Socket: FakeSocket, Recognition: Rec as never, speak: (s, done) => { spoken.push(s); dones.push(done); },
    secure: true, xr: { isSessionSupported: async () => true },
    arDeps: { xr: () => ({ requestSession: async () => session }), gl: () => gl, layer: () => ({}), binding: () => null },
    ...over,
  });
  made.push(c);
  const ws = FakeSocket.last;
  ws.open();
  const sent = () => ws.sent.filter((m) => m.type !== "clock" && m.type !== "hello");
  const drawn: string[] = [];
  const marks: { id: string; label: string }[][] = [];
  const draw: ControllerDraw = { start: () => drawn.push("start"), aim: (on) => drawn.push(`aim ${on}`), hit: () => {}, marks: (m) => marks.push(m) };
  c.attach(document.createElement("div"), draw);
  /** AR을 연다(가짜 세션). */
  const startAr = async () => {
    c.actions.startAr();
    await vi.waitFor(() => expect(session.looping()).toBe(true));
  };
  return { c, ws, spoken, dones, sent, session, drawn, marks, startAr };
}
const START = { label: "거실·복도 테이블 앞", facing: "거실·복도 TV수납장" };
/** 서버 status.sync(src/phone/session.ts SyncStatus). */
const sync = (over: Record<string, unknown> = {}) => ({ state: "none", source: null, start: START, started: false, anchors: 0, wall_points: 0, residual_m: null, ...over });
/** 보통 상태: 시작 위치에서 이미 시작했다(시작 위치 맞추기가 저절로 열리지 않는다). */
const status = (over: Record<string, unknown> = {}) => ({ type: "status", aligned: false, sync: sync({ state: "estimated", source: "start", started: true }), ...over });
const done = [{ id: "done", label: "완료" }];
const command = (over: Record<string, unknown> = {}) => ({ type: "command", id: "plan:pam-1", step: "plan:pam-1:2", text: "컵을 들어 주세요", vision: "컵 · 식탁 위", choices: done, target: null, speak: true, ...over });
const CUP = { id: "cup_1", label: "컵", ar: [0, 0, -0.5] };

describe("연결·지원", () => {
  it("독립 영상 페이지를 벗어나면 소켓을 반납하고 뒤로 돌아올 때만 새 소켓을 연다", () => {
    vi.useFakeTimers();
    const {c,ws} = make({location:{protocol:"https:",host:"phone.test",search:"?clip=movie.mp4"}});
    c.setPageActive(false);
    expect(ws.readyState).toBe(3);
    ws.drop();
    vi.advanceTimersByTime(2000);
    expect(FakeSocket.last).toBe(ws);
    c.setPageActive(true);
    const restored = FakeSocket.last;
    expect(restored).not.toBe(ws);
    expect(restored.url).toBe(ws.url);
    c.setPageActive(true);
    expect(FakeSocket.last).toBe(restored);
  });
  it("카메라를 허용한 동안만 가로 잠금을 요청하고 종료하면 푼다", async () => {
    const orientation = { lock: vi.fn(async () => {}), unlock: vi.fn() };
    const { c, startAr } = make({ orientation });
    expect(orientation.lock).not.toHaveBeenCalled();
    await startAr();
    expect(orientation.lock).toHaveBeenCalledExactlyOnceWith("landscape");
    c.stopAr();
    expect(orientation.unlock).toHaveBeenCalledTimes(1);
  });
  it("포털은 첫 호출에 XR을 바로 요청하고 승인 전 소켓을 열지 않으며 중복 호출을 막는다", async () => {
    let grant = (_session: ReturnType<typeof fakeSession>) => {};
    const session = fakeSession();
    const pending = new Promise<ReturnType<typeof fakeSession>>((resolve) => { grant = resolve; });
    const requestSession = vi.fn(() => pending);
    const previousSocket = FakeSocket.last;
    const c = createPhoneController({
      location: { protocol: "https:", host: "hub.example.test", search: "" },
      portal: true, Socket: FakeSocket, Recognition: Rec as never, secure: true, xr: { isSessionSupported: async () => true },
      arDeps: { xr: () => ({ requestSession }), gl: () => gl, layer: () => ({}), binding: () => null },
    });
    made.push(c);
    const overlay = document.createElement("div");
    c.attach(overlay, { start() {}, aim() {}, hit() {}, marks() {} });
    await vi.waitFor(() => expect(c.view().support.kind).toBe("ready"));
    expect(FakeSocket.last).toBe(previousSocket);
    c.actions.startAr();
    c.actions.startAr();
    expect(requestSession).toHaveBeenCalledExactlyOnceWith("immersive-ar", expect.objectContaining({ domOverlay: { root: overlay } }));
    expect(FakeSocket.last).toBe(previousSocket);
    expect(Rec.all).toHaveLength(0);
    grant(session);
    await vi.waitFor(() => expect(session.looping()).toBe(true));
    const ws = FakeSocket.last;
    expect(ws.url).toBe("wss://hub.example.test/mobile/phone-events");
    ws.open();
    expect(ws.sent).toContainEqual(expect.objectContaining({ type: "reset", epoch: expect.any(String) }));
    expect(rec().started).toBe(1);
    session.end();
    expect(c.view().ar).toBe(false);
    expect(ws.readyState).toBe(3);
  });

  it("포털을 떠난 뒤 늦게 승인된 XR 세션은 폰 연결이나 마이크를 시작하기 전에 닫는다", async () => {
    let grant = (_session: ReturnType<typeof fakeSession>) => {};
    const session = fakeSession();
    const end = vi.spyOn(session, "end");
    const pending = new Promise<ReturnType<typeof fakeSession>>((resolve) => { grant = resolve; });
    const previousSocket = FakeSocket.last;
    const c = createPhoneController({
      location: { protocol: "https:", host: "hub.example.test", search: "" },
      portal: true, Socket: FakeSocket, Recognition: Rec as never, secure: true, xr: { isSessionSupported: async () => true },
      arDeps: { xr: () => ({ requestSession: () => pending }), gl: () => gl, layer: () => ({}), binding: () => null },
    });
    c.attach(document.createElement("div"), { start() {}, aim() {}, hit() {}, marks() {} });
    await vi.waitFor(() => expect(c.view().support.kind).toBe("ready"));
    c.actions.startAr();
    c.close();
    grant(session);
    await vi.waitFor(() => expect(end).toHaveBeenCalledOnce());
    expect(FakeSocket.last).toBe(previousSocket);
    expect(Rec.all).toHaveLength(0);
    expect(c.view().ar).toBe(false);
  });

  it("https 주소면 wss로 /phone/events에 붙는다", () => {
    expect(make().ws.url).toBe("wss://pc.ts.net:8443/phone/events");
  });

  it("영상 모드(clip)면 소켓 주소에 그 영상 이름(video=)을 붙인다", () => {
    expect(make({ location: { protocol: "https:", host: "pc.ts.net:8443", search: "?clip=cup-demo.mp4&step=go:table:go.mp4" } }).ws.url)
      .toBe("wss://pc.ts.net:8443/phone/events?video=cup-demo.mp4");
  });

  it("AR 지원: 보안 연결·immersive-ar면 준비, 아니면 그 까닭", async () => {
    const ok = make();
    await vi.waitFor(() => expect(ok.c.view().support).toEqual({ kind: "ready" }));
    expect(make({ secure: false }).c.view().support).toEqual({ kind: "insecure" });
    const none = make({ xr: null });
    await vi.waitFor(() => expect(none.c.view().support).toEqual({ kind: "no-ar" }));
  });

  it("붙으면 connected, 끊기면 false(다시 연결하는 중), 1초 뒤 다시 붙으면 true", () => {
    vi.useFakeTimers();
    const { c, ws } = make();
    expect(c.view().connected).toBe(true);
    ws.drop();
    expect(c.view().connected).toBe(false);
    vi.advanceTimersByTime(1000);
    FakeSocket.last.open();
    expect(c.view().connected).toBe(true);
  });

  it("상태 메시지: 맞춤·위치 맞춤 상태. 오류는 잠깐 알릴 말(4초)", () => {
    vi.useFakeTimers();
    const { c, ws } = make();
    ws.push(status({ aligned: true, sync: sync({ state: "aligned", source: "walls", started: true, wall_points: 60, residual_m: 0.04 }) }));
    expect([c.view().aligned, c.view().sync?.state, c.view().sync?.wallPoints, c.view().sync?.residualM]).toEqual([true, "aligned", 60, 0.04]);
    ws.push(status({ error: "시작 위치가 없어요. 설정 화면에서 시작 위치를 먼저 정해 주세요" }));
    expect(c.view().note).toBe("시작 위치가 없어요. 설정 화면에서 시작 위치를 먼저 정해 주세요");
    vi.advanceTimersByTime(4000);
    expect(c.view().note).toBeNull();
  });
});

describe("늘 듣기", () => {
  it("AR을 열면 듣기를 켜고, 들은 말을 say로 보낸다. 인식이 끝나면 다시 켜고, AR이 끝나면 끈다", async () => {
    vi.useFakeTimers();
    const { c, sent, session, startAr } = make();
    expect(Rec.all).toHaveLength(0);
    await startAr();
    expect(c.view().listening).toBe("on");
    expect(rec().continuous).toBe(true);
    rec().hear("다 했어");
    expect(sent()).toContainEqual({ type: "say", text: "다 했어", at: { kind: "none", pending: [] } });
    rec().stop();
    vi.advanceTimersByTime(300);
    expect(Rec.all).toHaveLength(2);
    session.end();
    expect(c.view().listening).toBe("off");
    expect(rec().aborted).toBe(1);
  });

  it("명령을 소리로 읽는 동안은 듣기를 멈추고, 다 읽으면 다시 켠다. 비전 상태만 바뀐 명령은 읽지 않는다", async () => {
    const { c, ws, spoken, dones, startAr } = make();
    await startAr();
    const first = rec();
    ws.push(command());
    expect(spoken).toEqual(["컵을 들어 주세요"]);
    expect(c.view().listening).toBe("paused");
    expect(first.aborted).toBe(1);
    ws.push(command({ vision: "컵 · 손에 있음", speak: false }));
    expect(spoken).toEqual(["컵을 들어 주세요"]);
    expect(c.view().command?.vision).toBe("컵 · 손에 있음");
    dones[0]!();
    expect(c.view().listening).toBe("on");
    expect(Rec.all).toHaveLength(2);
  });

  it("읽기가 겹치면 마지막 읽기가 끝나야 다시 듣는다. 끝 알림이 안 와도 정해진 시간 뒤 다시 듣는다", async () => {
    vi.useFakeTimers();
    const { c, ws, dones, startAr } = make();
    await startAr();
    ws.push(command());
    ws.push(command({ step: "plan:pam-1:3", text: "싱크대로 가 주세요" }));
    dones[0]!();
    expect(c.view().listening).toBe("paused");
    dones[1]!();
    expect(c.view().listening).toBe("on");
    ws.push(command({ step: "plan:pam-1:4", text: "컵을 싱크대에 넣어 주세요" }));
    expect(c.view().listening).toBe("paused");
    vi.advanceTimersByTime(2000 + "컵을 싱크대에 넣어 주세요".length * 300);
    expect(c.view().listening).toBe("on");
  });

  it("마이크 권한이 없으면 denied(마이크가 꺼져 있어요). micOn이면 다시 켠다", async () => {
    const { c, startAr } = make();
    await startAr();
    rec().onerror!({ error: "not-allowed" });
    rec().onend!();
    expect(c.view().listening).toBe("denied");
    c.actions.micOn();
    expect(c.view().listening).toBe("on");
    expect(Rec.all).toHaveLength(2);
  });

  it("음성 인식이 없는 브라우저는 듣기 꺼짐", async () => {
    const { c, startAr } = make({ Recognition: null });
    await startAr();
    expect(c.view().listening).toBe("off");
  });
});

describe("말의 at: 말할 때 떠 있던 명령과 승인 대기", () => {
  it("새 폰은 열리자마자 판본 hello를 보낸다", () => {
    const { ws } = make();
    expect(ws.sent[0]).toEqual({ type: "hello", protocol: PHONE_PROTOCOL });
  });

  it("말하기 시작할 때(speechstart) 떠 있던 명령을 잡아 그 말을 보낼 때 at으로 싣는다: 그 사이 명령이 바뀌어도 시작 때 명령. 시작 알림 없이 온 말은 보낼 때 명령", async () => {
    vi.useFakeTimers();
    const { ws, sent, startAr } = make();
    await startAr();
    ws.push(command({ speak: false }));
    rec().speechStart();
    ws.push(command({ step: "plan:pam-1:3", text: "싱크대로 가 주세요", speak: false }));
    rec().hear("완료");
    expect(sent().filter((m) => m.type === "say")).toEqual([{ type: "say", text: "완료", at: { kind: "command", id: "plan:pam-1", step: "plan:pam-1:2", pending: [] } }]);
    rec().hear("다 했어");
    expect(sent().filter((m) => m.type === "say").at(-1)).toEqual({ type: "say", text: "다 했어", at: { kind: "command", id: "plan:pam-1", step: "plan:pam-1:3", pending: [] } });
    ws.push({ type: "command_clear" });
    rec().hear("불 꺼 줘");
    expect(sent().filter((m) => m.type === "say").at(-1)).toEqual({ type: "say", text: "불 꺼 줘", at: { kind: "none", pending: [] } });
  });

  it("들은 말을 화면 답 줄에 띄우지 않는다(늘 듣는 폰이 잡은 TV 소리가 「생각 중」으로 뜨지 않게)", async () => {
    vi.useFakeTimers();
    const { c, sent, startAr } = make();
    await startAr();
    rec().hear("오늘 저녁 뉴스입니다");
    expect(sent().filter((m) => m.type === "say").at(-1)).toMatchObject({ text: "오늘 저녁 뉴스입니다" });
    expect(c.view().reply).toBeNull();
  });

  it("승인 대기 목록에 보인 token들을 싣는다: AR 엄지 자리는 맨 앞 대기 하나, 처음 화면(글 입력)은 보인 대기 전부", async () => {
    vi.useFakeTimers();
    const { c, ws, sent, startAr } = make();
    const pend = (token: string) => ({ token, deviceLabel: "현관문", reason: "현관문 잠금 해제", choices: [{ id: "approve", label: "승인" }, { id: "reject", label: "거절" }] });
    ws.push({ type: "reply", text: "", pending: [pend("t1"), pend("t2")] });
    c.actions.say("승인");
    expect(sent().at(-1)).toEqual({ type: "say", text: "승인", at: { kind: "none", pending: ["t1", "t2"] } });
    await startAr();
    rec().hear("승인");
    expect(sent().at(-1)).toEqual({ type: "say", text: "승인", at: { kind: "none", pending: ["t1"] } });
  });
});

describe("소리 차례(sayAloud): 앞 말을 끊지 않고 차례로 읽는다", () => {
  const WARN = "인덕션이 다시 켜졌어요. 꺼 주세요";
  const ASK = "냄비와 상판이 뜨거워져요. 인덕션을 켤까요?";

  it("같은 명령의 재전달·비전 갱신·재접속은 무음이고 새 재안내 번호와 새 단계만 읽는다", () => {
    vi.useFakeTimers();
    const { c, ws, spoken, dones } = make();
    const speech = (revision: number) => ({ speech_id: { boot: "boot", homeEpoch: "목련#1", publisher: "act", revision } });
    ws.push(command(speech(1)));
    ws.push(command(speech(1)));
    dones[0]!();
    ws.push(command({ ...speech(2), vision: "컵 · 손에 있음", speak: false }));
    expect(c.view().command?.vision).toBe("컵 · 손에 있음");
    ws.drop();
    vi.advanceTimersByTime(1000);
    const again = FakeSocket.last;
    again.open();
    expect(again.sent[0]).toEqual({ type: "hello", protocol: PHONE_PROTOCOL });
    again.push(command({ ...speech(2), speak: false }));
    again.push(command(speech(1)));
    expect(spoken).toEqual(["컵을 들어 주세요"]);
    again.push(command(speech(3)));
    again.push(command(speech(3)));
    dones[1]!();
    again.push(command({ ...speech(4), step: "plan:pam-1:3", text: "싱크대로 가 주세요" }));
    expect(spoken).toEqual(["컵을 들어 주세요", "컵을 들어 주세요", "싱크대로 가 주세요"]);
  });

  it.each([["boot-2", "목련#1"], ["boot-1", "목련#2"]])("같은 ID로 다시 시작한 새 기동·집 %s / %s의 첫 명령은 읽는다", (boot, homeEpoch) => {
    vi.useFakeTimers();
    const { ws, spoken, dones } = make();
    const previous = command({ id: "dock:1", step: "dock:1:1", text: "충전 자리로 가 주세요",
      speech_id: { boot: "boot-1", homeEpoch: "목련#1", publisher: "act-1", revision: 12 } });
    ws.push(previous);
    dones[0]!();
    ws.drop();
    vi.advanceTimersByTime(1000);
    const connected = FakeSocket.last;
    connected.open();
    connected.push({ ...previous, speak: false });
    expect(spoken).toEqual([previous.text]);
    const next = { ...previous, speech_id: { boot, homeEpoch, publisher: "act-1", revision: 2 } };
    connected.push(next);
    connected.push(next);
    expect(spoken).toEqual([previous.text, next.text]);
  });

  it("새 단계·명령 삭제·세션 종료는 진행 중인 낭독을 끊고 늦은 합성 콜백을 무시한다", async () => {
    const hush = vi.fn();
    const { c, ws, spoken, dones, startAr } = make({ hush });
    await startAr();
    ws.push(command());
    ws.push(command({step: "plan:pam-1:3", text: "싱크대로 가 주세요"}));
    expect(spoken).toEqual(["컵을 들어 주세요", "싱크대로 가 주세요"]);
    expect(hush).toHaveBeenCalledTimes(1);
    dones[0]!();
    expect(c.view().listening).toBe("paused");
    ws.push({type:"command_clear", id:"plan:pam-1"});
    expect(hush).toHaveBeenCalledTimes(2);
    expect(c.view().listening).toBe("on");
    dones[1]!();
    ws.push(command({step: "plan:pam-1:4", text: "컵을 놓아 주세요"}));
    c.stopAr();
    expect(hush).toHaveBeenCalledTimes(3);
    expect(c.view().listening).toBe("off");
    dones[2]!();
    expect(c.view().listening).toBe("off");
  });

  it("낭독 때 폐기한 인식기의 늦은 완료·승인과 말 시작을 무시한다", async () => {
    const { ws, sent, dones, startAr } = make();
    await startAr();
    const old = rec();
    ws.push(command());
    old.speechStart();
    old.hear("완료");
    expect(sent().filter(m => m.type === "say")).toEqual([]);
    dones[0]!();
    old.speechStart();
    old.hear("승인");
    rec().hear("다 했어");
    expect(sent().filter(m => m.type === "say")).toEqual([
      { type: "say", text: "다 했어", at: { kind: "command", id: "plan:pam-1", step: "plan:pam-1:2", pending: [] } },
    ]);
  });

  it("B 명령(안전 문구 포함)을 읽는 중 경고 reply가 오면 명령을 끝까지 읽은 뒤 경고를 읽고, 그다음 B 명령을 한 번 다시 읽는다. 명령 줄은 그대로다", () => {
    const { c, ws, spoken, dones } = make();
    ws.push(command({ text: ASK }));
    ws.push({ type: "reply", text: WARN });
    expect(spoken).toEqual([ASK]);
    expect(c.view().command).toMatchObject({ text: ASK });
    dones[0]!();
    expect(spoken).toEqual([ASK, WARN]);
    dones[1]!();
    expect(spoken).toEqual([ASK, WARN, ASK]);
    dones[2]!();
    expect(spoken).toHaveLength(3);
    expect(c.view().command).toMatchObject({ text: ASK });
  });

  it("승인 대기(현관문)가 엄지 자리에 보이는 동안 reply 뒤 다시 읽는 말은 뒤에 숨은 명령이 아니라 현관문 질문이다. 숨은 명령 말은 읽지 않고, 대기가 풀리면 reply를 기다리지 않고 바로 그 명령을 읽는다", () => {
    const { c, ws, spoken, dones } = make();
    const DOOR = { token: "t1", deviceLabel: "현관문", reason: "현관문 잠금 해제", choices: [{ id: "approve", label: "승인" }, { id: "reject", label: "거절" }] };
    const NEED = "현관문 잠금 해제는 승인이 필요해요.";
    const DOOR_ASK = "현관문: 현관문 잠금 해제";
    ws.push(command({ text: ASK }));
    ws.push({ type: "reply", text: NEED, pending: [DOOR] });
    dones[0]!();
    expect(spoken).toEqual([ASK, NEED]);
    dones[1]!();
    expect(handOf(c.view()).top).toBe(DOOR_ASK);
    expect(spoken).toEqual([ASK, NEED, DOOR_ASK]);
    ws.push({ type: "reply", text: WARN });
    dones[2]!();
    dones[3]!();
    expect(spoken).toEqual([ASK, NEED, DOOR_ASK, WARN, DOOR_ASK]);
    ws.push(command({ step: "plan:pam-1:3", text: "싱크대로 가 주세요" }));
    dones[4]!();
    expect(spoken).toHaveLength(5);
    c.actions.confirm("t1", "approve");
    expect(spoken.slice(5)).toEqual(["싱크대로 가 주세요"]);
    ws.push({ type: "reply", text: "현관문을 열었어요" });
    dones[5]!();
    dones[6]!();
    expect(spoken.slice(5)).toEqual(["싱크대로 가 주세요", "현관문을 열었어요", "싱크대로 가 주세요"]);
  });

  it("승인 대기(현관문) 중에 다른 계획의 끄기 안내(안전)가 오면 엄지 자리·소리·at이 끄기 안내다. 안내가 풀리면 승인 질문이 다시 보이고 다시 읽힌다", async () => {
    const { c, ws, spoken, dones, sent, startAr } = make();
    await startAr();
    const DOOR = { token: "t1", deviceLabel: "현관문", reason: "현관문 잠금 해제", choices: [{ id: "approve", label: "승인" }, { id: "reject", label: "거절" }] };
    const DOOR_ASK = "현관문: 현관문 잠금 해제";
    const OFF_NOTE = command({ id: "plan:pam-0", step: "off:plan:pam-0:induction_1:1", text: "인덕션을 꺼 주세요", grade: "safety" });
    ws.push({ type: "reply", text: "현관문 잠금 해제는 승인이 필요해요.", pending: [DOOR] });
    dones[0]!();
    dones[1]!();
    expect(spoken).toEqual(["현관문 잠금 해제는 승인이 필요해요.", DOOR_ASK]);
    ws.push(OFF_NOTE);
    expect(handOf(c.view())).toMatchObject({ top: "인덕션을 꺼 주세요", thumb: { kind: "command" } });
    expect(spoken.at(-1)).toBe("인덕션을 꺼 주세요");
    c.actions.say("완료");
    expect(sent().at(-1)).toEqual({ type: "say", text: "완료", at: { kind: "command", id: "plan:pam-0", step: "off:plan:pam-0:induction_1:1", pending: [] } });
    dones[2]!();
    ws.push({ type: "command_clear", id: "plan:pam-0" });
    expect(handOf(c.view())).toMatchObject({ top: DOOR_ASK, thumb: { kind: "pending" } });
    expect(spoken.at(-1)).toBe(DOOR_ASK);
    expect(c.view().pending).toEqual([DOOR]);
  });

  it("서버 reply가 승인 대기를 풀어도 reply를 먼저 읽고 숨었던 명령을 바로 이어 읽는다(한 번만)", () => {
    const { ws, spoken, dones } = make();
    const DOOR = { token: "t1", deviceLabel: "현관문", reason: "현관문 잠금 해제", choices: [{ id: "approve", label: "승인" }, { id: "reject", label: "거절" }] };
    ws.push({ type: "reply", text: "", pending: [DOOR] });
    ws.push(command());
    expect(spoken).toEqual([]);
    ws.push({ type: "reply", text: "현관문을 열었어요", pending: [] });
    dones[0]!();
    dones[1]!();
    expect(spoken).toEqual(["현관문을 열었어요", "컵을 들어 주세요"]);
  });

  it("물건 자리 맞추기 중에 온 첫 명령은 읽지 않고, 맞추기가 끝나자마자 reply 없이 그 명령을 읽는다. 이미 읽은 명령은 가림이 다시 풀려도 읽지 않는다", () => {
    const { c, ws, spoken, dones } = make();
    c.actions.startPlace();
    ws.push(command());
    ws.push(command({ speak: false, vision: "컵 · 손에 있음" }));
    expect(spoken).toEqual([]);
    c.actions.endSetup();
    expect(spoken).toEqual(["컵을 들어 주세요"]);
    dones[0]!();
    c.actions.startPlace();
    c.actions.endSetup();
    expect(spoken).toHaveLength(1);
  });

  it("경고를 읽는 중 새 B 명령이 오면 경고를 끝까지 읽은 뒤 새 명령을 읽고, 옛 명령 다시 읽기는 버린다. 아직 안 읽은 옛 명령 말도 새 명령이 오면 버린다", () => {
    const { ws, spoken, dones } = make();
    ws.push(command());
    dones[0]!();
    ws.push({ type: "reply", text: WARN });
    ws.push(command({ step: "plan:pam-1:3", text: "싱크대로 가 주세요" }));
    ws.push(command({ step: "plan:pam-1:4", text: "컵을 싱크대에 넣어 주세요" }));
    expect(spoken).toEqual(["컵을 들어 주세요", WARN]);
    dones[1]!();
    expect(spoken).toEqual(["컵을 들어 주세요", WARN, "컵을 싱크대에 넣어 주세요"]);
    dones[2]!();
    expect(spoken).toHaveLength(3);
  });

  it("부탁 말이 줄에 있는 동안 그 명령의 command_clear가 오면 그 말을 읽지 않는다. 단계가 바뀐 말(읽지 않는 새 명령)도 건너뛴다. reply 경고는 명령이 없어져도 읽는다", () => {
    const { ws, spoken, dones } = make();
    ws.push({ type: "reply", text: WARN });
    ws.push(command({ text: "인덕션이 보이게 폰을 가까이 대 주세요", choices: [] }));
    ws.push({ type: "command_clear", id: "plan:pam-1" });
    dones[0]!();
    expect(spoken).toEqual([WARN]);
    ws.push(command({ step: "plan:pam-1:5" }));
    ws.push({ type: "reply", text: WARN });
    ws.push(command({ step: "plan:pam-1:6", text: "다른 단계", speak: false }));
    ws.push({ type: "command_clear" });
    dones[1]!();
    expect(spoken).toEqual([WARN, "컵을 들어 주세요", WARN]);
    dones[2]!();
    expect(spoken).toHaveLength(3);
  });

  it("줄이 빌 때까지 듣기가 멈춰 있다", async () => {
    const { c, ws, dones, startAr } = make();
    await startAr();
    ws.push(command());
    ws.push({ type: "reply", text: WARN });
    expect(c.view().listening).toBe("paused");
    dones[0]!();
    expect(c.view().listening).toBe("paused");
    dones[1]!();
    expect(c.view().listening).toBe("paused");
    dones[2]!();
    expect(c.view().listening).toBe("on");
  });

  it("끝 알림이 없는 긴 reply(500자) 뒤에 경고와 승인 질문이 오면 긴 말을 뒤 말 차례만큼 일찍 끊고, 경고·질문을 읽은 뒤 듣기 멈춤 20초(LISTEN_PAUSE_MAX_MS)에 다시 듣는다", async () => {
    vi.useFakeTimers();
    let hushed = 0;
    const { c, ws, spoken, startAr } = make({ hush: () => { hushed += 1; } });
    await startAr();
    const LONG = "가".repeat(500);
    ws.push({ type: "reply", text: LONG });
    vi.advanceTimersByTime(1_000);
    ws.push({ type: "reply", text: WARN, grade: "safety" });
    ws.push(command({ text: ASK, choices: [{ id: "approve", label: "승인" }, { id: "reject", label: "거절" }], grade: "question" }));
    vi.advanceTimersByTime(3_000);
    expect(spoken).toEqual([LONG, WARN]);
    vi.advanceTimersByTime(7_000);
    expect(spoken).toEqual([LONG, WARN, ASK]);
    expect(c.view().listening).toBe("paused");
    vi.advanceTimersByTime(8_999);
    expect(c.view().listening).toBe("paused");
    vi.advanceTimersByTime(1);
    expect(c.view().listening).toBe("on");
    expect(spoken).toHaveLength(3);
    expect(hushed).toBe(1);
  });

  it("끄기 경고(안전)와 승인 질문(질문) 뒤에 500자 reply가 와도 경고와 질문은 자르지 않고 끝까지 읽고, reply만 남은 시간까지 줄인다. 다시 읽는 질문은 시간이 없으면 건너뛰고 20초에 다시 듣는다", async () => {
    vi.useFakeTimers();
    let hushed = 0;
    const { c, ws, spoken, startAr } = make({ hush: () => { hushed += 1; } });
    await startAr();
    const LONG = "가".repeat(500);
    ws.push({ type: "reply", text: WARN, grade: "safety" });
    ws.push(command({ text: ASK, choices: [{ id: "approve", label: "승인" }, { id: "reject", label: "거절" }], grade: "question" }));
    ws.push({ type: "reply", text: LONG });
    vi.advanceTimersByTime(7_699);
    expect(spoken).toEqual([WARN]);
    vi.advanceTimersByTime(1);
    expect(spoken).toEqual([WARN, ASK]);
    vi.advanceTimersByTime(9_199);
    expect(spoken).toEqual([WARN, ASK]);
    vi.advanceTimersByTime(1);
    expect(spoken).toEqual([WARN, ASK, LONG]);
    vi.advanceTimersByTime(3_099);
    expect(c.view().listening).toBe("paused");
    vi.advanceTimersByTime(1);
    expect([c.view().listening, hushed, spoken.length]).toEqual(["on", 1, 3]);
  });

  it("안전·질문 말이 듣기 멈춤 20초보다 길게 쌓여도 모두 끝까지 읽고, 그 뒤 일반 reply는 건너뛴다", async () => {
    vi.useFakeTimers();
    const { c, ws, spoken, startAr } = make();
    await startAr();
    const OFF_NOTE = "전자레인지를 꺼 주세요";
    ws.push({ type: "reply", text: WARN, grade: "safety" });
    ws.push({ type: "reply", text: "전자레인지가 다시 켜졌어요. 꺼 주세요", grade: "safety" });
    ws.push(command({ id: "plan:pam-0", step: "off:plan:pam-0:microwave_1:2", text: OFF_NOTE, grade: "safety" }));
    ws.push({ type: "reply", text: "네 알겠어요" });
    vi.advanceTimersByTime(7_700 + 8_600);
    expect(spoken).toEqual([WARN, "전자레인지가 다시 켜졌어요. 꺼 주세요", OFF_NOTE]);
    vi.advanceTimersByTime(2_000 + OFF_NOTE.length * 300);
    expect(spoken).toHaveLength(3);
    expect(c.view().listening).toBe("on");
  });

  it("안전 말이 듣기 멈춤 20초를 다 쓴 뒤에 온 계획 안 끄기 명령(라면 12번, 안전)과 그 자리 꺼짐 확인 부탁(안전)도 건너뛰지 않고 끝까지 읽는다", async () => {
    vi.useFakeTimers();
    const { c, ws, spoken, startAr } = make();
    await startAr();
    const RE = "전자레인지가 다시 켜졌어요. 꺼 주세요";
    const OFF12 = "인덕션을 꺼 주세요";
    const SHOW = "인덕션이 보이게 폰을 가까이 대 주세요";
    const step12 = { step: "plan:pam-1:12", kind: "do", grade: "safety" };
    for (const text of [WARN, RE, WARN]) ws.push({ type: "reply", text, grade: "safety" });
    vi.advanceTimersByTime(1_000);
    ws.push(command({ ...step12, text: OFF12 }));
    vi.advanceTimersByTime(23_000);
    ws.push(command({ ...step12, text: SHOW, choices: [] }));
    vi.advanceTimersByTime(4_699);
    expect(spoken).toEqual([WARN, RE, WARN, OFF12]);
    vi.advanceTimersByTime(1);
    expect(spoken).toEqual([WARN, RE, WARN, OFF12, SHOW]);
    vi.advanceTimersByTime(8_299);
    expect(c.view().listening).toBe("paused");
    vi.advanceTimersByTime(1);
    expect(c.view().listening).toBe("on");
  });

  it("혼자 읽는 긴 말도 15초(TALK_MAX_MS)에서 끊고 다시 듣는다. 끝 알림이 제때 오면 끊지 않는다", async () => {
    vi.useFakeTimers();
    let hushed = 0;
    const { c, ws, dones, startAr } = make({ hush: () => { hushed += 1; } });
    await startAr();
    ws.push({ type: "reply", text: "가".repeat(500) });
    vi.advanceTimersByTime(14_999);
    expect(c.view().listening).toBe("paused");
    vi.advanceTimersByTime(1);
    expect([c.view().listening, hushed]).toEqual(["on", 1]);
    ws.push({ type: "reply", text: WARN });
    dones[1]!();
    expect([c.view().listening, hushed]).toEqual(["on", 1]);
  });

  it("빈 글이 아닌 reply는 잠깐 알림 줄에 20초 남는다(명령 줄은 그대로)", () => {
    vi.useFakeTimers();
    const { c, ws } = make();
    ws.push(command({ speak: false }));
    ws.push({ type: "reply", text: WARN });
    expect(c.view().note).toBe(WARN);
    expect(c.view().command).toMatchObject({ text: "컵을 들어 주세요" });
    vi.advanceTimersByTime(19_000);
    expect(c.view().note).toBe(WARN);
    vi.advanceTimersByTime(1_001);
    expect(c.view().note).toBeNull();
  });
});

describe("명령·질문·승인", () => {
  it("명령: 지금 명령으로 두고, 답은 받은 id·step 그대로. 연결이 끊기면 잠깐 알릴 말", () => {
    const { c, ws, sent } = make();
    ws.push(command());
    expect(c.view().command).toEqual({ id: "plan:pam-1", step: "plan:pam-1:2", text: "컵을 들어 주세요", vision: "컵 · 식탁 위", choices: done, target: null });
    c.actions.answer("plan:pam-1", "plan:pam-1:2", "done");
    expect(sent()).toEqual([{ type: "answer", id: "plan:pam-1", step: "plan:pam-1:2", choice: "done" }]);
    ws.readyState = 3;
    c.actions.answer("plan:pam-1", "plan:pam-1:2", "done");
    expect(c.view().note).toBe("서버와 연결이 끊겨 답을 보내지 못했어요");
  });

  it("지우기는 그 명령일 때만, id가 없으면 무엇이든", () => {
    const { c, ws } = make();
    ws.push(command());
    ws.push({ type: "command_clear", id: "plan:pam-0" });
    expect(c.view().command).not.toBeNull();
    ws.push({ type: "command_clear", id: "plan:pam-1" });
    expect(c.view().command).toBeNull();
    ws.push(command({ id: "plan:pam-2" }));
    ws.push({ type: "command_clear" });
    expect(c.view().command).toBeNull();
  });

  it("말의 답: 글이 있으면 처음 화면 답 줄과 소리, 빈 글이면 지운다. 승인 대기와 답(승인·거절)", () => {
    const { c, ws, spoken, sent } = make();
    c.actions.say(" TV 켜줘 ");
    expect(sent()).toEqual([{ type: "say", text: "TV 켜줘", at: { kind: "none", pending: [] } }]);
    const approve = { id: "approve", label: "승인" };
    const reject = { id: "reject", label: "거절" };
    ws.push({ type: "reply", text: "현관문 잠금 해제는 승인이 필요해요.", pending: [{ token: "t1", deviceLabel: "현관문", reason: "현관문 잠금 해제", choices: [approve, reject] }, { token: "t2", deviceLabel: "창문", reason: "창문 열기", choices: [approve, reject] }] });
    expect([c.view().reply, spoken]).toEqual(["현관문 잠금 해제는 승인이 필요해요.", ["현관문 잠금 해제는 승인이 필요해요."]]);
    c.actions.confirm("t1", "reject");
    c.actions.confirm("t2", "approve");
    expect(c.view().pending).toEqual([]);
    expect(sent().slice(1)).toEqual([{ type: "confirm", token: "t1", choice: "reject" }, { type: "confirm", token: "t2", choice: "approve" }]);
    ws.push({ type: "reply", text: "", pending: [] });
    expect([c.view().reply, spoken.length]).toEqual([null, 1]);
  });

  it("pending 칸이 없는 답(말로 한 「완료」·승인·취소의 답)은 승인 대기 목록을 그대로 둔다", () => {
    const { c, ws } = make();
    const door = { token: "t1", deviceLabel: "현관문", reason: "현관문 잠금 해제" };
    ws.push({ type: "reply", text: "승인이 필요해요.", pending: [door] });
    ws.push({ type: "reply", text: "" });
    expect(c.view().pending).toEqual([door]);
    ws.push({ type: "reply", text: "취소했어요.", pending: [] });
    expect(c.view().pending).toEqual([]);
  });

  it("빈 말은 보내지 않는다", () => {
    const { c, sent } = make();
    c.actions.say("   ");
    expect(sent()).toEqual([]);
  });
});

describe("물건 자리 맞추기", () => {
  it("물건 자리 맞추기: 열면 조준점, endSetup이면 닫는다", () => {
    const { c, drawn } = make();
    c.actions.setSettings(true);
    c.actions.startPlace();
    expect([c.view().setup, c.view().settingsOpen]).toEqual(["place", false]);
    c.actions.endSetup();
    expect(c.view().setup).toBeNull();
    expect(drawn).toEqual(["aim true", "aim false"]);
  });
});

describe("AR 화면 그림", () => {
  it("hides a walking guide on local tracking loss and on disconnect",async()=>{
    const {ws,session,marks,startAr}=make();
    await startAr();ws.push(status({aligned:true}));
    ws.push(command({kind:"go",target:CUP,speak:false,guide:{revision:1,near_m:0.32,remaining:[
      {kind:"stand",room:"kitchen",ar:[0.2,0,-0.5]}]}}));
    session.step(100,frame());expect(marks.at(-1)).toMatchObject([{id:CUP.id,stand:true}]);
    session.step(200,frame(true));expect(marks.at(-1)).toEqual([]);
    ws.drop();session.step(300,frame());expect(marks.at(-1)).toEqual([]);
  });

  it("명령 대상 고리: 명령에 실린 대상 하나에만 그린다. 에이전트 초점(다른 물건)은 그리지 않는다", async () => {
    const { ws, session, marks, startAr } = make();
    await startAr();
    ws.push(status({ aligned: true }));
    ws.push({ type: "focus", targets: [{ id: "tv", label: "TV", ar: [0.2, 0, -0.5] }], ttl_ms: 8000 });
    session.step(100, frame());
    expect(marks.at(-1)).toEqual([]);
    ws.push(command({ speak: false, target: CUP }));
    session.step(200, frame());
    expect(marks.at(-1)!.map((m) => m.id)).toEqual(["cup_1"]);
    // 명령 중에 온 에이전트 초점은 고리를 바꾸지 않는다
    ws.push({ type: "focus", targets: [{ id: "tv", label: "TV", ar: [0.2, 0, -0.5] }], ttl_ms: 8000 });
    session.step(300, frame());
    expect(marks.at(-1)!.map((m) => m.id)).toEqual(["cup_1"]);
    // 대상이 없는 명령(맞추기 전·질문)이나 명령을 지우면 고리 없음
    ws.push(command({ speak: false, target: null }));
    session.step(400, frame());
    expect(marks.at(-1)).toEqual([]);
    ws.push(command({ speak: false, target: CUP }));
    ws.push({ type: "command_clear", id: "plan:pam-1" });
    ws.push({ type: "focus", targets: [{ id: "tv", label: "TV", ar: [0.2, 0, -0.5] }], ttl_ms: 8000 });
    session.step(500, frame());
    expect(marks.at(-1)).toEqual([]);
  });

  it("명령 대상 고리: 승인 대기가 위 줄·엄지 자리를 차지하거나 시작 위치 맞추기 중에는 없다", async () => {
    const { c, ws, session, marks, startAr } = make();
    await startAr();
    ws.push(status({ aligned: true }));
    ws.push(command({ speak: false, target: CUP }));
    session.step(200, frame());
    expect(marks.at(-1)!.map((m) => m.label)).toEqual(["컵"]);
    ws.push({ type: "reply", text: "", pending: [{ token: "t1", deviceLabel: "현관문", reason: "현관문 잠금 해제" }] });
    session.step(250, frame());
    expect(marks.at(-1)).toEqual([]);
    ws.push({ type: "reply", text: "", pending: [] });
    c.actions.startFromSpot();
    session.step(300, frame());
    expect(marks.at(-1)).toEqual([]);
  });

  it("AR을 켜고 3초 안에 카메라 화면이 없으면 cameraOff(설정 줄 「카메라 · 못 보냄」). 다시 켜면 지운다", async () => {
    vi.useFakeTimers();
    const { c, session, startAr } = make();
    await startAr();
    expect(c.view().cameraOff).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(c.view()).toMatchObject({ cameraOff: true, note: "카메라 화면을 보낼 수 없어요. 위치만 보내요" });
    vi.advanceTimersByTime(4000);
    expect(c.view()).toMatchObject({ cameraOff: true, note: null });
    session.end();
    await startAr();
    expect(c.view().cameraOff).toBe(false);
  });

  it("추적이 약하면 limited(비전 상태 줄 「추적이 약해요」), 돌아오면 false", async () => {
    const { c, session, startAr } = make();
    await startAr();
    session.step(100, frame(true));
    expect(c.view().limited).toBe(true);
    session.step(200, frame(false));
    expect(c.view().limited).toBe(false);
  });

  it("AR 시작·끝: 덮개를 보이고 숨긴다(찍기·설정은 닫는다). 시작이 실패하면 처음 화면에 까닭", async () => {
    const { c, session, drawn, startAr } = make();
    await startAr();
    expect(drawn[0]).toBe("start");
    c.actions.startPlace();
    session.end();
    expect([c.view().ar, c.view().setup, c.view().settingsOpen]).toEqual([false, null, false]);
    const bad = make({ arDeps: { xr: () => ({ requestSession: async () => { throw new Error("거부됨"); } }) } });
    bad.c.actions.startAr();
    await vi.waitFor(() => expect(supportText(bad.c.view().support)).toBe("AR을 시작하지 못했어요: 거부됨"));
  });

  it("덮개 뿌리를 잇기 전에 AR 시작을 누르면 세션을 열지 않고 처음 화면에 까닭", async () => {
    const requestSession = vi.fn();
    const c = createPhoneController({
      location: { protocol: "https:", host: "pc.ts.net:8443", search: "" }, Socket: FakeSocket, Recognition: null, speak: () => {},
      secure: true, xr: { isSessionSupported: async () => true }, arDeps: { xr: () => ({ requestSession }) },
    });
    made.push(c);
    await vi.waitFor(() => expect(c.view().support).toEqual({ kind: "ready" }));
    c.actions.startAr();
    expect(requestSession).not.toHaveBeenCalled();
    expect(supportText(c.view().support)).toBe("AR을 시작하지 못했어요: 페이지를 새로 고쳐 주세요");
  });
});

describe("위치 맞춤: 「여기서 시작」", () => {
  it("시작 위치가 있으면 AR을 켤 때 시작 위치 맞추기가 열리고(조준점 없음), 「여기서 시작」은 지금 자세·원점으로 start를 보내고 닫는다", async () => {
    const { c, ws, sent, session, drawn, startAr } = make();
    ws.push(status({ sync: sync() }));
    expect(c.view().setup).toBeNull();
    await startAr();
    ws.push(status({ sync: sync() }));
    expect(c.view().setup).toBe("start");
    session.step(100, frame());
    c.actions.confirmStart();
    const msg = sent().filter((m) => m.type === "start").at(-1)!;
    expect(msg).toEqual({ type: "start", position: [0, 1.5, 0], orientation: [0, 0, 0, 1], epoch: expect.any(String) });
    expect(msg.epoch).toBe(sent().find((m) => m.type === "reset")!.epoch);
    expect(c.view().setup).toBeNull();
    ws.push(status({ sync: sync({ state: "estimated", source: "start", started: true }) }));
    expect(c.view().setup).toBeNull();
    expect(drawn).not.toContain("aim true");
  });

  it("시작 위치 맞추기 중 말 「여기서 시작」은 start로 보내고 에이전트로 보내지 않는다. 다른 말은 그대로 say", async () => {
    const { c, ws, sent, session, startAr } = make();
    await startAr();
    ws.push(status({ sync: sync() }));
    session.step(100, frame());
    rec().hear("여기서 시작할게");
    expect(sent().filter((m) => m.type === "start")).toHaveLength(1);
    expect(sent().filter((m) => m.type === "say")).toHaveLength(0);
    rec().hear("TV 켜 줘");
    expect(sent().filter((m) => m.type === "say").map((m) => m.text)).toEqual(["TV 켜 줘"]);
  });

  it("자세가 아직 없으면 보내지 않고 알린다. 설정의 「시작 위치에서 다시 맞추기」는 시작 위치 맞추기를 열고, 상태가 와도 그대로다", async () => {
    const { c, ws, sent, startAr } = make();
    await startAr();
    ws.push(status({ sync: sync({ state: "aligned", source: "walls", started: true }), aligned: true }));
    c.actions.setSettings(true);
    c.actions.startFromSpot();
    expect([c.view().setup, c.view().settingsOpen]).toEqual(["start", false]);
    ws.push(status({ sync: sync({ state: "aligned", source: "walls", started: true }), aligned: true }));
    expect(c.view().setup).toBe("start");
    c.actions.confirmStart();
    expect(sent().filter((m) => m.type === "start")).toHaveLength(0);
    expect(c.view().note).toContain("폰 위치");
  });

  it("자세에 실제 hit 면 법선과 어림 바닥 높이를 싣는다(어림 조준점이면 법선 없음)", async () => {
    const { ws, sent, session, startAr } = make();
    void ws;
    await startAr();
    session.step(100, frame());
    expect(sent().filter((m) => m.type === "pose").at(-1)).toMatchObject({ hit: [0, 0, -1], hit_normal: [0, 1, 0], floor_y: 0, hit_estimated: false });
    session.step(250, looseFloor());
    const loose = sent().filter((m) => m.type === "pose").at(-1)!;
    expect(loose.hit_estimated).toBe(true);
    expect(loose.hit_normal).toBeUndefined();
  });
});
