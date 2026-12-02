// 판단 글을 만드는 쪽(keyword, src/brain/keyword/text.ts KeywordGraph)과 읽는 쪽(사용자 FSM 낮 판단, src/brain/userfsm/pick.ts)이 같은 줄 모양을 쓰는지 본다.
// 실제 KeywordGraph가 쓴 글을 TriggerPicker에 넣는다(LLM은 정해 둔 답을 돌려주는 가짜).
import { describe, expect, it } from "vitest";
import type { WorldFact, WorldObject, WorldPerson, WorldView } from "../src/contract/world.js";
import { CAMERA_TRIGGERS, STATES } from "../src/brain/keyword/lists.js";
import { KeywordGraph } from "../src/brain/keyword/text.js";
import type { PamMessage } from "../src/brain/pam/prompt.js";
import { TriggerPicker, type PickLists } from "../src/brain/userfsm/pick.js";

const T = (sec: number) => Date.parse("2026-12-02T21:00:00+09:00") + sec * 1000;
const fact = (value: string, since: number, at: number): WorldFact => ({ value, at_ms: at, since_ms: since, certainty: "confirmed" });
const person = (at: number, p: Partial<WorldPerson> = {}): WorldPerson => ({
  visible: true, since_ms: T(0), last_seen_ms: at, count: 1, room: "living", room_label: "거실", position: null, near: [], holding: [], position_ms: null,
  answered_ms: at, facts: {}, ...p,
});
const cup = (at: number, facts: WorldObject["facts"]): WorldObject => ({
  id: "cup_2", cls: "cup", position: null, surface: null, surface_label: null, room: "living", error_m: null, status: "present", first_seen_ms: T(0), last_seen_ms: at,
  last_in_view_ms: at, facts, answered_ms: at, devices: [], closer_hold: false, followed_by: null,
} as WorldObject);
const view = (at: number, p: Partial<WorldPerson>, objects: WorldObject[] = []): WorldView =>
  ({ at_ms: at, objects, fixtures: [], devices: [], eye: null, frame_ms: null, vlm_missing: 0, yolo_missing: 0, person: person(at, p) } as unknown as WorldView);

const lists: PickLists = { states: [...STATES], triggers: Object.entries(CAMERA_TRIGGERS).map(([name, rule]) => ({ name, rule })) };
const answer = (trigger: string, evidence?: object) => JSON.stringify({ state: "unknown", trigger, ...(evidence ? { evidence } : {}) });
const posture = (relation: string, object: string) => ({ subject: "person", relation, object, change: "start" });
const llm = (answers: string[]) => {
  const seen: PamMessage[][] = [];
  return { seen, complete: async (m: PamMessage[]) => { seen.push(m); return answers.shift() ?? answer("none"); } };
};

describe("판단 글(keyword) → 낮 판단(userfsm)", () => {
  it("소파에 앉음·누움·사람 사라짐: KeywordGraph가 쓴 줄이 있으면 받는다", async () => {
    const g = new KeywordGraph({ offsetMinutes: 540 });
    const sit = g.text(view(T(2), { facts: { posture_rel: fact("sitting_on.sofa", T(1), T(2)) } }), [], T(2));
    const lie = g.text(view(T(4), { facts: { posture_rel: fact("lying_on.sofa", T(3), T(4)) } }), [], T(4));
    const away = g.text(view(T(8), { visible: false, since_ms: T(7) }), [], T(8));
    expect(sit).toContain("start {person}{sitting_on}{sofa}");
    expect(lie).toContain("start {person}{lying_on}{sofa}");
    expect(away).toContain("21:00:07 start {person}{not_visible}");
    expect(away).toContain("end {person}{living}");
    const p = new TriggerPicker(llm([answer("sat down(sofa)", posture("sitting_on", "sofa")), answer("lay down on sofa", posture("lying_on", "sofa")), answer("person disappeared", { class: "person", attribute: "place", from: "living", to: "not_visible" })]), lists);
    expect((await p.pick(sit, T(2), "idle")).result.trigger).toBe("sat down(sofa)");
    expect(await p.pick(lie, T(4), "idle")).toMatchObject({ result: { trigger: "lay down on sofa" }, rejected: [] });
    expect(await p.pick(away, T(8), "idle")).toMatchObject({ result: { trigger: "person disappeared" }, rejected: [] });
  });

  it("앉아 있는 글에서 고른 «소파에 누움»은 버리고, 코드가 그 글의 앉음(소파)을 낸다", async () => {
    const g = new KeywordGraph({ offsetMinutes: 540 });
    const sit = g.text(view(T(2), { facts: { posture_rel: fact("sitting_on.sofa", T(1), T(2)) } }), [], T(2));
    const p = new TriggerPicker(llm([answer("lay down on sofa", posture("lying_on", "sofa"))]), lists);
    expect(await p.pick(sit, T(2), "idle")).toMatchObject({ result: { trigger: "sat down(sofa)" }, rejected: ["판단 글에 «start {person}{lying_on}{sofa}» 줄이 없는데 고른 «lay down on sofa»"] });
  });

  it("마심: 관계 줄이 그대로 관찰에 들어가고, 새 줄에만 (새로)가 붙는다", async () => {
    const g = new KeywordGraph({ offsetMinutes: 540 });
    const hold = g.text(view(T(2), { holding: ["cup_2"] }, [cup(T(2), { place: fact("in_hand", T(1), T(2)), contents: fact("has_contents", T(1), T(2)) })]), [], T(2));
    const drink = g.text(view(T(4), { holding: ["cup_2"] }, [cup(T(4), { place: fact("in_hand", T(1), T(4)), contents: fact("has_contents", T(1), T(4)), contact: fact("mouth_on", T(3), T(4)) })]), [], T(4));
    const m = llm([answer("none"), answer("none")]);
    const p = new TriggerPicker(m, lists);
    await p.pick(hold, T(2), "idle");
    await p.pick(drink, T(4), "idle");
    const observed = (m.seen[1]![1] as { content: { text: string }[] }).content[0]!.text;
    expect(observed).toContain("(새로) 21:00:03 start {person}{mouth_on}{cup_2}");
    expect(observed).not.toContain("(새로) 21:00:01 start {person}{holding}{cup_2}");
    expect(observed).toContain("{cup_2}{has_contents}{living}");
  });

  it("트리거 기준에 나오는 관계·상태 낱말은 낮 지시문(한국어·영어)이 모두 설명한다", async () => {
    const words = new Set<string>();
    for (const rule of Object.values(CAMERA_TRIGGERS)) for (const [, w] of rule.matchAll(/\{(?:person|cup_N)\}\{([a-z_|]+)\}/g)) for (const x of w!.split("|")) words.add(x);
    expect(words.size).toBeGreaterThan(5);
    for (const lang of ["ko", "en"] as const) {
      const m = llm([answer("none")]);
      await new TriggerPicker(m, lists, { lang }).pick("", T(0), "idle");
      const system = (m.seen[0]![0] as { content: string }).content;
      for (const w of words) expect(system, `${lang}: ${w}`).toContain(w);
    }
  });
});
