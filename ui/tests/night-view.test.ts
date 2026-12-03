// 밤 자기반성 화면 자료: resident-run-U1203a 실제 밤 판본(V1~V3)과 촬영 기록(01·03·05·06·07)에서 시안 글(바탕화면 「자기반성 화면 시안.html」)이 나오는지.
import { describe, expect, it } from "vitest";
import { clockText, nightView, type SessionRecord } from "../src/dashboard/night-view";
import session from "./fixtures/night-U1203a.json";

const record = session as unknown as SessionRecord;
const TV = ["TV 시청 중", "TV 시청 끝"], CUP = ["음수 중", "음수 끝"];
const TV_EDGE = { from: "TV 시청 중", to: "TV 시청 끝", kind: "straight", label: ["자리 떠남(소파) / TV 끄기"] };

describe("nightView", () => {
  it("V0 → V1: 빈 어제 FSM, 오늘 TV 끄기 전이가 새로 생김, 1일 기록", () => {
    expect(nightView(record, 1)).toEqual({
      title: "밤 자기반성",
      sub: "사용자 FSM · V0 → V1",
      before: { version: 0, head: "어제 FSM · V0", states: [], edges: [] },
      after: { version: 1, head: "오늘 FSM · V1", states: TV, edges: [{ ...TV_EDGE, mark: "new" }] },
      day: "1일 기록",
      events: [{ take: "01 TV 직접 끄기", rows: [["0:14", "TV 켜짐"], ["0:36", "TV 꺼짐"], ["0:37", "자리 떠남(소파)"]] }],
    });
  });

  it("V1 → V2: 음수 세 전이가 새로 생김, 2일 기록", () => {
    expect(nightView(record, 2)).toEqual({
      title: "밤 자기반성",
      sub: "사용자 FSM · V1 → V2",
      before: { version: 1, head: "어제 FSM · V1", states: TV, edges: [TV_EDGE] },
      after: { version: 2, head: "오늘 FSM · V2", states: [...TV, ...CUP], edges: [TV_EDGE,
        { from: "음수 중", to: "음수 끝", kind: "top", label: ["자리 떠남(의자) / 컵 치우기"], mark: "new" },
        { from: "음수 중", to: "음수 끝", kind: "straight", label: ["컵을 싱크대에 넣음"], mark: "new" },
        { from: "음수 끝", to: "음수 중", kind: "back", label: ["마시기 시작 · 컵을 듦"], mark: "new" }] },
      day: "2일 기록",
      events: [{ take: "03 컵 직접 정리", rows: [["0:29", "마시기 시작"], ["0:37", "자리 떠남(의자)"], ["0:41", "컵을 듦"], ["0:50", "컵을 싱크대에 넣음"]] }],
    });
  });

  it("V2 → V3: 자리 떠남 / 컵 치우기는 빠지고(어제 그림 점선), 자기 고리 둘과 Timeout / 컵 치우기, 타이머 16초, 3일 기록", () => {
    expect(nightView(record, 3)).toEqual({
      title: "밤 자기반성",
      sub: "사용자 FSM · V2 → V3",
      before: { version: 2, head: "어제 FSM · V2", states: [...TV, ...CUP], edges: [TV_EDGE,
        { from: "음수 중", to: "음수 끝", kind: "top", label: ["자리 떠남(의자) / 컵 치우기"], mark: "gone" },
        { from: "음수 중", to: "음수 끝", kind: "straight", label: ["컵을 싱크대에 넣음"] },
        { from: "음수 끝", to: "음수 중", kind: "back", label: ["마시기 시작 · 컵을 듦"] }] },
      after: { version: 3, head: "오늘 FSM · V3", states: [...TV, ...CUP], timer: { state: "음수 중", text: "타이머 16초" }, edges: [TV_EDGE,
        { from: "음수 중", to: "음수 중", kind: "loopTop", label: ["자리 떠남(의자) / Start_Timer"], mark: "new" },
        { from: "음수 중", to: "음수 중", kind: "loopLeft", label: ["앉음(의자) · 사람 나타남", "/ Stop_Timer"], mark: "new" },
        { from: "음수 중", to: "음수 끝", kind: "top", label: ["Timeout / 컵 치우기"], mark: "new" },
        { from: "음수 중", to: "음수 끝", kind: "straight", label: ["컵을 싱크대에 넣음"] },
        { from: "음수 끝", to: "음수 중", kind: "back", label: ["마시기 시작 · 컵을 듦"] }] },
      day: "3일 기록",
      events: [
        { take: "05 이른 컵 정리", rows: [["0:30", "자리 떠남(의자) / 컵 치우기"]] },
        { take: "06 빈 식탁에 복귀", rows: [["0:18", "사람 나타남"], ["0:46", "마시기 시작"]] },
        { take: "07 같은 컵 재사용", rows: [["0:30", "자리 떠남(의자) / 컵 치우기"], ["0:51", "사람 나타남"], ["1:02", "컵 치우기 취소"], ["1:08", "마시기 시작"]] },
      ],
    });
  });

  // 시연 기준 8절(12-03 17:30): 밤 반성이 V3에 넣는 시청 중 화살표(src/brain/manual/reflection.ts WATCH_EDGE)를 오늘 그림에 빨강으로 더한다
  it("V2 → V3: V3에 시청 중 화살표가 있으면 음수 중 → TV 시청 중을 새 전이(빨강)로, 슬라이드 10번 표기 글로 더한다. 나머지는 그대로다", () => {
    const watch = { on: ["tv on", "sat down(sofa)"], when: ["tv on", "sat down(sofa)"], action: "clear cup", to: "watching_tv ongoing" };
    const versions = record.versions.map((v) => (v.version !== 3 ? v : { ...v, fsm: { states: v.fsm.states.map((x) => (x.id === "drinking ongoing" ? { ...x, next: [...x.next, watch] } : x)) } }));
    const view = nightView({ ...record, versions }, 3)!;
    expect(view.after.edges.at(-1)).toEqual({ from: "음수 중", to: "TV 시청 중", kind: "rise", label: ["TV 켜짐 · 앉음(소파) / 치우기(컵)"], mark: "new" });
    expect(view.after.edges.slice(0, -1)).toEqual(nightView(record, 3)!.after.edges);
    expect(view.before).toEqual(nightView(record, 3)!.before);
  });

  it("판본에 그 전이가 없으면 그리지 않는다(실제 FSM에서 읽음)", () => {
    const v1 = record.versions[0]!;
    const without = { ...record, versions: [{ ...v1, fsm: { states: v1.fsm.states.map((s) => ({ ...s, next: s.next.filter((e) => e.action !== "turn off tv") })) } }] };
    expect(nightView(without, 1)!.after.edges).toEqual([]);
    expect(nightView(record, 4)).toBeNull();
  });

  it("기록에 없는 사건은 줄을 뺀다", () => {
    const takes = record.takes.map((t) => (t.take === 7 ? { ...t, history: [] } : t));
    expect(nightView({ ...record, takes }, 3)!.events[2]!.rows.map((r) => r[1])).toEqual(["자리 떠남(의자) / 컵 치우기", "사람 나타남", "마시기 시작"]);
  });

  it("영상 시각 글", () => {
    expect([clockText(0), clockText(37_210), clockText(68_759), clockText(-40)]).toEqual(["0:00", "0:37", "1:08", "0:00"]);
  });
});
