import { expect, it } from "vitest";
import type { ManualRuntime } from "../src/contract/manual-learning.js";
import type { WorldObject, WorldView } from "../src/contract/world.js";
import { ManualCupFeed, manualCupStillTarget } from "../src/server/home/manual-cup.js";
import type { HomeCore } from "../src/server/home/core.js";

const episode = "[\"sha256:05\",21570,\"cup_1\",\"drinking\"]";
type Cup = NonNullable<ManualRuntime["cup"]>;
const runtimeCup = (c: Partial<Cup>): Cup => ({ id: "cup_1", episode, scene: "s", contents: "empty", onTable: true, left: true,
  nextKnown: false, pending: true, sent: false, ...c });
const world = (o: Partial<WorldObject>) => ({ objects: [{ id: "cup_1", cls: "cup", status: "present", facts: {}, ...o }] }) as unknown as WorldView;
const inHand = { facts: { place: { value: "in_hand", certainty: "confirmed", at_ms: 45_570, since_ms: 44_370 } } } as Partial<WorldObject>;
const carry = { target: "cup_1", episode };

it("치우기로 판단한 뒤 시연자가 먼저 든 같은 컵은 계획 대상으로 남는다", () => {
  const picked = runtimeCup({ onTable: false, left: false, pending: false, sent: true });
  expect(manualCupStillTarget(carry, picked, world({ ...inHand, handling: { actor: "performer", action: "carry", at_ms: 45_570 } }), ["cup_1"])).toBe(true);
});

it("식탁에 남은 컵, 안 보기 계획, 사용자가 든 컵, 다른 회차는 원래 규칙대로 본다", () => {
  expect(manualCupStillTarget(carry, runtimeCup({}), world({}), ["cup_1"])).toBe(true);
  const picked = runtimeCup({ onTable: false, left: false, pending: false, sent: true });
  const performer = world({ ...inHand, handling: { actor: "performer", action: "carry", at_ms: 45_570 } });
  expect(manualCupStillTarget({ ...carry, inspectOnly: true }, picked, performer, ["cup_1"])).toBe(false);
  expect(manualCupStillTarget(carry, picked, world({ ...inHand, handling: { actor: "resident", action: "carry", at_ms: 45_570 } }), ["cup_1"])).toBe(false);
  expect(manualCupStillTarget(carry, runtimeCup({ onTable: false, left: false, pending: false, sent: false }), performer, ["cup_1"])).toBe(false);
  expect(manualCupStillTarget(carry, { ...picked, episode: "other" }, performer, ["cup_1"])).toBe(false);
  expect(manualCupStillTarget(carry, picked, performer, ["cup_2"])).toBe(false);
});

it.each(["performer held during inspection","no inspection hold","resident holds","stale"] as const)(
  "컵 안 확인 중에 시연자가 든 떠난 컵은 손에서 본 빔 확정으로 바로 운반 계획을 낸다(식탁 위가 아니어도, 실제 04 61.21초) %s", mode => {
    const now = 61_300;
    const pushed: { decision: { manualCup?: unknown } }[] = [];
    const cup = runtimeCup({ onTable: false, contents: "empty", sent: true, leftEvidence: "left", inspecting: true,
      ...(mode === "no inspection hold" ? {} : { performerHeld: true as const }) });
    const latest = { seq: 49, atMs: now - 100, videoRun: "run-1", live: false, versions: { fsm: 2, policy: 0 },
      runtime: { cup, decision: { action: "carry_cup", reason: "빔", target: "cup_1", id: "d" } } };
    const core = {
      nowMs: () => now, phoneReady: true, out: { brain: { push: (_t: string, m: { decision: { manualCup?: unknown } }) => pushed.push(m) } },
      phone: { videoRun: () => "run-1", acceptsManualActions: () => true },
      manual: { latest: () => latest, session: "s", canDispatchFrom: () => true, claimDispatch: (_id: string, _at: number, _k: string, send: () => void) => { send(); return true; } },
      goalFacts: { meal: { surfaces: ["dining"] } }, brainMirror: { rev: () => 1 }, mode: () => "noonchi", tracker: { placed: () => new Map() },
    };
    const held = world({ ...inHand, last_seen_ms: mode === "stale" ? now - 20_000 : now - 100, surface: null,
      facts: { ...inHand.facts, contents: { value: "empty", certainty: "confirmed", at_ms: 61_208, since_ms: 61_208 } },
      handling: { actor: mode === "resident holds" ? "resident" : "performer", action: "carry", at_ms: 59_975 } });
    (held as unknown as { person: object }).person = { visible: false, count: 0, holding: [] };
    new ManualCupFeed(core as unknown as HomeCore).dispatch(held);
    expect(pushed.map(m => m.decision.manualCup)).toEqual(mode === "performer held during inspection"
      ? [{ target: "cup_1", episode, policyVersion: 0, selection: "carry_cup" }] : []);
  });
