import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { HealthView } from "../../../src/contract/events.ts";
import { hubOf, mobileHubUrl } from "../../src/lib/hub";
import { Dialog } from "../../src/components/ui/dialog";
import { SettingsDialog } from "../../src/dashboard/SettingsDialog";

const HEALTH: HealthView = {
  ok: true, devices: 12, hub: "matter", transport: "network", provider: "openai", model: "gpt-5.5", twin: true, eye: true,
  home: { id: "mokryeon_180b", name: "한양목련 180B" },
  phone_urls: ["http://172.20.0.5:8443/phone/", "https://192.168.0.21:8443/phone/"],
  brain: true, mode: "test",
  ready: {
    ok: true, inference_mode: "openai",
    vlm: { base_url: "http://127.0.0.1:1/v1", model: "vlm", key: true, reachable: true },
    llm: { base_url: "http://127.0.0.1:2/v1", model: "fsm", key: true, reachable: true },
    agent: { provider: "openai", base_url: "http://127.0.0.1:3/v1", model: "gpt-5.5", key: true, reachable: true },
    db: true,
  },
};
const mobileUrls = ["https://hub.example.ts.net/mobile/", "http://192.168.0.21:8201/mobile/"];
const HUB = hubOf(HEALTH, true, mobileHubUrl("http://localhost:8201", mobileUrls));

const FIELDS = "input, textarea, select, form, [contenteditable], [role=textbox], [role=searchbox], [role=combobox]";
const dialog = () => screen.queryByRole("dialog", { name: "설정" });

function show(hub = HUB) {
  return render(<Dialog open><SettingsDialog hub={hub} reflecting={null} /></Dialog>);
}

describe("허브 상태(hubOf)", () => {
  it("/api/health 값에서 설정 창에 보일 것만 고른다: 폰 주소는 https·집 공유기 대역을 먼저", () => {
    expect(HUB).toEqual({
      connected: true, mode: "test", hub: "matter · network", agent: "openai · gpt-5.5", home: "한양목련 180B",
      phoneUrl: "https://hub.example.ts.net/mobile/",
    });
  });

  it("실제 제어 모드는 live, 연결이 끊겼거나 모르면 connected가 아니다", () => {
    expect(hubOf({ ...HEALTH, mode: "live" }, false)).toMatchObject({ mode: "live", connected: false });
    expect(hubOf(HEALTH, null).connected).toBe(false);
  });

  it("집 이름은 괄호 덧붙임을 뺀 짧은 이름만 보인다", () => {
    expect(hubOf({ ...HEALTH, home: { id: "mokryeon_180b", name: "한양목련 180B (도면 기준 · 방 4·욕실 3)" } }, true).home).toBe("한양목련 180B");
    expect(hubOf({ ...HEALTH, home: { id: "oneroom", name: "원룸 예시 (테스트용)" } }, true).home).toBe("원룸 예시");
  });

  it("health를 아직 못 받았으면 빈 값과 시험 모드다", () => {
    expect(hubOf(null, null)).toEqual({ connected: false, mode: "test", hub: "", agent: "", home: "", phoneUrl: "" });
  });

  it.each([
    ["https://actual.example.net", "https://actual.example.net/mobile/"],
    ["https://actual.example.net:9443", "https://actual.example.net:9443/mobile/"],
    ["http://192.168.0.23:8201", "https://hub.example.ts.net/mobile/"],
    ["http://127.0.0.1:8201", "https://hub.example.ts.net/mobile/"],
  ])("targets the hub for %s before health arrives", (origin, expected) => {
    expect(mobileHubUrl(origin, mobileUrls)).toBe(expected);
  });
  it("withholds app QR on HTTP without an advertised HTTPS hub and ignores AR URLs", () => {
    expect(mobileHubUrl("http://localhost:5173", [
      "https://hub.example.ts.net:8443/phone/", "http://192.168.0.21:8201/mobile/",
    ])).toBe("");
    expect(mobileHubUrl("http://192.168.0.23:8201", ["http://192.168.0.21:8201/mobile/"])).toBe("");
    expect(mobileHubUrl("http://localhost:8201")).toBe("");
  });
});

describe("대시보드 설정 창", () => {
  it("창에는 연결 상태·시험 모드·허브·에이전트·집 이름·「집 다시 설정하기」·폰 QR이 있고 입력칸이 없다", async () => {
    const user = userEvent.setup();
    const { container } = show();
    const d = dialog()!;
    expect(d).toHaveTextContent("실시간 연결됨");
    expect(d).toHaveTextContent("시험 모드");
    expect(d).toHaveTextContent("matter · network");
    expect(d).toHaveTextContent("openai · gpt-5.5");
    expect(d).toHaveTextContent("한양목련 180B");
    expect(d).toHaveTextContent("https://hub.example.ts.net/mobile/");
    expect(d).toHaveTextContent("NOONCHI 앱으로 스캔해 서버에 연결하세요");
    expect(d.querySelector('a[href="/setup/"], a[href="/mobile/settings/"]')).toBeNull();
    expect(within(d).getByRole("img", { name: "폰 연결 QR" })).toBeInTheDocument();
    expect(d.querySelectorAll(FIELDS)).toHaveLength(0);
    expect(container.querySelectorAll(FIELDS)).toHaveLength(0);
    expect(document.querySelectorAll(FIELDS)).toHaveLength(0);
  });

  it("연결이 끊기면 창에 「연결 끊김」, 실제 제어면 「실제 제어」다", async () => {
    const user = userEvent.setup();
    show(hubOf({ ...HEALTH, mode: "live" }, false));
    const d = dialog()!;
    expect(d).toHaveTextContent("연결 끊김");
    expect(d).toHaveTextContent("실제 제어");
  });

  it("health를 아직 못 받았어도 창이 열린다: 폰 주소가 없으면 QR은 없고 「집 다시 설정하기」는 있다", async () => {
    const user = userEvent.setup();
    show(hubOf(null, null));
    const d = dialog()!;
    expect(within(d).queryByRole("img", { name: "폰 연결 QR" })).toBeNull();
    expect(d).toHaveTextContent("앱에 연결할 HTTPS 주소가 없어요.");
    expect(d.querySelector('a[href="/setup/"], a[href="/mobile/settings/"]')).toBeNull();
  });

});

describe("설정 창 날짜 줄(하루 마치기)", () => {
  const day = { today: "2026-11-27", real_today: "2026-11-27", shift: 0, finish: true, closing: false };
  type Day = typeof day;
  const showDay = (d: Day | null, o: { onFinish?: (d: string) => void; failed?: boolean; reflecting?: Day | null } = {}) =>
    render(<Dialog open><SettingsDialog hub={HUB} day={d} reflecting={o.reflecting ?? null} failed={o.failed ?? false} onFinish={o.onFinish ?? (() => {})} /></Dialog>);
  const button = () => screen.getByRole("button", { name: "하루 마치기" }) as HTMLButtonElement;

  it("하루 마치기를 켠 서버에서만 줄이 보이고, 줄 이름 없이 왼쪽은 지금 시스템 날짜다", () => {
    const { unmount } = showDay({ ...day, finish: false });
    expect(screen.queryByRole("button", { name: "하루 마치기" })).toBeNull();
    unmount();
    showDay(day);
    expect(screen.getByText("11월 27일 (금)")).toBeTruthy();
    expect(screen.queryByText("하루")).toBeNull();
  });

  it("누르면 확인 창이 뜨고, 확인하면 오늘 날짜로 부른다. 취소하면 부르지 않는다", async () => {
    const calls: string[] = [];
    showDay(day, { onFinish: (d) => { calls.push(d); } });
    await userEvent.click(button());
    expect(screen.getByRole("dialog", { name: "하루를 마칠까요?" })).toBeTruthy();
    expect(screen.getByText("오늘 기록으로 반성하고 다음 날로 넘겨요.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(calls).toEqual([]);
    await userEvent.click(button());
    await userEvent.click(within(screen.getByRole("dialog", { name: "하루를 마칠까요?" })).getByRole("button", { name: "하루 마치기" }));
    expect(calls).toEqual(["2026-11-27"]);
  });

  it("네 상태: 반성 중(재생 중 포함)이면 단추가 꺼지고, 넘긴 뒤는 새 날짜, 실패면 날짜 그대로", () => {
    let v = showDay({ ...day, closing: true });
    expect(button().disabled).toBe(true);
    expect(screen.getByText("11월 27일 (금) · 밤 반성 중")).toBeTruthy();
    v.unmount();
    v = showDay({ ...day, today: "2026-11-28", shift: 1 }, { reflecting: { ...day, closing: true } });
    expect(button().disabled).toBe(true);
    expect(screen.getByText("11월 27일 (금) · 밤 반성 중")).toBeTruthy();
    v.unmount();
    v = showDay({ ...day, today: "2026-11-28", shift: 1 });
    expect(screen.getByText("11월 28일 (토) · 다음 날로 넘김")).toBeTruthy();
    v.unmount();
    showDay(day, { failed: true });
    expect(screen.getByText("11월 27일 (금) · 하루를 마치지 못했어요")).toBeTruthy();
    expect(button().disabled).toBe(false);
  });
});

describe("설정 창 관찰 학습 줄", () => {
  const showLearning = (learning: boolean, onLearning: (on: boolean) => void) =>
    render(<Dialog open><SettingsDialog hub={HUB} reflecting={null} learning={learning} onLearning={onLearning} /></Dialog>);

  it("꺼짐이면 「시작」, 누르면 켜기를 부르고, 켜짐이면 「끝내기」로 끄기를 부른다", () => {
    const calls: boolean[] = [];
    const { unmount } = showLearning(false, (on) => calls.push(on));
    expect(screen.getByText("관찰 학습")).toBeTruthy();
    expect(screen.getByText("꺼짐")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "시작" }));
    unmount();
    showLearning(true, (on) => calls.push(on));
    expect(screen.getByText("켜짐")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "끝내기" }));
    expect(calls).toEqual([true, false]);
  });

  it("관찰 학습을 다루지 않는 화면(켜기 함수 없음)에는 그 줄이 없다", () => {
    render(<Dialog open><SettingsDialog hub={HUB} reflecting={null} /></Dialog>);
    expect(screen.queryByText("관찰 학습")).toBeNull();
  });
});

describe("설정 창 판단 비교 줄", () => {
  const DAYS = { days: ["2026-11-28", "2026-11-29"], first: "2026-11-29" };
  const DATA = {
    ok: true as const, days: DAYS.days, changed_on: null, added: [],
    from: { day: "2026-11-28", at_ms: 1, first: "clear" as const, rule: "cup_leave_clear" as const, version: 3, since_day: "2026-11-28", outcome: null },
    to: null,
  };

  it("날 목록에서 기본 날을 고른 채 보이고, 「보기」는 고른 날로 부르며 자료가 오면 판단 비교 창을 연다", async () => {
    const asked: string[] = [];
    render(<Dialog open><SettingsDialog hub={HUB} reflecting={null} compare={DAYS} onCompare={async (d) => { asked.push(d); return DATA; }} /></Dialog>);
    const pick = screen.getByRole("radiogroup", { name: "판단 비교" });
    expect(within(pick).getAllByRole("radio").map((r) => r.textContent)).toEqual(["11월 28일", "11월 29일"]);
    expect(within(pick).getByRole("radio", { checked: true })).toHaveTextContent("11월 29일");
    fireEvent.click(within(pick).getByRole("radio", { name: "11월 28일" }));
    expect(within(pick).getByRole("radio", { checked: true })).toHaveTextContent("11월 28일");
    fireEvent.click(screen.getByRole("button", { name: "보기" }));
    const box = await screen.findByRole("dialog", { name: "판단 비교" });
    expect(asked).toEqual(["2026-11-28"]);
    expect(within(box).getByText("컵 정리 시작")).toBeTruthy();
  });

  it("자료를 못 받으면 창을 열지 않고, 날 목록이 비었거나 부를 곳이 없으면 줄이 없다", async () => {
    let done = false;
    const { unmount } = render(<Dialog open><SettingsDialog hub={HUB} reflecting={null} compare={DAYS} onCompare={async () => { done = true; return null; }} /></Dialog>);
    fireEvent.click(screen.getByRole("button", { name: "보기" }));
    await waitFor(() => expect(done).toBe(true));
    expect(screen.queryByRole("dialog", { name: "판단 비교" })).toBeNull();
    unmount();
    const empty = render(<Dialog open><SettingsDialog hub={HUB} reflecting={null} compare={{ days: [], first: null }} onCompare={async () => DATA} /></Dialog>);
    expect(screen.queryByText("판단 비교")).toBeNull();
    empty.unmount();
    render(<Dialog open><SettingsDialog hub={HUB} reflecting={null} compare={DAYS} /></Dialog>);
    expect(screen.queryByText("판단 비교")).toBeNull();
  });
});
