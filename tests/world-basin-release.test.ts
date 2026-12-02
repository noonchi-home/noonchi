import { expect, it } from "vitest";
import type { SceneObservation } from "../src/contract/observe.js";
import { WorldInputs } from "../src/world/node.js";
import { WorldState } from "../src/world/state/world.js";
import { det } from "./helpers/detectors.js";

const basin = { id: "kitchen-basin", label: "싱크대", kind: "sink" as const, center: [8, 4] as [number, number], top: .9, radius: 1,
  basin: { center: [8, 4] as [number, number], size: [.8, .6] as [number, number], facing_deg: 0 } };
const cup = { id: "v1", cls: "cup", box: { x: .4, y: .45, w: .12, h: .14 }, det: null };

/** Carry to the basin, the grip over the rim at 7 s, then the photos after it. */
function release(after: { by: string; cups?: typeof cup[]; gap?: boolean; unlabelledCarry?: boolean; citedMs?: number }) {
  const world = new WorldState({ evidenceStepMs: 1000, surfaces: () => [basin], devices: () => [], roomAt: () => null, floorAt: () => 0 });
  let now = 0;
  const input = new WorldInputs(world, () => now);
  const photo = (i: number, household: Partial<NonNullable<SceneObservation["household"]>>, objects: typeof cup[], observations: SceneObservation["observations"]) => {
    now = 1000 * i;
    const frame = { id: "f" + i, capturedAtMs: now, latestAtMs: now, eye: null, view: null, width: 480, height: 360, verified_source_image: "original" };
    input.frame(frame, i >= 7 ? [det("sink", .98, [100, 120, 250, 180])] : []);
    input.scene({ kind: "scene", frame_id: frame.id, observed_ms: now, scene: { objects, observations,
      household: { people: [], seats: "unknown", dining_food: "unknown", cup_handling: null, held_cup_over_basin: null, ...household } } });
  };
  for (let i = 1; i <= 7; i++) {
    photo(i, { cup_handling: i === 5 && !after.unlabelledCarry ? { by: "camera_holder", cup: cup.id, action: "carry" } : null,
      held_cup_over_basin: i === 7 ? { cup: cup.id, sink: "d1", carry_ms: after.citedMs ?? 5000, identity: "same_camera_holder_and_cup", contact: "gripped_at_open_kitchen_basin_rim" } : null },
      [cup], [{ object_id: cup.id, state: "in_hand" }]);
  }
  expect(world.view(now).household_photo?.held_cup_over_basin).toEqual(after.unlabelledCarry ? undefined
    : { cup: "cup_1", surface: basin.id, carry_ms: after.citedMs ?? 5000 });
  if (after.gap) photo(8, {}, [], []);
  photo(after.gap ? 9 : 8, { cup_handling: { by: after.by, cup: "v1", action: "place_in_sink" } }, after.cups ?? [], []);
  return world.view(now).objects.find(o => o.id === "cup_1")!;
}

it("싱크대 위에서 쥐던 컵을 바로 다음 사진에서 시연자가 놓았다고 답하면 그 컵을 싱크대 안으로 본다", () => {
  const placed = release({ by: "camera_holder" });
  expect(placed.facts.place).toMatchObject({ value: "in_sink", certainty: "confirmed", at_ms: 8000 });
  expect(placed.handling).toEqual({ actor: "performer", action: "place_in_sink", at_ms: 8000 });
  expect(placed.surface).toBe(basin.id);
});

it("다음 사진이 아니거나, 시연자가 아니거나, 다른 컵이 보이면 싱크대 안으로 보지 않는다", () => {
  for (const after of [{ by: "camera_holder", gap: true }, { by: "d1" }, { by: "camera_holder", cups: [{ ...cup, id: "v2", box: { ...cup.box, x: .7 } }] }]) {
    expect(release(after).facts.place?.value, JSON.stringify(after)).not.toBe("in_sink");
  }
});

it("쥠 답이 가리킨 앞 사진에 운반 표시가 없어도, 시연자가 싱크대 위에서 쥐던 컵을 다음 사진에서 놓았다는 답이면 싱크대 안으로 본다", () => {
  const placed = release({ by: "camera_holder", unlabelledCarry: true });
  expect(placed.facts.place).toMatchObject({ value: "in_sink", certainty: "confirmed", at_ms: 8000 });
  expect(placed.handling).toEqual({ actor: "performer", action: "place_in_sink", at_ms: 8000 });
});

it("쥠 답이 끊김 없는 시연자 운반 중 표시 없는 사진(6초)을 가리켜도 그 쥠을 내보인다", () => {
  const placed = release({ by: "camera_holder", citedMs: 6000 });
  expect(placed.facts.place?.value).toBe("in_sink");
});
