import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { EyeEvent } from "../../../src/contract/events.ts";
import type { PlanView, XZ } from "../../../src/contract/plan.ts";
import { resolveHome } from "../../../src/layout/homes.ts";
import { loadScene } from "../../../src/layout/scene.ts";
import { floorPlanFrom } from "../../../src/layout/floor.ts";
import { STEP_LABEL } from "../../../src/act/labels.ts";
import { assemblePlan } from "../../../src/agent/planShape.ts";
import { loadCatalog } from "../../../src/layout/catalog.ts";
import { walkWay } from "../../../src/layout/walk-grid.ts";
import type { Check } from "../../src/dashboard/checks/checks";
import { matchedEye } from "./fixtures";
import { homeIndexOf } from "../../src/dashboard/home";
import { MOKRYEON_MAP_CAMERA } from "../../src/twin/3d/projection";

export const CAM = MOKRYEON_MAP_CAMERA;
export const IMAGE = { width: CAM.width, height: CAM.height };
export const START: XZ = [10.6, 8.6];

// jsdom 시험에서는 URL이 jsdom 것이라 글로 받은 파일 주소에서 경로를 잇는다
const twin = resolve(dirname(fileURLToPath(import.meta.url)), "../../../twin");
export const SCENE = loadScene(resolveHome(twin, "mokryeon_180b"))!;
const catalog = loadCatalog(resolveHome(twin, "mokryeon_180b").catalogDir);
export const HOME = homeIndexOf(SCENE, CAM);

const fp = floorPlanFrom(SCENE);
fp.robot = { ...fp.robot, position: START, room: "living" };
const byType = (type: string) => [...fp.objects.values()].find((o) => o.type === type)!;
const [table, sink] = [byType("dining_table"), byType("sink_counter")];
const ROUTE_PLAN: PlanView = assemblePlan({ ...fp, robot: { ...fp.robot, reachable: fp.rooms.map((r) => r.id) } },
  { id: "cup", goal: "컵 치우기", judgment: "", source: "brain", dryRun: true, nowIso: "2026-11-09T00:00:00.000Z" }, [
    { kind: "move", label: STEP_LABEL.goTable, target: { objectId: table.id, ...(table.room ? { room: table.room } : {}) }, to: table.position },
    { kind: "act", label: STEP_LABEL.pickCup, target: { objectId: table.id } },
    { kind: "move", label: STEP_LABEL.goSink, target: { objectId: sink.id, ...(sink.room ? { room: sink.room } : {}) }, to: sink.position },
    { kind: "act", label: STEP_LABEL.placeCup, target: { objectId: sink.id } },
  ], walkWay(SCENE, (type) => catalog.get(type)?.footprint));

const objects = SCENE.objects as { id: string; type: string }[];
export const TABLE = objects.find((o) => o.type === "dining_table")!.id;
export const SINK = objects.find((o) => o.type === "sink_counter")!.id;

export function moment(index: number): { plan: PlanView | null; eye: EyeEvent } {
  const [toTable, toSink] = ROUTE_PLAN.legs;
  const positions = [
    START, START, ROUTE_PLAN.path[toTable!.end]!,
    ROUTE_PLAN.path[Math.floor((toTable!.end + toSink!.end) / 2)]!,
    ROUTE_PLAN.path[toSink!.end]!,
  ];
  const eye = matchedEye(positions[index]);
  const plan: PlanView | null = index === 0 ? null : {
    ...ROUTE_PLAN,
    revision: index,
    status: "running",
    steps: ROUTE_PLAN.steps.map((step, i) => ({
      ...step, status: i + 1 < index ? "done" : i + 1 === index ? "active" : "pending",
    })),
  };
  return { plan, eye };
}

export const PLAN = moment(1).plan!;

/** 계획 대상 확인 줄(대시보드 확인 목록이 계획에서 만드는 것과 같음): 식탁, 싱크대. */
export const PLAN_CHECKS: Check[] = [
  { key: `plan:${TABLE}`, order: 1, source: "brain", objectId: TABLE, verb: "확인", at: 0 },
  { key: `plan:${SINK}`, order: 2, source: "brain", objectId: SINK, verb: "확인", at: 0 },
];

/** 물건 자리(three 좌표 [x, 높이, z]): 장면 평면 자리와 윗면 높이 대신 0.8 m. */
export const anchorOf = (id: string): [number, number, number] | null => {
  const o = HOME.objects.get(id);
  return o ? [o.position[0], 0.8, o.position[1]] : null;
};
