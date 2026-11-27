// 쓰는 중 지킴(UseWatch): 사람이 손대는 행동의 대상을 쓰는 것을 보면 그 사람이 사라질 때까지 붙잡고, 붙잡은 동안 그쪽으로 사람을 보내지 않는다(mayApproach).
import { describe, expect, it } from "vitest";
import { USE_THOUGHT } from "../src/act/labels.js";
import type { WorldObject, WorldView } from "../src/contract/world.js";
import { UseWatch } from "../src/manage/use.js";

const fact = (value: string, at = 9_000) => ({ value, at_ms: at, since_ms: at, certainty: "confirmed" as const });
const NOONCHI = ["컵 치우기", "사용자에게 물어보기", "세탁물 건조기로 옮기기", "에어컨 켜기", "컵에 물 채워 주기", "컵에 콜라 따라 주기"];
const cup = (id = "cup_1", o: Partial<WorldObject> = {}): WorldObject => ({
  id, cls: "cup", position: [2, 0.75, 1], surface: "t", surface_label: "식탁", room: "hall", error_m: 0.1, status: "present",
  first_seen_ms: 0, last_seen_ms: 9_000, last_in_view_ms: 9_000, facts: { place: fact("on_table") }, answered_ms: null, devices: [], closer_hold: false, followed_by: null, ...o,
});
type Who = { act?: string; holding?: string[]; count?: number; factAt?: number } | null;

/** 식탁 물건이 있는 집. who로 사람을 바꾼 뒤 한 번 다시 본다(null이면 안 보임, act 활동, holding 든 물건 id, count 보인 사람 수(기본 1),
 *  factAt 활동·듦 사실을 찍은 때(기본 지금)). 사람이 새로 보이면 그때가 since_ms다. thoughts: 생각 말풍선에 올린 글. */
function watchSetup(objects: () => WorldObject[] = () => [cup()]) {
  let who: Who = null;
  let since = 0;
  let now = 10_000;
  const thoughts: string[] = [];
  const world = (): WorldView => {
    const base: WorldView = {
      at_ms: now, objects: objects(), fixtures: [], devices: [], eye: null, frame_ms: null, vlm_missing: 0, yolo_missing: 0,
      person: { visible: false, since_ms: 0, last_seen_ms: null, count: 0, room: null, room_label: null, position: null, near: [], holding: [], position_ms: null, answered_ms: null, facts: {} },
    };
    if (!who) return base;
    const at = who.factAt ?? now;
    const facts = { ...(who.act ? { activity: fact(who.act, at) } : {}), ...(who.holding ? { holding: fact("holding_object", at) } : {}) };
    return { ...base, person: { ...base.person, visible: true, since_ms: since, last_seen_ms: now, count: who.count ?? 1, holding: who.holding ?? [], facts } };
  };
  const use = new UseWatch({ world, touching: () => false, tasks: () => NOONCHI, thought: (t) => thoughts.push(t) });
  const set = (p: Who) => {
    now += 250;
    if (p && !who) since = now;
    who = p;
    use.update();
  };
  const may = (id = "cup_1") => use.mayApproach({ cls: "cup", id });
  return { use, thoughts, who: set, may, now: () => now };
}

describe("쓰는 중 지킴", () => {
  it("사람이 사라지면 풀고, 다시 나타나 쓰지 않으면 다가가도 되며, 또 쓰면 다시 붙잡는다", () => {
    const s = watchSetup();
    s.who({ act: "drinking" });
    expect(s.may()).toBe(false);
    s.who(null);
    expect(s.may()).toBe(true);
    s.who({});
    expect(s.may()).toBe(true);
    s.who({ holding: ["cup_1"] });
    expect(s.may()).toBe(false);
    expect(s.thoughts).toEqual([USE_THOUGHT.act("마시는 중"), USE_THOUGHT.holding("컵")]);
  });

  it("다른 물건을 쓰는 것은 영향이 없다(병을 들어도 컵에는 다가가도 된다)", () => {
    const s = watchSetup(() => [cup(), cup("bottle_1", { cls: "bottle", position: [4, 0.75, 1] })]);
    s.who({ holding: ["bottle_1"] });
    expect(s.may()).toBe(true);
    expect(s.thoughts).toEqual([]);
  });

  // Codex(638302d use.ts:64): 보인 사람 수가 줄었다는 것만으로 풀어, 컵을 쓰는 사람은 남고 같이 있던 사람만 나가도 보호가 풀렸다.
  // World State는 사람을 한 묶음으로 세어 누가 나갔는지 모르므로 사람이 모두 사라질 때까지 지킨다
  it("같이 있던 사람이 나가 보인 사람 수가 줄어도(누가 나갔는지 모름) 보호를 지키고, 사람이 모두 사라지면 푼다", () => {
    const s = watchSetup();
    s.who({ act: "drinking", count: 2 });
    const drankAt = s.now();
    s.who({ act: "drinking", count: 1, factAt: drankAt });
    expect(s.may()).toBe(false);
    s.who(null);
    s.who({});
    expect(s.may()).toBe(true);
    expect(s.thoughts).toHaveLength(1);
  });

  // Codex(65d1360 use.ts:25): 종류로 지켜 cup_1을 쓰면 다른 cup_2도 막혔다
  it("쓰는 물건을 알면 그 물건만 지킨다: cup_1을 들면 cup_2에는 다가가도 되고, 무엇을 들었는지 모르면 컵 모두 기다린다", () => {
    const two = () => [cup(), cup("cup_2", { position: [2.5, 0.75, 1], last_seen_ms: 9_500 })];
    const known = watchSetup(two);
    known.who({ holding: ["cup_1"] });
    expect(known.may("cup_1")).toBe(false);
    expect(known.may("cup_2")).toBe(true);
    const unknown = watchSetup(two);
    unknown.who({ holding: [] });
    expect(unknown.may("cup_1")).toBe(false);
    expect(unknown.may("cup_2")).toBe(false);
  });
});
