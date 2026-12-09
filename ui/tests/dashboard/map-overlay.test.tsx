// 3D 트윈 위 표시 판(MapOverlay): 어둡게 한 방 층은 계획이 오면 묶음마다 미리 만들고 지금 묶음만 보인다. 판 transform은 엔진 카메라가 그림마다 바꾼다.
// 선·점은 마우스를 받지 않고 점선이 없다. 확인한 기기·물건에만 말풍선이 있다. 클로이드는 SVG가 아니라 엔진의 3D 원뿔(setEye)이 맞춘 눈을 따른다.
// 계획 길(지나온 길·지금 구간·남은 길)과 단계 번호(①②③④, 지금 단계 brand·끝난 단계 흐림)·지금 단계 이름표·사람 이름표를 그린다.
// 목적지 고리는 그리지 않는다(지금 단계 번호가 그 자리다). 확인한 것 점은 그린다. 목표 글은 트윈에 없다.
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Group, OrthographicCamera, Scene } from "three";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type MockInstance } from "vitest";
import type { DeviceView, EyeEvent, HealthView, ServerMessage } from "../../../src/contract/events.ts";
import type { TraceEvent, TraceRefs, TraceRow } from "../../../src/contract/trace.ts";
import type { WorldView } from "../../../src/contract/world.ts";
import { TraceJournal } from "../../../src/record/trace.ts";
import { observedWorld } from "./fixtures";
import { visionPanelSize } from "../../src/dashboard/vision-panel";
import type { Check } from "../../src/dashboard/checks/checks";
import { atLeast, boundsOf, coverScale, focusOf, MIN_WATCH, REFLECT_ZOOM, toScreen, wholeOf, wideCamera } from "../../src/dashboard/camera";
import { REFLECT_CAMERA_MS } from "../../src/dashboard/motion";
import { Dashboard } from "../../src/dashboard/Dashboard";
import { roomSetsOf, twinFrame } from "../../src/dashboard/frame";
import { MapOverlay, PRE_FADE } from "../../src/dashboard/MapOverlay";
import { tagSize } from "../../src/dashboard/labels";
import type { GoalMarkInput } from "../../src/dashboard/plan-marks";
import { PreDrawing } from "../../src/dashboard/motion";
import { TwinEngine } from "../../src/twin/3d/engine";
import { GroundRoutes } from "../../src/twin/3d/ground-route";
import { TwinRoute } from "../../src/dashboard/TwinRoute";
import type { XZ } from "../../../src/contract/plan";
import type { ResidentPlacement } from "../../src/twin/3d/resident";
import { placeCamera, plateTransform, projectThree, scaleMapCamera, type MapCamera } from "../../src/twin/3d/view";
import { anchorOf, CAM, HOME, IMAGE, moment, PLAN, PLAN_CHECKS, SCENE, SINK, TABLE } from "./cup-run";
import { planToPixel } from "../../src/twin";
import { MIN_FOCUS } from "../../src/dashboard/camera";
import { reflectionMoments } from "../../src/dashboard/reflection";
import type { ReflectionDetail } from "../../../src/contract/reflection.ts";

const SIZE = { width: 1320, height: 1020 };

function projectFromCamera(view: MapCamera, point: [number,number,number]) {
  const camera = new OrthographicCamera();
  placeCamera(camera,CAM,view,SIZE);
  return projectThree(camera,SIZE,point);
}
// 반성 확대 상한: 지금 값(1.3)은 라이브 상한과 같아 이 집에서는 차이가 보이지 않는다. 이 파일만 더 당기는 값으로 바꿔 대시보드가 그 값을 쓰는지 본다
vi.mock("../../src/dashboard/camera", async (orig) => ({ ...(await orig<typeof import("../../src/dashboard/camera")>()), REFLECT_ZOOM: { maxZoom: 6, maxScale: 2.3 } }));
const PAD = { top: 80, right: 40, bottom: 140, left: 40 };
const FRIDGE = "fridge_bbc363a3";
const fridge: DeviceView = {
  id: FRIDGE, label: "냉장고", room: "kitchen", roomLabel: "주방·식당", twinType: "fridge", kind: "fridge", matterDeviceType: "x", capabilities: [], sensors: [], twinAttrs: {},
  state: { id: FRIDGE, online: true, twin: { door: "closed" }, matter: {}, updatedAt: "t" },
};
const devices = new Map([[FRIDGE, fridge]]);
const objects = new Map([...HOME.objects].map(([id, o]) => [id, o.name]));
const key = (rooms: string[]) => [...rooms].sort().join("+");
/** 그 카메라(지켜보기 기본 보기)로 사람이 있는 방(거실·주방·식당)이 트윈 칸 안에 다 보이는가. */
/** 순간 n의 클로이드 원뿔(그림 픽셀 상자)이 상자 안에 다 보이는가. */
function showsRobot(c: MapCamera, n: number) {
  const b = twinFrame({ ...moment(n), checks: [], anchor: anchorOf, home: HOME, cam: CAM }).robot!.body;
  return ([[b.x0, b.y0], [b.x1, b.y1]] as [number, number][]).every((q) => {
    const p = toScreen(c, SIZE, q);
    return p.x >= -1e-6 && p.x <= SIZE.width + 1e-6 && p.y >= -1e-6 && p.y <= SIZE.height + 1e-6;
  });
}
function showsLivedRoomCenters(c: MapCamera) {
  return HOME.shapes.filter(room => /^(living|kitchen|dining)/.test(room.id)).every(room => {
    const b = boundsOf(room.floor)!;
    const center = toScreen(c, SIZE, [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]);
    return center.x >= 0 && center.x <= SIZE.width && center.y >= 0 && center.y <= SIZE.height;
  });
}

/** 엔진 대신: 그릴 때마다 카메라를 알린다. */
function fakeEngine(start: MapCamera) {
  const views = new Set<(c: MapCamera) => void>();
  return {
    current: () => ({ ...start }),
    onView: (cb: (c: MapCamera) => void) => { views.add(cb); return () => { views.delete(cb); }; },
    draw(c: MapCamera) { for (const cb of [...views]) cb(c); },
    listeners: () => views.size,
  };
}

function propsAt(n: number, checks: Check[] = n > 0 ? PLAN_CHECKS : [], world: WorldView | null = null, goal: GoalMarkInput | null = null) {
  const frame = twinFrame({ ...moment(n), checks, anchor: anchorOf, home: HOME, cam: CAM, world, goal });
  const cam = wideCamera(IMAGE, SIZE, focusOf(frame, HOME.shapes), PAD);
  return { frame, checks, cam };
}

function overlay(n: number, engine: ReturnType<typeof fakeEngine> | null, roomSets = roomSetsOf(PLAN, HOME), checks?: Check[], world: WorldView | null = null, goal: GoalMarkInput | null = null) {
  const p = propsAt(n, checks, world, goal);
  return <MapOverlay {...p} shapes={HOME.shapes} roomSets={roomSets} image={IMAGE} size={SIZE} engine={engine} devices={devices} objects={objects} moveMs={0} blocked={[]} />;
}

describe("트윈 위 표시 판", () => {
  it("계획이 오면 밝힐 방 묶음마다 어둡게 한 층을 미리 만들고, 단계가 바뀌어도 새로 만들지 않으며 지금 묶음만 보인다", () => {
    const { container, rerender } = render(overlay(1, null));
    const sets = new Set(roomSetsOf(PLAN, HOME).filter((r) => r.length).map(key));
    const layers = () => [...container.querySelectorAll<HTMLElement>("[data-map-dim]")];
    const first = layers();
    expect(first).toHaveLength(sets.size);
    const plate = container.querySelector("[data-map-plate]");
    expect(plate).not.toBeNull();
    for (const n of [1, 2, 3, 4]) {
      rerender(overlay(n, null));
      const now = layers();
      expect(now).toHaveLength(sets.size);
      now.forEach((el, i) => expect(el).toBe(first[i]));
      const lit = key(propsAt(n).frame.rooms);
      for (const el of now) expect(el.style.opacity).toBe(el.dataset.mapDim === lit ? "1" : "0");
      expect(container.querySelector("[data-map-plate]")).toBe(plate);
    }
  });

  it("밝힐 방이 없으면(지켜보기) 어둡게 한 층이 모두 opacity 0이다", () => {
    const { container } = render(overlay(0, null));
    const layers = [...container.querySelectorAll<HTMLElement>("[data-map-dim]")];
    expect(layers.length).toBeGreaterThan(0);
    for (const el of layers) expect(el.style.opacity).toBe("0");
  });

  it("판 transform은 엔진이 그릴 때마다 그 카메라로 바뀌고, 다시 그려도(React) 되돌리지 않는다", () => {
    const { cam,frame } = propsAt(1);
    const engine = fakeEngine(cam);
    const { container, rerender, unmount } = render(overlay(1, engine));
    const plate = container.querySelector<HTMLElement>("[data-map-plate]")!;
    expect(plate.style.transform).toBe(plateTransform(cam, SIZE));
    expect(plate).toHaveClass("origin-top-left", "will-change-transform");
    const mid = { cx: cam.cx + 40, cy: cam.cy - 30, scale: cam.scale * 1.1 };
    act(() => engine.draw(mid));
    expect(plate.style.transform).toBe(plateTransform(mid, SIZE));
    const bubble = container.querySelector<HTMLElement>("[data-twin-anchor]")!;
    const mark = frame.marks.find(m=>m.id === bubble.dataset.check)!;
    const projected = toScreen(mid,SIZE,mark.px);
    expect(parseFloat(bubble.style.left)).toBeCloseTo(projected.x);
    expect(parseFloat(bubble.style.top)).toBeCloseTo(projected.y);
    rerender(overlay(2, engine));
    expect(plate.style.transform).toBe(plateTransform(mid, SIZE));
    unmount();
    expect(engine.listeners()).toBe(0);
  });

  it("선·점·이름표는 마우스를 받지 않는 층 안에 있고 점선이 없다", () => {
    const { container } = render(traced(3, moveRows(), { checks: PLAN_CHECKS }));
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveClass("pointer-events-none");
    for (const sel of ['[data-line="now"]', "[data-trace-mark]", `[data-mark="${SINK}"]`]) {
      const el = container.querySelector(sel);
      expect(el, sel).not.toBeNull();
      expect(el!.closest(".pointer-events-none")).not.toBeNull();
    }
    expect(container.querySelector('[class*="dashed"]')).toBeNull();
    expect(container.querySelector("[stroke-dasharray]")).toBeNull();
    expect(container.innerHTML).not.toMatch(/dasharray/);
  });

  it("클로이드는 SVG 판에 그리지 않는다(3D 원뿔이 맞춘 눈을 따른다). 카메라 맞춤용 frame.robot은 그대로다", () => {
    expect(propsAt(3).frame.robot).not.toBeNull();
    const { container } = render(overlay(3, null));
    expect(container.querySelector("[data-robot]")).toBeNull();
    expect(container.querySelector("linearGradient, radialGradient")).toBeNull();
    expect(container.querySelector('[fill^="url("]')).toBeNull();
  });

  // 트윈에는 집·클로이드 원뿔·밝힌 방·가전 상태·트레이스 표시만. 길·고리도 트레이스 줄에서만 나온다
  it.each([0, 1, 2, 3, 4])("순간 %i: 트레이스 줄이 없으면 계획이 있어도 판에는 어둡게 한 방·밝힌 방 테두리·확인한 것 점만 있고 길·번호·고리가 없다", (n) => {
    const { frame } = propsAt(n);
    expect(frame.route.points.length > 0).toBe(n > 0);
    const { container } = render(overlay(n, null));
    const plate = container.querySelector("[data-map-plate]")!;
    const kinds = [...plate.children].map((el) => (el as HTMLElement).dataset);
    for (const d of kinds) expect(d.mapDim !== undefined || d.roomEdge !== undefined || d.mark !== undefined, JSON.stringify(d)).toBe(true);
    expect(container.querySelector("[data-line], [data-stop], [data-goal-ring], [data-target]")).toBeNull();
  });

  it("이동 안내 줄: 끝난 구간은 지나온 길, 진행 중 구간은 진한 지금 구간이고 그 끝에 「이동 안내 · 시연자 수행 대기」 이름표다. 단계 번호·남은 길·지금 단계 이름표는 없다", () => {
    const { container } = render(traced(3, moveRows()));
    const lines = [...container.querySelectorAll<HTMLElement>("[data-map-plate] [data-line]")];
    expect(lines.map((l) => l.dataset.line)).toEqual(["done", "now"]);
    expect(container.querySelector("[data-stop], [data-step-tag]")).toBeNull();
    const tags = [...container.querySelectorAll<HTMLElement>("[data-trace-mark]")];
    // 같은 활동의 끝난 집기 안내는 그 단계 대상(식탁) 자리에 남는다. 끝난 이동 구간은 길만 있고 이름표는 없다
    expect(tags.map((t) => [t.dataset.kind, t.textContent])).toEqual([["spot", "집기 안내 · 수행 확인"], ["leg", "이동 안내 · 시연자 수행 대기"]]);
    expect(container).not.toHaveTextContent("목표");
  });

  it("World State 사람 자리가 있어도 사람 이름표와 관계 이름표가 없다", () => {
    const world = worldWithCup();
    expect(world.person.position).not.toBeNull();
    const { container } = render(overlay(0, null, undefined, undefined, world));
    expect(container.querySelector("[data-person-tag], [data-relation-label]")).toBeNull();
    expect(container).not.toHaveTextContent("마시는 중");
  });

  it("목표 고리는 목표 준비 줄이 있을 때만: 대상 컵 위 작은 빨간 고리(Line Draw SVG 세 겹, 글 없음)와 「목표 준비 · …」 이름표다. 목표가 서 있어도 그 줄이 없으면 없다", () => {
    const world = worldWithCup();
    const standing: GoalMarkInput = { object: "cup_1", standing: true };
    const { container, unmount } = render(traced(0, goalRows("goal_ready"), { world, goal: standing }));
    const ring = container.querySelector<HTMLElement>("[data-map-plate] [data-goal-ring]")!;
    expect(ring).not.toBeNull();
    expect(ring.querySelectorAll("svg")).toHaveLength(3);
    for (const svg of ring.querySelectorAll("svg")) expect([...svg.children].map((c) => c.tagName.toLowerCase())).toEqual(["path"]);
    expect(ring.textContent).toBe("");
    expect(container.querySelector("[data-trace-mark]")!.textContent).toBe("목표 준비 · 미리 만든 계획 준비됨");
    unmount();
    expect(render(overlay(0, null, undefined, undefined, world, standing)).container.querySelector("[data-goal-ring]")).toBeNull();
  });

  // 미리 그린 길은 목표 준비 줄의 표시로만 남는다(번호 없음)
  it("미리 그린 길: 목표 준비 줄이 있고 목표가 준비되면 미리 만든 계획의 길(흐림)이고 시작이면 진하다. 번호는 없고, 줄이 없거나 버리면 없다", () => {
    const world = worldWithCup();
    const pre = { ...PLAN, status: "planned" as const, steps: PLAN.steps.map((s) => ({ ...s, status: "pending" as const })) };
    const goal = (stage: GoalMarkInput["stage"]): GoalMarkInput => ({ object: "cup_1", standing: stage !== "dropped", stage, plan: pre });
    const rows = goalRows("goal_ready");
    const { container, rerender } = render(traced(0, rows, { world, goal: goal("ready") }));
    const line = container.querySelector<HTMLElement>('[data-map-plate] [data-line="pre"]')!;
    expect(line).not.toBeNull();
    expect(Number(line.style.opacity)).toBe(PRE_FADE);
    expect(line.querySelectorAll("svg").length).toBeGreaterThan(0);
    expect(container.querySelector("[data-stop], [data-step-tag]")).toBeNull();
    rerender(traced(0, rows, { world, goal: goal("started") }));
    expect(Number(container.querySelector<HTMLElement>('[data-line="pre"]')!.style.opacity)).toBe(1);
    rerender(traced(0, [], { world, goal: goal("ready") }));
    expect(container.querySelector('[data-line="pre"]')).toBeNull();
    rerender(traced(0, rows, { world, goal: goal("dropped") }));
    expect(container.querySelector('[data-line="pre"]')).toBeNull();
  });

  it("keeps a plan-only preview on the floor in the 3D view", () => {
    const frame = twinFrame({ ...moment(0), checks:[], home:HOME, cam:CAM, anchor:anchorOf,
      world:worldWithCup(), goal:{object:"cup_1",standing:true,stage:"ready",plan:PLAN}, trace:goalRows("goal_ready") });
    const cam = wideCamera(IMAGE,SIZE,null,PAD);
    const scene = new Scene();
    const routes = new GroundRoutes(scene);
    const engine = {...fakeEngine(cam),setRouteGuides:routes.set.bind(routes)};
    const {container,unmount} = render(<MapOverlay frame={frame} checks={[]} shapes={HOME.shapes} roomSets={[]}
      image={IMAGE} size={SIZE} cam={cam} engine={engine} devices={devices} objects={objects} moveMs={0} blocked={[]} />);
    expect(container.querySelector('[data-line="pre"]')).toBeNull();
    expect(scene.getObjectByName("route-guide:preview")?.userData.points).toEqual(PLAN.path);
    unmount();
    expect(scene.getObjectByName("route-guide:preview")).toBeUndefined();
  });

  it("표시는 21st.dev Line Draw SVG를 겹친 것이고, 한 장은 받은 코드처럼 path 하나만 그린다", () => {
    const { container } = render(traced(3, moveRows(), { checks: PLAN_CHECKS }));
    const plate = container.querySelector("[data-map-plate]")!;
    const svgs = [...plate.querySelectorAll("svg")];
    expect(svgs.length).toBeGreaterThan(0);
    for (const svg of svgs) expect([...svg.children].map((c) => c.tagName.toLowerCase())).toEqual(["path"]);
    expect(container.querySelector('[data-line="now"]')!.querySelectorAll("svg")).toHaveLength(3);
    expect(container.querySelector(`[data-mark="${SINK}"]`)!.querySelectorAll("svg")).toHaveLength(3);
  });

  it("확인한 물건에만 말풍선이 있고 확인하지 않은 기기는 없다", () => {
    const { container } = render(overlay(3, null));
    expect(container.querySelector(`[data-check="${SINK}"]`)).not.toBeNull();
    expect(container.querySelector(`[data-check="${FRIDGE}"]`)).toBeNull();
    for (const el of container.querySelectorAll("[data-check]")) expect(el.closest(".pointer-events-none")).not.toBeNull();
  });

  it("화면이 뜰 때 미리 그려 보는 동안만 이름표·말풍선 층을 opacity 1 그대로 따로 합성해 그려 보고, 단계가 바뀔 때는 하지 않는다", () => {
    const anims: { el: Element; opacity: unknown[]; cancel: ReturnType<typeof vi.fn> }[] = [];
    const proto = Element.prototype as unknown as { animate?: unknown };
    const had = proto.animate;
    proto.animate = function (this: Element, kf: Keyframe[]) {
      const cancel = vi.fn();
      anims.push({ el: this, opacity: kf.map((k) => k.opacity), cancel });
      return { cancel } as unknown as Animation;
    };
    try {
      const at = (n: number, predraw: boolean) => <PreDrawing.Provider value={predraw}>{overlay(n, null)}</PreDrawing.Provider>;
      const view = render(at(3, true));
      const layer = view.container.querySelector("[data-map-marks]")!;
      expect(layer.querySelector(`[data-check="${SINK}"]`)).not.toBeNull();
      const on = anims.filter((a) => a.el === layer);
      expect(on).toHaveLength(1);
      expect(on[0]!.opacity).toEqual([1, 1]);
      view.rerender(at(3, false));
      expect(on[0]!.cancel).toHaveBeenCalled();
      for (const n of [4, 0, 1, 2, 3]) view.rerender(at(n, false));
      expect(anims.filter((a) => a.el === layer)).toHaveLength(1);
    } finally {
      proto.animate = had;
    }
  });

  it("확인한 기기는 말풍선이 있다", () => {
    const checked: Check = { key: `device:${FRIDGE}`, order: 3, source: "agent", deviceId: FRIDGE, verb: "확인", at: 0 };
    const { container } = render(overlay(4, null, roomSetsOf(PLAN, HOME), [checked]));
    expect(container.querySelector(`[data-check="${FRIDGE}"]`)).not.toBeNull();
  });
});

/** 서버 기록기(TraceJournal)가 만든 트레이스 줄. */
function traceRows(epoch: string, add: (t: { start: (e: TraceEvent, r?: TraceRefs) => string; finish: TraceJournal["finish"] }) => void): TraceRow[] {
  const rows = new Map<string, TraceRow>();
  const j = new TraceJournal(epoch, () => 1000, (m) => { for (const r of m.rows) rows.set(r.id, r); });
  add({ start: (e, r = {}) => j.start(e, r), finish: j.finish.bind(j) });
  return [...rows.values()];
}

/** 트레이스 줄을 실은 순간 n의 표시 판. */
function traced(n: number, rows: TraceRow[], o: { size?: { width: number; height: number }; checks?: Check[]; world?: WorldView | null; goal?: GoalMarkInput | null } = {}) {
  const size = o.size ?? SIZE;
  const checks = o.checks ?? [];
  const frame = twinFrame({ ...moment(n), checks, anchor: anchorOf, home: HOME, cam: CAM, trace: rows, world: o.world ?? null, goal: o.goal ?? null });
  const cam = wideCamera(IMAGE, size, focusOf(frame, HOME.shapes), PAD);
  return <MapOverlay frame={frame} checks={checks} cam={cam} shapes={HOME.shapes} roomSets={roomSetsOf(PLAN, HOME)} image={IMAGE} size={size} engine={null} devices={devices} objects={objects} moveMs={0} blocked={[]} />;
}

let rowsSeq = 0;
/** 순간 3(싱크대로 가기)의 실행 줄: 식탁 구간 이동 끝, 컵 집기 끝, 싱크대 구간 이동 중. */
function moveRows(): TraceRow[] {
  const plan = moment(3).plan!;
  const [toTable, toSink] = plan.legs.map((l) => l.stepId);
  const pick = plan.steps.find((s) => s.kind === "act")!.id;
  return traceRows(`m${++rowsSeq}`, (t) => {
    t.finish(t.start("move", { plan_id: plan.id, step_id: toTable }), "done", "move_done");
    t.finish(t.start("pick", { plan_id: plan.id, step_id: pick }), "done", "step_done");
    t.start("move", { plan_id: plan.id, step_id: toSink });
  });
}

/** 목표 줄(cup_1). */
function goalRows(output: "goal_ready" | "goal_fired"): TraceRow[] {
  const rows = new Map<string, TraceRow>();
  const j = new TraceJournal(`g${++rowsSeq}`, () => 1000, (m) => { for (const r of m.rows) rows.set(r.id, r); });
  j.event("goal", { goal_id: "goal-1", object_id: "cup_1" }, output);
  return [...rows.values()];
}

function worldWithCup(): WorldView {
  const world = observedWorld();
  const [x, z] = HOME.objects.get(TABLE)!.position;
  world.objects.push({
    id: "cup_1", cls: "cup", position: [x, 0.8, z], surface: TABLE, surface_label: "식탁", room: "living",
    error_m: null, status: "present", first_seen_ms: 1000, last_seen_ms: 1000, last_in_view_ms: 1000,
    facts: {}, answered_ms: null, devices: [], closer_hold: false, followed_by: null,
  });
  return world;
}

// 트윈은 Agent Trace 줄을 집 안 자리에 그린다(가장 최근 활동 하나)
describe("트윈 위 트레이스 표시", () => {
  it("컵 습관 반성의 「사람이 한 일」 순간이면 식탁 · 싱크대 이름표 둘과 그 둘을 잇는 지나온 길 선 하나가 뜬다", () => {
    const spot = (id: string) => { const a = anchorOf(id)!; return { at: a, px: planToPixel(CAM, [a[0], a[2]], a[1]) }; };
    const detail = {
      ok: true, day: "2026-11-27", state: "done", rejected: false, at_ms: 1, before: { version: 1 }, after: { version: 2, applies_day: "2026-11-28" },
      graph: { states: ["drinking", "away"], edges: [] }, after_graph: null, chunks: [], did: [{ action: "컵 치우기", at: "10:00:40", via: "person" }],
      candidates: [{ state: "drinking", to: "*", action: "컵 치우기" }], dropped: [], learned: [], skipped_to: "2026-11-28",
      checks: [{ state: "drinking", to: "*", action: "컵 치우기", rule: "cup_leave_clear", today: true,
        moments: [{ day: "2026-11-27", at: "10:00:00", verdict: "followed", action_at: "10:00:40", via: "person", outcome: "put_away" }] }],
    } satisfies ReflectionDetail;
    const did = reflectionMoments(detail, { shapes: HOME.shapes, table: spot(TABLE), sink: spot(SINK), tv: null }).find((m) => m.step === 2)!;
    const frame = { ...twinFrame({ plan: null, eye: null, checks: [], anchor: anchorOf, home: HOME, cam: CAM, world: null, goal: null, trace: [], plans: [] }), rooms: did.rooms, trace: did.marks };
    const cam = wideCamera(IMAGE, SIZE, focusOf(frame, HOME.shapes), PAD);
    const { container } = render(<MapOverlay frame={frame} checks={[]} cam={cam} shapes={HOME.shapes} roomSets={[]} image={IMAGE} size={SIZE} engine={null} devices={devices} objects={objects} moveMs={0} blocked={[]} />);
    expect([...container.querySelectorAll("[data-trace-mark]")].map((t) => t.textContent)).toEqual(["식탁에서 컵을 사용함", "사용한 컵을 싱크대에 놓음"]);
    expect([...container.querySelectorAll("[data-trace-leg]")].map((l) => l.getAttribute("data-line"))).toEqual(["done"]);
  });

  it("TV 습관 반성의 「사람이 한 일」 순간이면 TV 자리에 「시청 종료」 · 「사용자가 리모컨으로 끔」 이름표가 둘 다 뜬다", () => {
    const tvAt = anchorOf(SINK)!;
    const tv = { at: tvAt, px: planToPixel(CAM, [tvAt[0], tvAt[2]], tvAt[1]) };
    const detail = {
      ok: true, day: "2026-11-27", state: "done", rejected: false, at_ms: 1, before: { version: 1 }, after: { version: 2, applies_day: "2026-11-28" },
      graph: { states: ["watching_tv", "away"], edges: [] }, after_graph: null, chunks: [], did: [{ action: "TV 끄기", at: "21:01:10", via: "person" }],
      candidates: [{ state: "watching_tv", to: "away", action: "TV 끄기" }], dropped: [], learned: [], skipped_to: "2026-11-28",
      checks: [{ state: "watching_tv", to: "away", action: "TV 끄기", rule: "tv_off_after_watch", today: true,
        moments: [{ day: "2026-11-27", at: "21:00:00", verdict: "followed", action_at: "21:01:10", via: "person" }] }],
    } satisfies ReflectionDetail;
    const did = reflectionMoments(detail, { shapes: HOME.shapes, table: null, sink: null, tv }).find((m) => m.step === 2)!;
    const frame = { ...twinFrame({ plan: null, eye: null, checks: [], anchor: anchorOf, home: HOME, cam: CAM, world: null, goal: null, trace: [], plans: [] }), rooms: did.rooms, trace: did.marks };
    const cam = wideCamera(IMAGE, SIZE, focusOf(frame, HOME.shapes), PAD);
    const { container } = render(<MapOverlay frame={frame} checks={[]} cam={cam} shapes={HOME.shapes} roomSets={[]} image={IMAGE} size={SIZE} engine={null} devices={devices} objects={objects} moveMs={0} blocked={[]} />);
    expect([...container.querySelectorAll("[data-trace-mark]")].map((t) => t.textContent).sort()).toEqual(["사용자가 리모컨으로 끔", "시청 종료"]);
  });

  it("근접 관찰 진행 중: 대상 자리에 점과 「근접 관찰 · 결과 대기 중」 이름표(글 전부, 자르지 않음), 클로이드 원뿔에서 대상까지 선", () => {
    const rows = traceRows("t1", (t) => { t.start("closer", { plan_id: PLAN.id, request_id: "r1", object_id: SINK }); });
    const { container } = render(traced(3, rows));
    const tag = container.querySelector<HTMLElement>("[data-trace-mark]")!;
    expect(tag).not.toBeNull();
    expect(tag.textContent).toBe("근접 관찰 · 결과 대기 중");
    expect(tag).toHaveAttribute("data-state", "pending");
    expect(container.querySelector('[data-map-marks] [class*="truncate"], [data-map-marks] [class*="max-w-"]')).toBeNull();
    expect(container.querySelector("[data-map-plate] [data-trace-line]")).not.toBeNull();
    expect(container.querySelector("[data-map-plate] [data-trace-dot]")).not.toBeNull();
    for (const el of container.querySelectorAll("[data-trace-mark], [data-trace-line]")) expect(el.closest(".pointer-events-none")).not.toBeNull();
  });

  it("근접 관찰이 끝나면 선 없이 대상 자리에 결과(「컵 안 확인 · 빈 컵 확인」)만 남는다", () => {
    const rows = traceRows("t2", (t) => { t.finish(t.start("top", { plan_id: PLAN.id, request_id: "r1", object_id: SINK }), "done", "cup_empty"); });
    const { container } = render(traced(3, rows));
    expect(container.querySelector("[data-trace-mark]")!.textContent).toBe("컵 안 확인 · 빈 컵 확인");
    expect(container.querySelector("[data-trace-line]")).toBeNull();
  });

  it("칸 가장자리에 걸린 자리의 이름표는 칸 안으로 옮겨 글이 끝까지 보인다", () => {
    const rows = traceRows("t3", (t) => { t.finish(t.start("top", { plan_id: PLAN.id, request_id: "r1", object_id: SINK }), "done", "cup_contents"); });
    const tiny = { width: 120, height: 90 };
    const { container } = render(traced(3, rows, { size: tiny }));
    const tag = container.querySelector<HTMLElement>("[data-trace-mark]")!;
    const [x, y] = [parseFloat(tag.style.left), parseFloat(tag.style.top)];
    const w = tagSize(tag.textContent!).w;
    expect(x - w / 2).toBeGreaterThanOrEqual(0);
    expect(y).toBeGreaterThanOrEqual(13);
    expect(y).toBeLessThanOrEqual(tiny.height - 13);
  });

  it("가전 도구 줄은 그 가전 말풍선의 칩 글(결과)이다", () => {
    const rows = traceRows("t4", (t) => { t.finish(t.start("device_tool", { object_id: FRIDGE }), "done", "device_ack"); });
    const { container } = render(traced(0, rows));
    const bubble = container.querySelector<HTMLElement>(`[data-check="${FRIDGE}"]`)!;
    expect(bubble).not.toBeNull();
    expect(bubble).toHaveAttribute("data-trace-mark");
    expect(bubble.getAttribute("aria-label") ?? bubble.textContent).toContain("가전 응답 확인");
  });

  it("행동 선택·VLM 장면 해석 줄만 있으면 트윈에 트레이스 표시가 없다", () => {
    const rows = traceRows("t5", (t) => { t.finish(t.start("vlm"), "done", "scene_objects"); t.start("action", { decision_id: "fsm-1" }); });
    const { container } = render(traced(3, rows));
    expect(container.querySelector("[data-trace-mark], [data-trace-line], [data-trace-dot]")).toBeNull();
  });
});

class FakeSocket {
  static last: FakeSocket | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) { FakeSocket.last = this; }
  push(m: ServerMessage) { this.onmessage?.({ data: JSON.stringify(m) }); }
  send() {}
  close() {}
}

const HEALTH: HealthView = {
  ok: true, devices: 0, hub: "memory", transport: null, provider: "openai", model: "m", twin: true, eye: false,
  home: { id: "mokryeon_180b", name: "한양목련 180B" }, phone_urls: [], brain: false, mode: "test",
  ready: { ok: false, inference_mode: "openai", vlm: { base_url: "", model: "", key: false, reachable: false }, llm: { base_url: "", model: "", key: false, reachable: false },
    agent: { provider: "openai", base_url: "", model: "", key: false, reachable: false }, db: false },
};

/** TwinEngine.load 대신 돌려줄 엔진: Twin3D·attachLive·표시 판이 쓰는 것만. */
function dashEngine() {
  let cur: MapCamera = { cx: 0, cy: 0, scale: 1 };
  const views = new Set<(c: MapCamera) => void>();
  const sofa = new Group();
  const scene = new Scene();
  const routes = new GroundRoutes(scene);
  return {
    scene,
    setCloidRoute: (points: readonly XZ[]) => routes.set([{id:"cloid-route",tone:"route",points,arrow:true}]),
    find: (id: string) => id === "sofa_a848b595" ? sofa : null,
    setFirstPersonPose: vi.fn(),
    states: { getState: vi.fn(() => ({})), getAttrs: vi.fn(() => null), setState: vi.fn(),
        setDisplayPower: vi.fn<TwinEngine["states"]["setDisplayPower"]>(() => false) },
    layout: { move: vi.fn(() => true), add: vi.fn(async () => true), remove: vi.fn(() => true), restore: vi.fn(() => false), isRemoved: () => false, dispose: vi.fn() },
    requestRender: vi.fn(), layoutChanged: vi.fn(), resize: vi.fn(), dispose: vi.fn(),
    setEye: vi.fn((_eye: EyeEvent | null) => {}),
    setActivitySeat: vi.fn(),
    setResident: vi.fn<(placement: ResidentPlacement | null, animate: boolean) => void>(),
    stand: vi.fn((p: [number, number]): [number, number] => [p[0], p[1]]),
    setView: vi.fn((c: MapCamera) => { cur = { ...c }; }),
    current: () => ({ ...cur }),
    anchor: vi.fn((id: string, surface?: string) => id === "sofa_a848b595" && surface === "seat" ? [7.5,.539,9.81] : anchorOf(id)),
    onView: vi.fn((cb: (c: MapCamera) => void) => { views.add(cb); return () => { views.delete(cb); }; }),
    draw() { for (const cb of [...views]) cb({ ...cur }); },
  };
}

describe("대시보드 구운 트윈 위 표시", () => {
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
  let engine: ReturnType<typeof dashEngine>;
  let load: MockInstance<typeof TwinEngine.load>;

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => SIZE.width });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => SIZE.height });
    FakeSocket.last = null;
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      if (path === "/api/health") return Response.json(HEALTH);
      if (path === "/twin/bake/manifest.json") return new Response(null, { status: 200 });
      if (path === "/api/scene") return Response.json({ scene: SCENE });
      return new Response("{}", { status: 404 });
    }));
    engine = dashEngine();
    load = vi.spyOn(TwinEngine, "load").mockImplementation(async () => engine as unknown as TwinEngine);
  });
  afterEach(() => {
    load.mockRestore();
    vi.unstubAllGlobals();
    history.replaceState(null, "", "/");
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", width);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", height);
  });

  it("anchors a live sitter on the sofa in third person and removes it on loss", async () => {
    const {container} = render(<Dashboard/>);
    await waitFor(() => expect(load).toHaveBeenCalled());
    const socket = FakeSocket.last!;
    expect(socket.url).toMatch(/\/events$/);
    act(() => socket.onopen?.());
    const t = Date.now();
    act(() => socket.push({type:"brain",event:{type:"observe",at_ms:t,captured_at_ms:t,frame_id:"f",vlm:"ok",yolo:null,
      scene:{observations:[],relations:[{subject:"person",relation:"sitting_on",object:"couch",place:"living_room"}]}}}));
    const seated = {kind:"seated",at:[7.5,.539,9.81],heading:0};
    await waitFor(() => expect(engine.setResident).toHaveBeenLastCalledWith(seated, expect.any(Boolean)));
    expect(container).not.toHaveTextContent("소파 · 앉음 · 위치 추정");
    const world = worldWithCup();
    const at = Date.now();
    act(() => socket.push({type:"world",world:{...world,at_ms:at,frame_ms:at,
      person:{...world.person,visible:true,count:1,position_ms:at,position:[8.1,9.6],room:"living"}}}));
    expect(engine.setResident).toHaveBeenLastCalledWith(seated, expect.any(Boolean));
    act(() => socket.push({type:"eye",eye:{position:[8,7],height_m:1.3,yaw_deg:20,pitch_deg:0,at:new Date().toISOString(),tracking:"ok"}}));
    fireEvent.keyDown(window, {key: "1", code: "Digit1", ctrlKey: true});
    expect(container.querySelector('button[title="로봇 1인칭 보기"]')).toBeNull();
    expect(engine.setFirstPersonPose).not.toHaveBeenCalled();
    expect(engine.setResident).toHaveBeenLastCalledWith(seated, expect.any(Boolean));
    act(() => socket.push({type:"world",world:{...world,frame_ms:Date.now(),person:{...world.person,visible:false,count:0}}}));
    await waitFor(() => expect(engine.setResident).toHaveBeenLastCalledWith(null, false));
  });

  it("draws a flat arrow along the actual live guide and clears it with the command", async () => {
    const {findByRole, queryByRole} = render(<Dashboard/>);
    await waitFor(() => expect(load).toHaveBeenCalled());
    const socket = FakeSocket.last!;
    const destination = {position:[8,0,7] as [number,number,number], label:"충전 자리"};
    act(() => {
      socket.onopen?.();
      socket.push({type:"robot_destination", destination});
    });
    const name = "로봇 이동 목적지 · 충전 자리";
    expect(queryByRole("img", {name})).toBeNull();
    act(() => socket.push({type:"robot_destination", destination:{...destination,route:[[7,7],[8,7]]}}));
    const path = await findByRole("img", {name});
    expect(path).toBeVisible();
    expect(path.querySelector("svg")).toBeNull();
    expect(engine.scene.getObjectByName("cloid-route")?.userData.points).toEqual([[7,7],[8,7]]);
    expect(engine.scene.getObjectByName("cloid-route-arrow")).toBeDefined();
    act(() => socket.push({type:"robot_destination", destination:null}));
    expect(queryByRole("img", {name})).toBeNull();
    expect(engine.scene.getObjectByName("cloid-route")).toBeUndefined();
  });

  it("draws an accessible SVG arrow in the 2D view", () => {
    const {cam} = propsAt(1);
    const {getByRole} = render(<TwinRoute route={[[7,7],[8,7]]} label="Dock" projection={CAM} cam={cam} box={SIZE} engine={null} />);
    const fallback = getByRole("img", {name:/Dock/});
    expect(fallback.querySelectorAll("svg")).toHaveLength(3);
    expect(fallback.querySelector("path")?.getAttribute("d")).toMatch(/^M.+L.+M.+L.+L/);
  });

  it("keeps the arrived table in view during a live handoff while the robot is still there", async () => {
    render(<Dashboard/>);
    const socket = FakeSocket.last!;
    act(() => {
      socket.onopen?.();
      socket.push({type:"hello",devices:0,provider:null,hub:"memory",home:"mokryeon_180b"});
    });
    await waitFor(() => expect(load).toHaveBeenCalled(), {timeout:4000});
    const {plan, eye} = moment(2);
    if (!plan) throw new Error("The handoff fixture needs a completed movement");
    const handoff = {...plan,dryRun:false,steps:plan.steps.map(step =>
      step.status === "active" ? {...step,label:"컵 내용 확인"} : step)};
    const table = HOME.objects.get(TABLE)!.position;
    const sofa = HOME.objects.get("sofa_a848b595")!.position;
    const screen = ([x,z]: [number,number]) => projectFromCamera(engine.current(),[x,.75,z]);
    // The camera frames the action in the part of the twin right of the Vision panel: the furniture arrived at sits around its middle.
    const middle = (visionPanelSize(SIZE).width + 28 + SIZE.width - 16) / 2;
    // The sofa is one end of the living shot (the TV is the other). From the south-west (-140°) it is the near left end, ~400 px left of the middle.
    const [left,right] = [middle - 430, middle + 215];
    const at = Date.now();
    act(() => {
      socket.push({type:"brain",event:{type:"observe",at_ms:at,captured_at_ms:at,frame_id:"f",vlm:"ok",yolo:null,
        scene:{observations:[],relations:[{subject:"person",relation:"sitting_on",object:"couch",place:"living_room"}]}}});
      socket.push({type:"plan",plan:handoff});
      socket.push({type:"eye",eye:{...eye,at:new Date(at).toISOString()}});
    });
    await waitFor(() => {
      const p = screen(table);
      expect(p.x).toBeGreaterThan(left);
      expect(p.x).toBeLessThan(right);
    });
    const tableBearing = engine.current().azimuth;
    act(() => socket.push({type:"eye",eye:{...eye,position:sofa,at:new Date(at+1500).toISOString()}}));
    await waitFor(() => {
      expect(engine.current().azimuth).not.toBe(tableBearing);
      const p = screen(sofa);
      expect(p.x).toBeGreaterThan(left);
      expect(p.x).toBeLessThan(right);
    });
    const p = screen(table);
    expect(p.x < left || p.x > right || p.y < 0 || p.y > SIZE.height).toBe(true);
  });

  it("exposes the joinery inspection renderer while still accepting live plan and eye events", async () => {
    history.replaceState(null, "", "/?debug=1");
    const { container, unmount } = render(<Dashboard />);
    try {
      await waitFor(() => expect(window.__twin3d?.engine).toBe(engine));
      act(() => engine.draw());
      expect(window.__twin3d?.ready).toBe(true);
      const { plan, eye } = moment(1);
      const socket = FakeSocket.last!;
      act(() => {
        socket.onopen?.();
        socket.push({ type: "plan", plan });
        socket.push({ type: "eye", eye });
      });
      await waitFor(() => expect(engine.setEye).toHaveBeenLastCalledWith(eye, null, true));
      expect(container.querySelector("main")).toHaveAttribute("data-step", "1");
    } finally {
      unmount();
      delete window.__twin3d;
    }
  });

  it("forwards the latest explicit television evidence to the twin screen", async () => {
    const television = "tv_62442cb3";
    render(<Dashboard />);
    await waitFor(() => expect(engine.states.setDisplayPower).toHaveBeenCalledWith(television, null));
    const socket = FakeSocket.last!;
    const at = Date.now();
    const readbackAt = new Date(at - 100).toISOString();
    act(() => {
      socket.onopen?.();
      socket.push({type:"state",state:{id:television,online:true,twin:{power:"on"},matter:{},updatedAt:readbackAt,
        readback:{source:"relay",deviceId:television,at:readbackAt}}});
    });
    expect(engine.states.setDisplayPower).toHaveBeenLastCalledWith(television, "on");

    act(() => socket.push({type:"brain",event:{type:"observe",at_ms:at,captured_at_ms:at,frame_id:"tv-off",yolo:null,vlm:"ok",
      scene:{observations:[],relations:[{subject:television,relation:"turned_off",object:"none",place:"living_room"}]}}}));
    expect(engine.states.setDisplayPower).toHaveBeenLastCalledWith(television, "off");
  });

  it("keeps the twin mounted and holds the room view through plan steps", async () => {
    const { container } = render(<Dashboard />);
    await waitFor(() => expect(load).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector("canvas[data-twin3d]")).not.toBeNull());
    const canvas = container.querySelector("canvas[data-twin3d]");
    const socket = FakeSocket.last!;
    const { eye } = moment(1);
    act(() => {
      socket.onopen?.();
      socket.push({ type: "hello", devices: 0, provider: null, hub: "memory", home: "mokryeon_180b" });
      socket.push({ type: "eye", eye });
    });
    await waitFor(() => expect(engine.setEye).toHaveBeenCalledWith(eye, null, true));
    const roomView = engine.current();
    expect(roomView.azimuth).toBeDefined();
    const resized = engine.resize.mock.calls.length;
    for (const n of [1, 2, 3, 4]) {
      act(() => socket.push({ type: "plan", plan: moment(n).plan }));
      await waitFor(() => expect(container.querySelector("main")).toHaveAttribute("data-step", String(n)));
      expect(engine.current()).toEqual(roomView);
    }

    const moved = { ...moment(3).eye, at: new Date(Date.parse(eye.at) + 1500).toISOString() };
    act(() => socket.push({ type: "eye", eye: moved }));
    await waitFor(() => expect(engine.current().azimuth).not.toBe(roomView.azimuth));
    expect(container.querySelector("canvas[data-twin3d]")).toBe(canvas);
    expect(engine.resize.mock.calls.length).toBe(resized);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("계획·맞춘 눈이 오면 밝힌 방을 바꾸고 3D 원뿔이 맞춘 눈을 따르며 카메라가 3인칭을 유지한다. 길은 이동 안내 트레이스 줄이 와야 그린다", async () => {
    const { container } = render(<Dashboard />);
    await waitFor(() => expect(load).toHaveBeenCalled());
    await waitFor(() => expect(FakeSocket.last).not.toBeNull());
    await waitFor(() => expect(container.querySelector("[data-map-plate]")).not.toBeNull());
    // 눈이 오기 전: 엔진에 눈 없음(원뿔 숨김)
    expect(engine.setEye).toHaveBeenCalled();
    expect(engine.setEye.mock.calls.every(([e]) => e === null)).toBe(true);
    const whole = engine.setView.mock.calls.at(-1)![0];
    expect(showsLivedRoomCenters(whole)).toBe(true);
    const { plan, eye } = moment(3);
    act(() => {
      FakeSocket.last!.onopen?.();
      FakeSocket.last!.push({ type: "hello", devices: 0, provider: null, hub: "memory", home: "mokryeon_180b", trace_epoch: "p1" });
      FakeSocket.last!.push({ type: "plan", plan });
      FakeSocket.last!.push({ type: "eye", eye });
    });
    await waitFor(() => expect(engine.setEye.mock.calls.at(-1)?.[0]).toEqual(eye));
    expect(container.querySelector("[data-map-plate] [data-line], [data-stop]")).toBeNull();
    act(() => FakeSocket.last!.push({ type: "trace", epoch: "p1", rows: moveRows() }));
    await waitFor(() => expect([...container.querySelectorAll<HTMLElement>("[data-map-plate] [data-line]")].map((l) => l.dataset.line)).toEqual(["done", "now"]));
    expect(container.querySelector("[data-stop]")).toBeNull();
    expect(container.querySelector("[data-robot]")).toBeNull();
    const dims = [...container.querySelectorAll<HTMLElement>("[data-map-dim]")];
    expect(dims.filter((d) => d.style.opacity === "1").map((d) => d.dataset.mapDim)).toEqual(["kitchen+living"]);
    const roomView = engine.current();
    expect(roomView.azimuth).toBeDefined();
    expect(roomView.azimuth).not.toBe(whole.azimuth);
    const turned = { ...eye, yaw_deg: 120, pitch_deg: -23, at: new Date(Date.parse(eye.at) + 1500).toISOString() };
    act(() => FakeSocket.last!.push({ type: "eye", eye: turned }));
    await waitFor(() => expect(engine.setEye).toHaveBeenCalledWith(turned, null, true));
    expect(engine.current()).toEqual(roomView);
    expect(engine.setFirstPersonPose).not.toHaveBeenCalled();
    // 맞춤이 풀리면(추정 눈) 시선 원뿔을 숨긴다: 엔진에 추정 눈을 넣지 않고 눈을 지운다
    act(() => FakeSocket.last!.push({ type: "eye", eye: { ...eye, position: [1, 1], estimated: true } }));
    await waitFor(() => expect(engine.setEye.mock.calls.at(-1)?.[0]).toBeNull());
    expect(engine.setEye.mock.calls.some(([e]) => e?.estimated)).toBe(false);
    // 계획이 끝나면 어둡게 한 층이 없어진다
    act(() => FakeSocket.last!.push({ type: "plan", plan: { ...plan!, revision: plan!.revision + 1, status: "done" } }));
    await waitFor(() => expect(container.querySelector("[data-map-dim]")).toBeNull());
  });

  it("트레이스 메시지가 오면 트윈 칸에 그 줄의 표시(data-trace-mark)가 보인다", async () => {
    const { container } = render(<Dashboard />);
    await waitFor(() => expect(load).toHaveBeenCalled());
    await waitFor(() => expect(FakeSocket.last).not.toBeNull());
    await waitFor(() => expect(container.querySelector("[data-map-plate]")).not.toBeNull());
    const rows = traceRows("w1", (t) => { t.start("closer", { request_id: "r1", object_id: SINK }); });
    act(() => {
      FakeSocket.last!.push({ type: "hello", devices: 0, provider: null, hub: "memory", home: "mokryeon_180b", trace_epoch: "w1" });
      FakeSocket.last!.push({ type: "eye", eye: moment(0).eye });
      FakeSocket.last!.push({ type: "trace", epoch: "w1", rows });
    });
    await waitFor(() => expect(container.querySelector('[aria-label="3D 트윈"] [data-trace-mark]')).not.toBeNull());
    expect(container.querySelector('[aria-label="3D 트윈"] [data-trace-mark]')!.textContent).toBe("근접 관찰 · 결과 대기 중");
    // 트레이스 칸의 같은 줄에 트윈 표시와 같은 색 점(data-on-twin)이 붙는다
    const row = rows[0]!.id;
    await waitFor(() => expect(container.querySelector(`[data-row="${row}"][data-on-twin]`)).not.toBeNull());
    expect(container.querySelector(`[data-row="${row}"] [data-twin-dot]`)).toHaveAttribute("data-variant", "brand");
  });

  it("밤 반성 다시 보기(?view=reflection&day=…)면 트윈에 그 순간의 표시와 밝힌 방만 그리고 클로이드 원뿔은 그리지 않는다. 오른쪽 칸은 「FSM 바뀜」이다", async () => {
    history.replaceState(null, "", "/?view=reflection&day=2026-11-27");
    const detail = {
      ok: true, day: "2026-11-27", state: "done", rejected: false, at_ms: 1, before: { version: 1 }, after: { version: 2, applies_day: "2026-11-28" },
      graph: { states: ["drinking", "away"], edges: [{ from: "drinking", to: "*", action: "사용자에게 물어보기" }] }, after_graph: null,
      chunks: [{ start: "08:10:00", end: "08:24:30", state: "drinking", room: "kitchen" }, { start: "09:00:00", end: "09:10:00", state: null, room: "living" }],
      did: [], candidates: [], dropped: [], checks: [], learned: [],
      skipped_to: "2026-11-28",
    };
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (path: string | URL | Request, init?: RequestInit) =>
      (path === "/api/reflection/2026-11-27" ? Response.json(detail) : base(path as string, init)));
    const { container } = render(<Dashboard />);
    await waitFor(() => expect(load).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('[aria-label="3D 트윈"] [data-trace-mark]')).toHaveTextContent("08:10~08:24 · 마시는 중"));
    // 맞춘 눈이 와도 반성 동안은 원뿔을 그리지 않는다
    await waitFor(() => expect(FakeSocket.last).not.toBeNull());
    act(() => {
      FakeSocket.last!.push({ type: "hello", devices: 0, provider: null, hub: "memory", home: "mokryeon_180b", trace_epoch: "r1" });
      FakeSocket.last!.push({ type: "eye", eye: moment(0).eye });
    });
    expect(engine.setEye.mock.calls.at(-1)?.[0]).toBeNull();
    // 반성 순간들의 밝힐 방 묶음은 처음부터 층이 있고, 지금 순간의 방만 보인다
    const dims = () => [...container.querySelectorAll<HTMLElement>("[data-map-dim]")];
    expect(dims().map((d) => d.dataset.mapDim).sort()).toEqual(["kitchen", "living"]);
    expect(dims().filter((d) => d.style.opacity === "1").map((d) => d.dataset.mapDim)).toEqual(["kitchen"]);
    expect([...container.querySelectorAll("fieldset > legend")].map((e) => e.textContent)).toEqual(["Vision", "Digital Twin", "FSM 바뀜"]);
  });

  it("반성 순간에는 그 순간의 방(주방)에 맞춰 반성 확대 상한으로 당기고 반성 카메라 시간으로 옮긴다", async () => {
    history.replaceState(null, "", "/?view=reflection&day=2026-11-27");
    const detail = {
      ok: true, day: "2026-11-27", state: "done", rejected: false, at_ms: 1, before: { version: 1 }, after: { version: 2, applies_day: "2026-11-28" },
      graph: { states: ["drinking", "away"], edges: [] }, after_graph: null,
      chunks: [{ start: "08:10:00", end: "08:24:30", state: "drinking", room: "kitchen" }], did: [], candidates: [], dropped: [], checks: [], learned: [],
      skipped_to: "2026-11-28",
    };
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (path: string | URL | Request, init?: RequestInit) =>
      (path === "/api/reflection/2026-11-27" ? Response.json(detail) : base(path as string, init)));
    // 시험 설정은 움직임 줄이기를 켠 화면이다(옮김 0ms): 이 시험만 끄고 옮김 시간을 본다
    const media = window.matchMedia;
    window.matchMedia = (q: string) => ({ ...media(q), matches: false });
    onTestFinished(() => { window.matchMedia = media; });
    render(<Dashboard />);
    await waitFor(() => expect(load).toHaveBeenCalled());
    const kitchen = HOME.shapes.find((s) => s.id === "kitchen")!;
    const pad = { left: 16, right: 16, top: 16, bottom: 36 };
    const whole = wholeOf(HOME.shapes);
    const focus = atLeast(boundsOf([...kitchen.floor, ...kitchen.top]), MIN_WATCH);
    const want = scaleMapCamera(CAM, wideCamera(IMAGE, SIZE, focus, pad, whole, REFLECT_ZOOM.maxZoom, REFLECT_ZOOM.maxScale));
    await waitFor(() => {
      const [cam] = engine.setView.mock.calls.at(-1) as unknown as [MapCamera, number];
      expect(cam.cx).toBeCloseTo(want.cx, 3); expect(cam.cy).toBeCloseTo(want.cy, 3); expect(cam.scale).toBeCloseTo(want.scale, 5);
    });
    expect(want.scale).toBeGreaterThan(scaleMapCamera(CAM, wideCamera(IMAGE, SIZE, null, pad, whole)).scale);
    // 다음 순간(맞출 곳 없음, 집 전체)으로 옮길 때는 반성 카메라 시간이다
    await waitFor(() => expect((engine.setView.mock.calls.at(-1) as unknown as [MapCamera, number])[1]).toBe(REFLECT_CAMERA_MS), { timeout: 4000 });
  }, 15_000);

  it("컵 치우기 검사가 든 반성은 식탁·싱크대 자리에 표시를 그리고 그 둘에 반성 확대 상한으로 당긴다", async () => {
    history.replaceState(null, "", "/?view=reflection&day=2026-11-27");
    const cup = { state: "drinking", to: "*", action: "컵 치우기",
      moments: [{ day: "2026-11-27", at: "14:40:20", verdict: "followed", action_at: "14:41:10", via: "person" }] };
    const detail = {
      ok: true, day: "2026-11-27", state: "done", rejected: false, at_ms: 1, before: { version: 1 }, after: { version: 2, applies_day: "2026-11-28" },
      graph: { states: ["drinking", "away"], edges: [{ from: "drinking", to: "*", action: "사용자에게 물어보기" }] }, after_graph: null,
      chunks: [], did: [{ action: "컵 치우기", at: "14:41:10", via: "person" }], candidates: [{ state: "drinking", to: "*", action: "컵 치우기" }], dropped: [], checks: [cup],
      learned: [], skipped_to: "2026-11-28",
    };
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (path: string | URL | Request, init?: RequestInit) =>
      (path === "/api/reflection/2026-11-27" ? Response.json(detail) : base(path as string, init)));
    const { container } = render(<Dashboard />);
    await waitFor(() => expect(load).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('[aria-label="3D 트윈"] [data-trace-mark]')).toHaveTextContent("14:41 · 컵 치우기 · 직접 함"));
    const px = (id: string) => { const at = anchorOf(id)!; return planToPixel(CAM, [at[0], at[2]], at[1]); };
    const focus = atLeast(boundsOf([px(TABLE), px(SINK)]), MIN_FOCUS);
    const pad = { left: 16, right: 16, top: 16, bottom: 36 };
    const whole = wholeOf(HOME.shapes);
    const want = scaleMapCamera(CAM, wideCamera(IMAGE, SIZE, focus, pad, whole, REFLECT_ZOOM.maxZoom, REFLECT_ZOOM.maxScale));
    expect(want.scale).toBeGreaterThan(scaleMapCamera(CAM, wideCamera(IMAGE, SIZE, focus, pad, whole)).scale);
    await waitFor(() => {
      const [cam] = engine.setView.mock.calls.at(-1) as unknown as [MapCamera, number];
      expect(cam.scale).toBeCloseTo(want.scale, 5); expect(cam.cx).toBeCloseTo(want.cx, 3); expect(cam.cy).toBeCloseTo(want.cy, 3);
    });
  });

  it("하루 마치기 반성 보기가 끝나면 라이브 보기 카메라로 돌아온다", async () => {
    const failed = {
      ok: true, day: "2026-11-27", state: "failed", rejected: false, at_ms: 1, before: null, after: null, graph: { states: ["drinking"], edges: [] }, after_graph: null,
      chunks: [], did: [], candidates: [], dropped: [], checks: [], learned: [], skipped_to: null,
    };
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (path: string | URL | Request, init?: RequestInit) =>
      (path === "/api/reflection/2026-11-27" ? Response.json(failed) : base(path as string, init)));
    render(<Dashboard />);
    await waitFor(() => expect(load).toHaveBeenCalled());
    await waitFor(() => expect(FakeSocket.last).not.toBeNull());
    const day = { today: "2026-11-27", real_today: "2026-11-27", shift: 0, finish: true, closing: false };
    act(() => {
      FakeSocket.last!.push({ type: "hello", devices: 0, provider: null, hub: "memory", home: "mokryeon_180b", trace_epoch: "d1" });
      FakeSocket.last!.push({ type: "day", day });
    });
    await waitFor(() => expect(engine.setView).toHaveBeenCalled());
    const live = () => engine.setView.mock.calls.at(-1)![0] as MapCamera;
    await new Promise((ok) => setTimeout(ok, 50));
    const before = live();
    act(() => { FakeSocket.last!.push({ type: "day", day: { ...day, closing: true } }); });
    await waitFor(() => expect(live()).not.toEqual(before));
    act(() => { FakeSocket.last!.push({ type: "day", day: { ...day, today: "2026-11-28", shift: 1 } }); });
    await waitFor(() => expect(live()).toEqual(before), { timeout: 8000 });
  }, 15_000);
});

