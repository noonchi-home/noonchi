// 시연 세션(수동 학습 세션)에서는 사용자 FSM 행동으로만 계획이 나간다(plans/2026-12-03-switch-to-userfsm.md W2-2):
// 사진만 흘러서는 판단 기록·계획 요청·폰 명령이 없고, 사용자 FSM 판단(/userfsm/happened)의 「clear cup」이 오면 그 컵의 컵 치우기 계획이 나간다.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import type { SceneObservation } from "../src/contract/observe.js";
import { residentStudio } from "./fixtures/assistance/resident.js";
import { assistanceReplay } from "./helpers/assistance-replay.js";
import { cylinderBox, LOOK_SIZE, viewLooking } from "./helpers/camera.js";
import { det } from "./helpers/detectors.js";
import { cupSteps, planCalls, plannerRespond } from "./helpers/planner.js";

const HOME = "apartment";
const CUP = "cup_1";
const TABLE = "table_1";
const CLEAR = "컵 치우기";
const WIDE = viewLooking([8.04, 1.85, 3.55], [8.04, .8, 2.7]);
type Replay = Awaited<ReturnType<typeof assistanceReplay>>;

/** 식탁 위 컵 하나와 그 옆 사람을 본 사진 한 장(present: 사람이 보임). */
async function photo(replay: Replay, id: string, present: boolean) {
  const captured = replay.clock.now() + 2000;
  const person = det("person", .99, cylinderBox(WIDE, [7.68, 0, 2.42], .14, 1.65));
  const [x, y, w, h] = cylinderBox(WIDE, [7.65, .75, 2.7], .05, .13);
  const scene: SceneObservation = {
    household: { seats: "clear", dining_food: "unknown", people: present ? [{ id: "d1", attention: "elsewhere" }] : [] },
    objects: [{ id: "v1", cls: "cup", det: null, box: { x: x / LOOK_SIZE.width, y: y / LOOK_SIZE.height, w: w / LOOK_SIZE.width, h: h / LOOK_SIZE.height } }],
    observations: [{ object_id: "v1", state: "on_table" }, { object_id: "v1", state: "interior_visible" }, { object_id: "v1", state: "has_contents" }],
  };
  await replay.advance(captured + 400);
  await replay.publish("perception", "/perception/scene", { kind: "frame", frame: { id, capturedAtMs: captured, latestAtMs: captured, ...LOOK_SIZE, eye: null, view: WIDE },
    dets: present ? [person] : [] });
  await replay.publish("perception", "/perception/scene", { kind: "scene", frame_id: id, observed_ms: captured, scene,
    look: { view: WIDE, ...LOOK_SIZE, fresh: true, eye: [WIDE.origin[0], WIDE.origin[2]], person_ids: present ? ["d1"] : [], dets: present ? [{ id: "d1", box: person.box }] : [] } });
}

async function start() {
  const studio = residentStudio();
  mkdirSync(join(studio.studioDir, HOME));
  cpSync(resolve("twin/apartment/scene.json"), join(studio.studioDir, HOME, "scene.json"));
  writeFileSync(join(studio.studioDir, "homes.json"), JSON.stringify({
    default: HOME, homes: [{ id: HOME, name: "Replay apartment", data: "data/apartment", out: HOME, single_resident: "resident" }],
  }));
  const planner = plannerRespond({ [CLEAR]: () => [planCalls(cupSteps({ cup: CUP, table: TABLE, sink: "sink_1", basin: false }))] });
  return assistanceReplay({ ...studio, home: HOME, askFirst: false, manualSession: "demo", model: {
    respond: body => body.tools?.some((tool: { name: string }) => tool.name === "wait_for_new_photo") ? { calls: [{ name: "wait_for_new_photo", args: {} }] } : planner(body),
    // 옛 FSM 판단이 불리면 컵 치우기를 고르는 답(시연 세션에서는 불리지 않아야 한다)
    reply: () => JSON.stringify({ observation: "사람이 컵을 두고 떠남", reasoning: "치운다", task_index: 0 }),
  } });
}

it("시연 세션에서는 사진만으로 판단 기록·계획·폰 명령이 나가지 않고, 사용자 FSM의 clear cup이 오면 그 컵의 컵 치우기 계획이 첫 명령까지 나간다", async () => {
  const replay = await start();
  try {
    await replay.publish("phone", "/phone/link", { ready: true });
    await photo(replay, "p1", true);
    await photo(replay, "p2", true);
    for (let i = 3; i <= 8; i++) await photo(replay, "p" + i, false);
    const world = replay.output("/world/state").at(-1)!.body.view;
    expect(world.objects.filter(o => o.status === "present").map(o => [o.id, o.surface, o.facts.place?.value])).toEqual([[CUP, TABLE, "on_table"]]);
    expect(replay.output("/brain/decision")).toEqual([]);
    expect(replay.phoneCommands()).toEqual([]);
    const observed = replay.clock.now();
    await replay.publish("userfsm", "/userfsm/happened", { observed_ms: observed, trigger: "none", rejected: [], state: "drinking done", happened: [
      { t: observed - 500, kind: "action", trigger: "Timeout", action: "clear cup" },
      { t: observed - 500, kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" },
    ] });
    await photo(replay, "after-judgment", false);
    await replay.advance(replay.clock.now() + 250);
    const decisions = replay.output("/brain/decision").map(e => e.body.decision);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ action: CLEAR, manualCup: { target: CUP, userFsm: true } });
    expect(replay.phoneCommands().at(-1)).toMatchObject({ type: "command", id: "plan:" + decisions[0]!.id, target: { id: TABLE } });
  } finally { await replay.close(); }
}, 60_000);
