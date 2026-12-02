import { expect, it } from "vitest";
import type { ManualRuntime } from "../src/contract/manual-learning.js";
import type { WorldObject, WorldView } from "../src/contract/world.js";
import { manualCupStillTarget } from "../src/server/home/manual-cup.js";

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
