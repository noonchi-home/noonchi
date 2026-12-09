import { describe, expect, it } from "vitest";
import { ManualLearning } from "../src/brain/index.js";
import type { ManualEntry, ManualObservation, ManualSignal } from "../src/contract/manual-learning.js";
import { advance, basePolicy, emptyFsm, idle } from "../src/brain/manual/runtime.js";
import { propose } from "../src/brain/manual/reflection.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.js";
import { makeHome } from "./helpers/home.js";
import { VideoEvidence } from "../src/phone/video-evidence.js";
import { engineHeader } from "../src/phone/server.js";
import { fetchRetry } from "../src/shared/net.js";
import { MemoryGraph } from "../src/store/graph.js";

describe("수동 자기반성 세션", () => {
  const observation = (signal: ManualSignal, offsetMs: number, ref = "clip"): ManualObservation => ({
    signal, target:"screen", actor:signal === "tv_on" ? "unknown" : "resident", scene:ref,
    atMs:offsetMs, evidence:{medium:"video",ref,offsetMs},
  });

  it("같은 촬영의 시청과 화면 켜짐을 수신 순서와 무관하게 재생·반성하고 소등 요청 없이 시청을 마친다", () => {
    for (const pair of [["tv_on","watching"],["watching","tv_on"]] as const) {
      const store = ManualLearning.memory("order", "home");
      try {
        const inputs = [observation("tv_off",5), ...pair.map(signal => observation(signal,20)), observation("tv_off",35)];
        inputs.forEach(o => store.observe(o,"connection"));
        expect(store.reflect("review",store.cursor,36).versions).toEqual({fsm:1,policy:0});
        for (const o of inputs) {
          const fetched = store.observe({...o,scene:"next",atMs:o.atMs+100,evidence:{...o.evidence,ref:"next"}},"next-connection");
          expect(fetched.runtime.decision?.action).toBe("wait");
          if (o === inputs[2]) expect(fetched.runtime.current).toBe("watching");
        }
        expect(store.latest().runtime.current).toBe("watch_ended");
      } finally { store.close(); }
    }
  });

  it("과거 시청은 같은 기기·원본·촬영 시각·출처·실행의 전원 확인으로만 보완한다", () => {
    const o = observation("watching",20);
    const valid = observation("tv_on",20);
    const fsm = {states:["watching","watch_ended"] as ("watching"|"watch_ended")[],edges:[]};
    const policy = basePolicy();
    const before = advance(idle(),fsm,policy,o,"one");
    const later = (on: ManualObservation, run="one") => advance(before,fsm,policy,on,run).current;
    expect(later(valid)).toBe("watching");
    expect(later({...valid,target:"other"})).toBeNull();
    expect(later({...valid,scene:"other"})).toBeNull();
    expect(later({...valid,evidence:{...valid.evidence,ref:"other"}})).toBeNull();
    expect(later({...valid,evidence:{...valid.evidence,offsetMs:21}})).toBeNull();
    expect(later({...valid,evidence:{...valid.evidence,medium:"device"}})).toBeNull();
    expect(later(valid,"two")).toBeNull();
    const elsewhere = advance(before,fsm,policy,observation("viewer_left",21),"one");
    expect(advance(elsewhere,fsm,policy,valid,"one").current).toBeNull();
    const performer = advance(idle(),fsm,policy,{...o,actor:"performer"},"one");
    expect(advance(performer,fsm,policy,valid,"one").current).toBeNull();
  });

  it("소등 뒤 늦게 수신한 과거 시청을 같은 녹화 구간 안에서만 촬영 순으로 검토하고 수신 원장을 보존한다", () => {
    const store = ManualLearning.memory("late","home");
    try {
      const ordered = [observation("tv_on",10), observation("tv_off",30), observation("watching",20)];
      const entries = ordered.map((o,i) => store.observe({...o,atMs:100+i},"recording"));
      const review = (rows: ManualEntry[]) => propose(rows,{fsm:0,policy:0},emptyFsm(),basePolicy()).fsm.states;
      expect(store.reflect("review",store.cursor,110).versions.fsm).toBe(1);
      expect(store.snapshot().entries.slice(0,3)).toEqual(entries);
      const [on,off,watch] = entries as [ManualEntry,ManualEntry,ManualEntry];
      expect(review([on,off,{...watch,videoRun:"other"}])).toEqual([]);
      expect(review([on,off,{...watch,observation:{...watch.observation!,evidence:{...watch.observation!.evidence,ref:"other"}}}])).toEqual([]);
      const command: ManualEntry = {seq:3,atMs:102,versions:on.versions,runtime:on.runtime,
        receipt:{kind:"phone_command",planId:"plan",step:"off",text:"TV 끄기"}};
      expect(review([on,off,command,watch])).toEqual([]);
      const clock: ManualEntry = {...watch,observation:{...watch.observation!,signal:"timeout",actor:"agent",evidence:{medium:"clock",ref:"timer",offsetMs:40}}};
      expect(review([on,off,clock,watch])).toEqual([]);
    } finally {store.close();}
  });

  it("빈 상태에서 사용자가 끈 관찰을 보존하고 버튼을 누른 뒤에만 TV를 한 번 끈다", () => {
    const store = ManualLearning.memory("one", "home");
    const input = (signal: ManualSignal, atMs: number, ref = "take1"): ManualObservation =>
      ({ atMs, signal, target: "living-tv", actor: "resident", scene: "거실", evidence: { ref, offsetMs: atMs, medium: "video" } });
    try {
      expect(store.snapshot().fsm).toEqual({ states: [], edges: [] });
      for (const [at, signal] of (["tv_on", "watching", "viewer_left", "viewing_area_empty", "tv_off"] as const).entries()) {
        expect(store.observe(input(signal, at)).runtime.decision?.action).not.toBe("turn_off");
      }
      const before = store.snapshot();
      const accepted = store.reflect("click1", before.seq, 10);
      expect(accepted.versions).toEqual({ fsm: 1, policy: 0 });
      expect(store.reflect("click1", before.seq, 20)).toEqual(accepted);
      expect(store.reflect("double-click", before.seq, 20)).toEqual(accepted);
      expect(store.snapshot(before.seq).fsm.states).toEqual([]);
      expect(store.observe({ ...input("watching", 1), atMs: 21 }).seq).toBe(2);
      for (const [i, signal] of (["tv_on", "watching", "viewer_left", "viewer_present"] as const).entries()) {
        expect(store.observe(input(signal, 30 + i,"take2")).runtime.decision?.action).not.toBe("turn_off");
      }
      const off = store.observe(input("viewing_area_empty", 40,"take2"));
      expect(off.runtime.decision?.action).toBe("turn_off");
      expect(store.reflect("double-click", before.seq, 40)).toEqual(accepted);
      expect(store.observe(input("viewing_area_empty", 41,"take2")).runtime.decision?.action).not.toBe("turn_off");
      expect(store.restore("undo", store.snapshot().seq, before.versions, 45).versions).toEqual(before.versions);
    } finally { store.close(); }
  });

  it("반례를 나중에 알고도 옛 판단을 바꾸지 않으며, 다른 촬영의 재사용과 실제로 도운 장면을 함께 비교한다", () => {
    const store = ManualLearning.memory("one", "home");
    let at = 100;
    let ref = "direct";
    const input = (signal: ManualSignal, actor: ManualObservation["actor"] = "resident", target = "cup_1") =>
      store.observe({ atMs: ++at, scene: ref, actor, signal, target, evidence: { ref, offsetMs: at, medium: "external" } });
    try {
      input("drinking"); input("cup_on_table"); input("cup_left"); input("drink_finished"); input("cup_empty"); input("cup_in_sink");
      expect(store.reflect("first", store.cursor, at).versions).toEqual({ fsm: 1, policy: 0 });
      ref = "helped";
      input("drinking"); input("cup_on_table");
      expect(input("cup_left").runtime.decision?.action).toBe("inspect_cup");
      input("drink_finished"); expect(input("cup_empty").runtime.decision?.action).toBe("carry_cup");
      input("cup_in_sink", "performer");
      ref = "intervention";
      input("drinking"); input("cup_on_table");
      const early = input("cup_left");
      expect(early.runtime.cup?.pending).toBe(true);
      input("cup_empty"); input("cup_in_sink","performer"); input("cup_missing_on_return");
      ref = "reuse";
      input("drinking"); input("cup_on_table"); input("cup_left"); input("cup_reused");
      const changed = store.reflect("again", store.cursor, at);
      expect(changed.versions).toEqual({ fsm: 2, policy: 1 });
      expect(changed.reflection?.comparisons).toHaveLength(4);
      expect(changed.reflection?.independentValidation).toBe(false);
      expect(store.snapshot(early.seq).runtime.cup?.pending).toBe(true);
      ref = "after";
      input("drinking"); input("cup_on_table"); const leave = input("cup_left");
      expect(leave.runtime).toMatchObject({ current:"drinking", decision:{action:"observe_next"}, cup:{pending:false} });
      expect(input("cup_left").runtime.timer?.id).toBe(leave.runtime.timer?.id);
      const timer = leave.runtime.timer!;
      expect(input("cup_reused").runtime.timer).toBeNull();
      expect(store.observe({ atMs: ++at, signal:"timeout", scene:ref, actor:"agent", target:"cup_1", timerId:timer.id,
        evidence:{ref:"clock",offsetMs:at,medium:"clock"} }).runtime.cup?.pending).toBe(false);
    } finally { store.close(); }
  });

  it("한 세션에서 TV 습관을 보존한 채 컵 반례를 배우고 두 작업을 차례로 판단한다", () => {
    const store = ManualLearning.memory("combined", "home");
    let at = 0;
    let scene = "tv-example";
    const record = (target: string, signal: ManualSignal, actor: ManualObservation["actor"] = "resident") =>
      store.observe({ scene, actor, signal, target, atMs: ++at, evidence: { ref: scene, offsetMs: at, medium: "external" } });
    const tv = (signal: ManualSignal) => record("tv", signal);
    const cup = (signal: ManualSignal, actor?: ManualObservation["actor"]) => record("cup", signal, actor);
    const leaveCup = () => { cup("drinking"); cup("cup_on_table"); return cup("cup_left"); };
    try {
      tv("tv_on"); tv("watching"); tv("viewer_left"); tv("viewing_area_empty"); tv("tv_off");
      expect(store.reflect("tv", store.cursor, at).versions).toEqual({ fsm: 1, policy: 0 });
      const tvRules = store.snapshot().fsm.edges;
      scene = "personal-cleanup";
      leaveCup(); cup("drink_finished"); cup("cup_empty"); cup("cup_in_sink");
      expect(store.reflect("cup", store.cursor, at).versions).toEqual({ fsm: 2, policy: 0 });
      scene = "helpful-cleanup";
      leaveCup(); cup("drink_finished"); cup("cup_empty"); cup("cup_in_sink", "performer");
      scene = "premature-cleanup";
      expect(leaveCup().runtime.decision?.action).toBe("inspect_cup");
      cup("cup_empty"); cup("cup_in_sink", "performer"); cup("cup_missing_on_return");
      scene = "reuse-example";
      leaveCup();
      at += 10_000;
      cup("cup_reused");
      expect(store.reflect("counterexamples", store.cursor, at).versions).toEqual({ fsm: 3, policy: 1 });
      expect(store.snapshot().fsm.edges.filter(e => e.from === "watching")).toEqual(tvRules);
      scene = "combined-replay";
      expect(leaveCup().runtime).toMatchObject({ current: "drinking", decision: { action: "observe_next" } });
      tv("tv_on");
      expect(tv("watching").runtime).toMatchObject({ current: "watching", timer: null, decision: { action: "inspect_cup" } });
      expect(cup("cup_empty").runtime.decision?.action).toBe("carry_cup");
      expect(cup("cup_in_sink", "performer").runtime.current).toBe("watching");
      expect(tv("viewer_left").runtime.timer?.target).toBe("tv");
      expect(tv("viewing_area_empty").runtime).toMatchObject({ current: "watch_ended", decision: { action: "turn_off" } });
      expect(tv("viewing_area_empty").runtime.decision?.action).not.toBe("turn_off");
      expect(store.snapshot().versions).toEqual({ fsm: 3, policy: 1 });
    } finally { store.close(); }
  });

  it("실제 HTTP 진입점에서 관찰·반성·과거 시점 조회를 분리한다", async () => {
    const home = makeHome();
    const manual = ManualLearning.memory("session", "home");
    const app = createApp({ hub: home.hub, policy: home.policy, manual });
    const { url } = await app.listen(0, "127.0.0.1");
    const request = (path: string, body?: unknown) => fetchRetry(url + "/api/manual-learning" + path, body === undefined ? {} : {
      method: "POST", headers: { "content-type":"application/json" }, body: JSON.stringify(body),
    });
    try {
      expect(await (await request("")).json()).toMatchObject({ seq:0, fsm:{states:[],edges:[]} });
      expect((await request("/observation", { signal:"cup_empty" })).status).toBe(400);
      const observation = { atMs:2, signal:"watching", actor:"resident", target:"tv", scene:"living", evidence:{ref:"external",offsetMs:10,medium:"device"} };
      expect(await (await request("/observation",observation)).json()).toMatchObject({seq:1, observation});
      expect(manual.latest().live).toBeUndefined();
      expect((await request("/reflect",{requestId:"stale",expectedSeq:0})).status).toBe(409);
      const click = {requestId:"ok",expectedSeq:1};
      const reflected = await (await request("/reflect",click)).json();
      expect(await (await request("/reflect",click)).json()).toEqual(reflected);
      expect(await (await request("?seq=0")).json()).toMatchObject({seq:0,entries:[]});
      expect((await request("?seq=3")).status).toBe(409);
      expect(manual.cursor).toBe(2);
    } finally { await app.close(); manual.close(); }
  });

  it("소등 주체를 모르거나 모의 전원만 있으면 개인 습관을 만들지 않는다", () => {
    const store = ManualLearning.memory("uncertain", "home");
    let at = 0;
    const take = (ref: string, signals: ManualSignal[], actor: ManualObservation["actor"], medium: ManualObservation["evidence"]["medium"] = "video") => {
      for (const signal of signals) store.observe({signal, target:"tv", atMs:++at, actor: signal === "tv_off" ? actor : "resident",
        scene:ref, evidence:{ref,offsetMs:at,medium}});
    };
    try {
      take("off-first", ["tv_on","watching","tv_off","viewer_left","viewing_area_empty"], "unknown");
      take("unknown", ["tv_on","watching","viewer_left","viewing_area_empty","tv_off"], "unknown");
      take("simulation", ["tv_on","watching","viewer_left","viewing_area_empty","tv_off"], "resident", "simulated");
      const entry = store.reflect("review", store.cursor, at);
      expect(entry.versions).toEqual({fsm:0,policy:0});
      expect(entry.reflection?.evidence).toEqual([]);
      expect(store.snapshot().fsm).toEqual({states:[],edges:[]});
    } finally { store.close(); }
  });

  it("같은 사용자의 직접 소등·직접 정리·같은 컵 재사용으로 판본을 차례로 갱신한다", () => {
    const store = ManualLearning.memory("resident-one", "home");
    let at = 0;
    let scene = "direct-off";
    const see = (target: string, signal: ManualSignal, actor: ManualObservation["actor"] = "resident") =>
      store.observe({ atMs: ++at, scene, target, signal, actor, evidence: { ref: scene, offsetMs: at, medium: "video" } });
    try {
      see("tv", "tv_on", "unknown"); see("tv", "watching"); see("tv", "tv_off");
      expect(see("tv", "viewer_left").versions.fsm).toBe(0);
      expect(store.reflect("tv", store.cursor, at).versions.fsm).toBe(1);
      const television = store.snapshot().fsm.edges;
      expect(television.some(edge => edge.from === "watching" && edge.action === "start_timer")).toBe(false);
      scene = "cleanup";
      see("cup", "drinking"); see("cup", "cup_on_table", "unknown"); see("cup", "cup_carried_by_resident"); see("cup", "cup_in_sink");
      expect(store.reflect("cleanup", store.cursor, at).versions.fsm).toBe(2);
      scene = "reuse";
      see("cup", "drinking"); see("cup", "cup_on_table", "unknown");
      expect(see("cup", "cup_left").runtime.decision?.action).toBe("inspect_cup");
      see("other-cup", "cup_reused");
      expect(store.reflect("other-cup", store.cursor, at).versions.fsm).toBe(2);
      see("cup", "cup_reused");
      expect(store.reflect("reuse", store.cursor, at).versions).toEqual({fsm:3,policy:1});
      const start = store.cursor;
      scene = "combined";
      see("cup", "drinking"); see("cup", "cup_on_table", "unknown");
      expect(see("cup", "cup_left").runtime.decision?.action).toBe("observe_next");
      see("tv", "tv_on", "unknown");
      expect(see("tv", "watching").runtime.decision?.action).toBe("inspect_cup");
      expect(see("cup", "cup_empty", "unknown").runtime.decision?.action).toBe("carry_cup");
      see("cup", "cup_in_sink", "performer"); see("tv", "viewer_left");
      expect(see("tv", "viewing_area_empty", "unknown").runtime.decision?.action).toBe("turn_off");
      see("tv", "tv_off", "agent");
      expect(store.snapshot().entries.filter(e => e.seq > start).every(e => e.versions.fsm === 3)).toBe(true);
      expect(store.snapshot().fsm.edges.filter(e => e.from === "watching")).toEqual(television);
    } finally { store.close(); }
  });

  it("치워 준 기록이 있어도, 치운 컵을 사용자가 되찾은 이른 정리와 같은 컵 재사용을 보면 다음 활동을 기다리는 판본을 고른다", () => {
    const store = ManualLearning.memory("resident-run", "home");
    let at = 0;
    let scene = "01";
    const see = (signal: ManualSignal, actor: ManualObservation["actor"] = "resident", target = "cup") =>
      store.observe({ atMs: ++at, scene, target, signal, actor, evidence: { ref: scene, offsetMs: at, medium: "video" } });
    try {
      see("tv_on", "unknown", "tv"); see("watching", "resident", "tv"); see("tv_off", "resident", "tv");
      expect(store.reflect("01", store.cursor, at).versions.fsm).toBe(1);
      scene = "03";
      see("drinking"); see("cup_on_table", "unknown"); see("cup_carried_by_resident"); see("cup_in_sink");
      expect(store.reflect("03", store.cursor, at).versions.fsm).toBe(2);
      scene = "04";
      see("drinking"); see("cup_on_table", "unknown");
      expect(see("cup_left").runtime.decision?.action).toBe("inspect_cup");
      expect(see("cup_empty", "unknown").runtime.decision?.action).toBe("carry_cup");
      see("cup_carried", "performer"); see("cup_in_sink", "performer");
      scene = "05";
      see("drinking"); see("cup_on_table", "unknown");
      const early = see("cup_left");
      see("cup_empty", "unknown"); see("cup_carried", "performer"); see("cup_in_sink", "performer");
      see("cup_carried_by_resident"); see("drinking");
      scene = "06";
      see("cup_in_sink", "unknown"); see("drinking");
      scene = "07";
      see("drinking"); see("cup_on_table", "unknown"); see("cup_left");
      at += 28_000;
      see("cup_reused");
      const changed = store.reflect("07", store.cursor, at);
      expect(changed.versions).toEqual({ fsm: 3, policy: 1 });
      expect(changed.reflection?.evidence).toContain(JSON.stringify(["05", early.observation!.evidence.offsetMs, "cup", "cup_left"]));
      scene = "08";
      see("drinking"); see("cup_on_table", "unknown");
      expect(see("cup_left").runtime.decision?.action).toBe("observe_next");
    } finally { store.close(); }
  });

  it("컵 안을 확인하는 중에 시연자가 그 컵을 먼저 들어도 떠난 컵으로 남아, 손에서 본 빔 확정으로 바로 운반을 고른다(실제 04: 59.98초 듦, 61.21초 빔)", () => {
    const store = ManualLearning.memory("resident-run", "home");
    let at = 0;
    let scene = "01";
    const see = (signal: ManualSignal, actor: ManualObservation["actor"] = "resident", target = "cup") =>
      store.observe({ atMs: ++at, scene, target, signal, actor, evidence: { ref: scene, offsetMs: at, medium: "video" } });
    try {
      see("tv_on", "unknown", "tv"); see("watching", "resident", "tv"); see("tv_off", "resident", "tv");
      store.reflect("01", store.cursor, at);
      scene = "03";
      see("drinking"); see("cup_on_table", "unknown"); see("cup_carried_by_resident"); see("cup_in_sink");
      expect(store.reflect("03", store.cursor, at).versions.fsm).toBe(2);
      scene = "04";
      see("drinking"); see("cup_on_table", "unknown");
      expect(see("cup_left").runtime.decision?.action).toBe("inspect_cup");
      const held = see("cup_carried", "performer");
      expect(held.runtime.cup).toMatchObject({ left: true, pending: true, sent: false });
      expect(held.runtime.decision?.action).toBe("wait");
      expect(see("cup_empty", "unknown").runtime.decision).toMatchObject({ action: "carry_cup", target: "cup" });
      expect(see("cup_contents_unknown", "unknown").runtime.decision?.action).toBe("wait");
      see("cup_in_sink", "performer");
      scene = "05";
      see("drinking"); see("cup_on_table", "unknown");
      const early = see("cup_left");
      see("cup_empty", "unknown"); see("cup_carried", "performer"); see("cup_in_sink", "performer");
      see("cup_carried_by_resident"); see("drinking");
      scene = "07";
      see("drinking"); see("cup_on_table", "unknown"); see("cup_left");
      at += 28_000;
      see("cup_reused");
      const changed = store.reflect("07", store.cursor, at);
      expect(changed.versions).toEqual({ fsm: 3, policy: 1 });
      expect(changed.reflection?.evidence).toContain(JSON.stringify(["05", early.observation!.evidence.offsetMs, "cup", "cup_left"]));
    } finally { store.close(); }
  });

  it.each(["no inspection","resident"] as const)("확인을 고르지 않았거나 주민이 들고 가면 컵 들고 감은 지금처럼 떠난 컵을 거둔다 %s", mode => {
    const cup = { id: "cup", episode: "e", onTable: true, contents: "unknown" as const, left: true, nextKnown: false, pending: true, sent: false,
      ...(mode === "no inspection" ? {} : { inspecting: true as const }) };
    const r = advance({ ...idle(), current: "drinking", cup }, emptyFsm(), basePolicy(),
      { atMs: 1, signal: "cup_carried", target: "cup", actor: mode === "resident" ? "resident" : "performer", scene: "s", evidence: { ref: "s", offsetMs: 1, medium: "video" } });
    expect(r.cup).toMatchObject({ left: false, pending: false });
  });

  it.each(["cup_on_table","cup_reused"] as const)("시연자가 든 확인 중 컵이 식탁에 다시 놓이거나(%s) 새로 쓰이면 시연자 듦·확인 표시를 지운다", signal => {
    const cup = { id: "cup", episode: "e", onTable: false, contents: "unknown" as const, left: true, nextKnown: false, pending: true, sent: false,
      inspecting: true as const, performerHeld: true as const };
    const r = advance({ ...idle(), current: "drinking", cup }, emptyFsm(), basePolicy(),
      { atMs: 1, signal, target: "cup", actor: signal === "cup_reused" ? "resident" : "unknown", scene: "s", evidence: { ref: "s", offsetMs: 1, medium: "video" } });
    expect(r.cup?.performerHeld).toBeUndefined();
    expect(r.cup?.inspecting).toBe(signal === "cup_on_table" ? true : undefined);
  });

  it.each(["cup_carried_by_resident","cup_carried"] as const)("마신 컵을 직접 들고 간 기록(%s)과 식탁에 남기고 떠난 기록을 구별한다", carried => {
    const store = ManualLearning.memory("carry", "home");
    try {
      const observations = ["drinking","cup_on_table",carried,"cup_in_sink"] as const;
      for (const [atMs, signal] of observations.entries()) store.observe({atMs,signal,target:"cup",actor:"resident",scene:"kitchen",evidence:{ref:"recording",offsetMs:atMs,medium:"external"}});
      const learned = store.reflect("reflect", store.cursor, 20);
      expect(learned.versions).toEqual({fsm:1,policy:0});
      for (const [i, signal] of (["drinking","cup_on_table",carried,"cup_empty"] as const).entries()) {
        const e = store.observe({ atMs:21+i,signal,target:"cup",actor:"resident",scene:"next",evidence:{ref:"next",offsetMs:i,medium:"video"} });
        expect(e.runtime.decision?.action).not.toBe("carry_cup");
      }
      expect(learned.reflection?.comparisons[0]?.scores.missedHelp).toBe(0);
      expect(learned.reflection?.comparisons[2]?.unrecognizedPersonalCleanup).toBe(0);
    } finally { store.close(); }
  });

  it.each(["performer","agent"] as const)("다른 주체(%s)가 든 컵은 식탁에서 지우고 개인의 정리 습관으로 학습하지 않는다", carrier => {
    const store = ManualLearning.memory("transit", "home");
    const record = (atMs:number, signal:ManualSignal, actor:ManualObservation["actor"]) =>
      store.observe({atMs,signal,actor,target:"cup",scene:"kitchen",evidence:{ref:"recording",offsetMs:atMs,medium:"external"}});
    try {
      record(1,"drinking","resident");
      record(2,"cup_on_table","unknown");
      record(3,"cup_left","resident");
      const inHand = record(4,"cup_carried",carrier);
      expect(inHand.runtime.cup).toMatchObject({onTable:false,left:false,pending:false,sent:false});
      expect(inHand.runtime.decision?.action).toBe("wait");
      record(5,"cup_in_sink",carrier);
      expect(store.reflect("reflect",store.cursor,6).versions).toEqual({fsm:0,policy:0});
    } finally {store.close();}
  });

  it("같은 방의 다른 촬영으로 넘어가면 이전 시야로 소등하지 않고 배운 판본은 유지한다", () => {
    const store = ManualLearning.memory("resident", "home");
    let at = 0;
    const see = (ref: string, signal: ManualSignal) => store.observe({ atMs: ++at, actor:"resident", target:"tv",
      scene:"living-room", signal, evidence:{ref, offsetMs:at, medium:"video"} });
    try {
      see("first", "tv_on"); see("first", "watching"); see("second", "tv_off");
      expect(store.reflect("unrelated", store.cursor, at).versions.fsm).toBe(0);
      see("third", "tv_on"); see("third", "watching"); see("third", "tv_off");
      expect(store.reflect("together", store.cursor, at).versions.fsm).toBe(1);
      see("fourth", "tv_on"); see("fourth", "watching"); see("fourth", "viewer_left");
      const next = see("fifth", "viewing_area_empty");
      expect(next.runtime.tv).toMatchObject({power:"unknown",left:false});
      expect(next.runtime.decision?.action).toBe("wait");
      expect(next.versions.fsm).toBe(1);
    } finally { store.close(); }
  });

  it("폰 안내·응답을 소유한 계획에 멱등 기록하고 컵 운반 결과는 따로 기다린다", () => {
    const store = ManualLearning.memory("phone", "home");
    try {
      const command = {kind:"phone_command",planId:"plan:manual-123",step:"pick",text:"컵을 들어 주세요"} as const;
      expect(store.receipt(command, 2, "step")).toBeUndefined();
      expect(store.claimDispatch("manual-123",1,undefined,()=>false)).toBe(false);
      expect(store.claimDispatch("manual-123", 1)).toBe(true);
      expect(store.claimDispatch("manual-123",1,undefined,()=>{ throw new Error("duplicate"); })).toBe(false);
      const sent = store.receipt(command, 2, "step");
      expect(store.receipt(command, 3, "step")).toEqual(sent);
      const answer = store.receipt({kind:"phone_response",planId:command.planId,step:"pick",choice:"done",via:"button"}, 4, "button1");
      expect(answer?.receipt?.kind).toBe("phone_response");
      expect(store.snapshot().entries.some(e=>e.receipt?.kind==="execution")).toBe(false);
    } finally { store.close(); }
  });

  it("변환 영상은 등록된 원본 영상 해시·재생 시점으로 조회하고 물리 폰 패킷의 영상 표시는 버린다", async () => {
    const folder = mkdtempSync(join(tmpdir(), "media-source-"));
    const digest = "4".repeat(64);
    const clip = digest + ".mp4";
    try {
      writeFileSync(join(folder,clip),"converted");
      writeFileSync(join(folder,"alias.mp4"),"converted");
      writeFileSync(join(folder,"sources.json"),JSON.stringify([{source:"original.mov",ref:digest,durationMs:2000,phone:"/phone/?clip="+clip}]));
      const video = new VideoEvidence(folder);
      expect(await video.open(clip)).toBe("sha256:"+digest);
      expect(await video.open("alias.mp4")).not.toBe("sha256:"+digest);
      const frame = {kind:"engine",width:128,height:64,media:{clip,offsetMs:777}} as const;
      video.mark(100,frame.media); video.mark(999,frame.media);
      expect(video.at(100)).toEqual({ref:"sha256:"+digest,offsetMs:777,medium:"video"});
      expect(video.at(999)).toEqual(video.at(100));
      expect(video.at(500)).toBeNull();
      video.mark(501);
      expect(video.recorded(501)).toBe(true);
      expect(video.at(501)).toBeNull();
      video.markCamera(999);
      video.mark(999,frame.media);
      expect(video.at(999)).toBeNull();
      video.mark(100,{clip:"alias.mp4",offsetMs:777});
      expect(video.at(100)).toBeNull();
      expect(engineHeader(frame,false).media).toBeUndefined();
    } finally { rmSync(folder,{recursive:true,force:true}); }
  });

  it("다시 열면 증거 순서와 판본이 같고 세션·집·런타임이 분리된다", async () => {
    const graph = new MemoryGraph();
    const one = await ManualLearning.load(graph, "runtime", "one", "a");
    const two = await ManualLearning.load(graph, "runtime", "two", "a");
    const otherHome = await ManualLearning.load(graph, "runtime", "one", "b");
    const otherRuntime = await ManualLearning.load(graph, "other", "one", "a");
    const input = observation("tv_off", 5);
    const more = [observation("tv_on", 10), observation("watching", 20), observation("tv_off", 35)];
    let snapshot: ReturnType<ManualLearning["snapshot"]>;
    try {
      one.observe(input);
      expect(one.observe({...input,atMs:20,scene:"replay"}).seq).toBe(1);
      expect(() => one.observe({...input,actor:"performer"})).toThrow();
      expect(two.cursor).toBe(0);
      expect(otherHome.cursor).toBe(0);
      expect(otherRuntime.cursor).toBe(0);
      expect(() => one.reflect("obsolete",0,3)).toThrow();
      expect(() => one.restore("unseen",1,{fsm:77,policy:22},4)).toThrow();
      expect(one.cursor).toBe(1);
      more.forEach(o => one.observe(o));
      const reflected = one.reflect("review", 4, 36);
      expect(reflected.versions.fsm).toBe(1);
      expect(one.reflect("review-repeat", 4, 37)).toEqual(reflected);
      expect(one.claimDispatch("manual-restart", 38)).toBe(true);
      snapshot = one.snapshot();
    } finally { await Promise.all([one.close(), two.close(), otherHome.close(), otherRuntime.close()]); }
    const reopened = await ManualLearning.load(graph, "runtime", "one", "a");
    try {
      expect(reopened.snapshot()).toEqual(snapshot);
      expect(reopened.observe(input).seq).toBe(1);
      expect(reopened.reflect("review-repeat", 4, 39)).toEqual(snapshot.entries.at(-1));
      expect(reopened.claimDispatch("manual-restart", 40)).toBe(false);
      expect(reopened.receipt({ kind: "phone_command", planId: "plan:manual-restart", step: "off", text: "TV 끄기" }, 41, "done")?.receipt?.selection)
        .toEqual({ seq: snapshot.seq, versions: snapshot.versions });
    } finally { await reopened.close(); }
  });

  it("저장 실패를 알리고 다음 쓰기에서 앞선 증거도 저장한다", async () => {
    const graph = new MemoryGraph();
    const logs: string[] = [];
    const store = await ManualLearning.load(graph, "runtime", "one", "a", { log: line => logs.push(line) });
    await store.flush();
    graph.fail();
    store.observe(observation("tv_on", 5));
    await expect(store.flush()).rejects.toThrow("그래프 저장 실패");
    await expect(store.flush()).rejects.toThrow("그래프 저장 실패");
    expect(store.healthy()).toBe(false);
    expect(logs).toContainEqual(expect.stringContaining("Neo4j 저장 실패(runtime)"));

    const gate = graph.gate();
    store.observe(observation("watching", 10));
    let closed = false;
    const closing = store.close().then(() => { closed = true; });
    try {
      expect(await graph.load("runtime", "ManualEntry")).toEqual([]);
      expect(closed).toBe(false);
    } finally {
      gate.open();
      await closing;
    }
    expect(store.healthy()).toBe(true);
    const reopened = await ManualLearning.load(graph, "runtime", "one", "a");
    expect(reopened.snapshot().entries.map(entry => entry.observation?.signal)).toEqual(["tv_on", "watching"]);
    await reopened.close();
  });
});
