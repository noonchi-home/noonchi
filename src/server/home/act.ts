// 집 실행 묶음의 판단·검사·실행 잇기(src/act·src/brain 판단 호출): 클로이드 계획(PlanHub), 실행 설정, 생각 메시지·판단 호출·실행 추적, 보기 담당(관찰 모드).
// 판단 → 계획(에이전트 계획 모드) → 실행 전 검사 → 실행 추적이 실제 폰에 명령을 낸다. 생각 메시지는 판단 기록 뒤에 따로 만들어 대시보드로 보내고 기록 DB(thought)에 남긴다.
import { viewerAt } from "../../goal/index.js";
import { ExecutionTracker, Looker, PlanHub, publishAssistanceOutcome, emitRobotCommand, checkDecision, checkPlan, passedChecks, deviceRunner, loadActConfig } from "../../act/index.js";
import { assistanceResident, proactiveIntent } from "./assistance.js";
import { assistanceContext, assistanceOutcome } from "../../shared/assistance-outcome.js";
import type { Intervention, PlacedSurface } from "../../brain/index.js";
import { CALL_ACTION, TASK_NAMES, followedId, planObjectsOf, scenarioEdge, taskOf, type TaskSpec } from "../../act/tasks.js";
import { callDestination, callPlaces, withChosenStation, deviceViews, placesOf, resubmit, type PlaceInfo, type PlanAhead, type PlanContext } from "../../agent/index.js";
import { PersonLane, decisionLog, goalEdgeOf, lastStoredThoughts, thoughtFeed, traceDecision } from "../../brain/index.js";
import type { BrainLog, DecisionRecord } from "../../contract/events.js";
import type { PendingGoal } from "../../contract/goal.js";
import type { HabitFsm } from "../../contract/habit.js";
export { goalRecorder } from "../../record/index.js";
import type { WorldInput, WorldObject, WorldView } from "../../contract/world.js";
import type { SignalHub } from "../../devices/index.js";
import { HOUSEHOLD_KINDS } from "../../devices/kinds.js";
import type { PlanView } from "../../contract/plan.js";
import type { TraceRefs } from "../../contract/trace.js";
import { floorLookup, floorPlanFrom, loadScene, LOOK_HEIGHT_M, type LayoutEditor, type PlaceNames } from "../../layout/index.js";
import { canRelink, deviceStateKeys, deviceStatus, type PlaneSurface } from "../../world/index.js";
import { DEVICE_STATES } from "../../world/vocab.js";
import { type HomeCore } from "./core.js";
import { sendAgain } from "./history-writes.js";
import { inTraceContext } from "./agent.js";
import { walkingCache } from "./walking.js";
import { recordedGridEye, standbyPoint } from "./recorded-walk.js";
import type { EvidenceRef } from "../../contract/assistance.js";
import { HomeBeer, isBeerAction } from "./beer.js";
import { HomeCup } from "./cup.js";
import { manualCupStillTarget } from "./manual-cup.js";
import { tracedRun } from "./device-trace.js";
import { TvPowerWire } from "./tv-power-wire.js";
import { userFsmTvAllowed } from "./userfsm.js";

/** 명령 대상·가까이 볼 자리(이름과 트윈 자리 [x, 높이, y]): 면(식탁·싱크대처럼 윗면이 있는 배치)이면 윗면 가운데(싱크볼이 있으면 윗면 높이의 싱크볼 가운데),
 *  그 밖은 배치 가운데. 배치 가운데는 싱크대면 높이 약 0.45m라, 대상을 겨눈 폰 사진에서 윗면(컵이 놓이는 곳)보다 한참 아래다.
 *  컵은 싱크볼에 넣으므로 폰 고리·가까이 보기·영상 모드 폰이 보는 곳은 조리대 가운데가 아니라 싱크볼이다. */
function placeLocator(editor: LayoutEditor | undefined, surfaces: () => PlaneSurface[]) {
  return (id: string): { label: string; position: [number, number, number] } | undefined => {
    const c = editor?.center(id);
    if (!c) return undefined;
    const top = surfaces().find((s) => s.id === id);
    const at = top?.basin?.center ?? top?.center;
    return { label: c.label, position: top && at ? [at[0], top.top, at[1]] : c.position };
  };
}

/** 가전의 지금 상태(state·status·active)는 같은 프로세스의 허브 값으로 맞춘 집 상태 보기(이력·카메라 근거는 거울 그대로).
 *  거울은 가전 노드 → 집 상태 노드를 지나 몇 ms 늦다: 켠 직후 「그만」 같은 판단이 지난 상태(꺼짐)를 보지 않게 한다. 묶음 5에서 /device/state로 바꾼다. */
function liveDevices(v: WorldView, hub: SignalHub): WorldView {
  return {
    ...v,
    devices: v.devices.map((d) => {
      const s = hub.get(d.id);
      if (!s || s.signal === "none") return d;
      const state = deviceStateKeys(d.kind, s.twin);
      return { ...d, state, status: deviceStatus(d.kind, s.twin), active: state.some((k) => DEVICE_STATES[k].active) };
    }),
  };
}

function deviceEvidence(hub: SignalHub, id: string): { attr: string; value: boolean; ref: EvidenceRef } | null {
  const s = hub.get(id);
  const value = s?.twin.power;
  if (!s?.online || s.signal === "none" || (s.vision?.applied && !s.readback) || (value !== "on" && value !== "off")) return null;
  const observedMs = Date.parse(s.readback?.at ?? s.updatedAt);
  if (!Number.isFinite(observedMs)) return null;
  return { attr: "power", value: value === "on", ref: { source: s.readback?.source ?? "hub", subjectId: id,
    originId: `${s.readback?.deviceId ?? id}@${observedMs}`, observedMs } };
}

/** 실행 추적이 World State에 넣는 것(보기 지킴·따르기 창)은 /world/input으로 낸다(거울 노드 act, 집 상태 노드가 넣는다). */
function worldInput(core: HomeCore, i: WorldInput): void {
  core.out.act?.push("/world/input", i);   // 차례대로, 실패하면 같은 봉투로 다시(src/bus/outbox.ts)
}

/** 미리 세운 목표(src/goal/watch.ts)를 보낸다: 전환은 /brain/goal_changes(RELIABLE, 녹화·재생에 하나하나), 최신 보기는 /brain/goal(STATE, 늦게 붙은 노드),
 *  대시보드에는 {type:"goal"}. 접속한 대시보드에 다시 보내려고 마지막 것을 둔다. 거울 노드(act)의 차례대로 보내기 줄로 낸다(src/bus/outbox.ts). */
export function publishGoal(core: Pick<HomeCore, "out" | "app" | "goal">, g: PendingGoal): void {
  core.goal = g;
  core.out.goal?.push("/brain/goal_changes", { goal: g });
  core.out.goal?.push("/brain/goal", { goal: g });
  core.app?.broadcast({ type: "goal", goal: g });
}

/** 클로이드 계획(src/act/hub.ts): 장면·평면도·부르는 이름과 계획 묶음(PlanHub). 계획 방송은 대시보드·기록·말풍선 카드로 간다. */
export function startPlans(core: HomeCore): void {
  const { ctx, twin, layout } = core;
  const { history } = ctx;
  const { home } = twin;
  // 클로이드 계획(src/act/hub.ts): 에이전트 기기 행동·맞춘 눈 → 계획을 /events로. 경로는 서버 장면(scene.json + 도면 설비)으로 찾는다
  const scene = loadScene(home);
  const floorPlan = floorPlanFrom(scene ?? {});
  // 계획 입력의 평면도 물건(벽·바닥·문·창은 뺀다): 배치 이름과 부를 짧은 이름(종류 짧은 이름 → 카탈로그 종류 이름 → 배치 이름)
  // 부르는 이름 자료(src/layout/names.ts): 카탈로그 종류 이름과 배치 이름. 계획 단계·실행 추적·비전 상태 줄이 같은 것을 쓴다
  const placeNames: PlaceNames = { typeLabel: (t) => layout?.editor.typeLabel(t), layoutName: (id) => layout?.editor.center(id)?.label };
  const places = (): PlaceInfo[] => placesOf(floorPlan, placeNames);
  // 대시보드 말풍선 카드(src/act/say.ts): 계획 방송·실제 폰 명령·World State 바뀜·판단 타이머 뒤에 다시 보고, 글이 바뀔 때만 보낸다
  const plans = new PlanHub(floorPlan, (m) => {
    if (m.type === "plan" && m.plan) core.trace?.plan(m.plan);
    if (core.out.act && m.type === "plan") {
      core.out.act.push("/act/phone_changes", { plan: m.plan });
      core.out.act.push("/act/plan", { plan: m.plan });
      core.out.act.push("/act/log", { type: "plan", plan: m.plan });
    } else {
      core.app?.broadcast(m);
      if (m.type === "plan" && m.plan) history.plan(m.plan);
    }
    core.speak();
  });
  core.scene = scene;
  core.floorPlan = floorPlan;
  core.placeNames = placeNames;
  core.places = places;
  core.plans = plans;
}

/** 실행 설정(STALE_MS, 틀린 값이면 시작을 막는다). */
export function prepareAct(core: HomeCore): void {
  core.act = loadActConfig(core.ctx.env);
}

/** 생각 메시지·판단 호출·실행 추적을 잇는다(관찰 흐름이 있을 때). 판단·실행 기록을 보내는 emit을 돌려준다. */
/** 옛 수동 세션 컵 판단(src/server/home/manual-cup.ts)인가: 집기 전에 컵 안을 보고, 실행 전에 그 세션 회차·폰 수동 행동을 다시 본다.
 *  사용자 FSM 컵 치우기(src/brain/userfsm/exec.ts)는 둘 다 하지 않는다(plans/2026-12-03-switch-to-userfsm.md 결정 4-5). */
export const oldManualCup = (d: DecisionRecord): d is DecisionRecord & { manualCup: NonNullable<DecisionRecord["manualCup"]> } =>
  !!d.manualCup && !d.manualCup.userFsm;

/** 사용자 FSM 컵 치우기의 계획 입력: 마시는 중(손에 든 때) 미리 만드는 계획의 대상 컵은 그 컵이 놓였던 식탁 위에 있는 것으로 둔다
 *  (plans/2026-12-03-demo-expectations.md 5절 「대상은 그 컵, 놓을 곳은 사용자가 앉은 식탁」). 실행 때 그 컵이 그 식탁 위가 아니면
 *  미리 만든 계획을 버리고 다시 만든다(src/act/robot/manual-plan.ts related).
 *  placed: 그 컵이 마지막으로 놓였던 면(src/brain/userfsm/exec.ts placedSurface). 녹화 모드는 컵을 들면 면 값이 지워져 이것으로 둔다(실제 U1203u 04-4). */
export function fsmCupOnTable(d: DecisionRecord, o: WorldObject, nowMs: number, placed?: PlacedSurface | null): WorldObject {
  const place = o.facts.place?.value;
  const surface = o.surface ?? placed?.surface ?? null;
  if (!d.manualCup?.userFsm || o.cls !== "cup" || !surface || place === "on_table" || place === "in_sink") return o;
  return { ...o, surface, surface_label: o.surface ? o.surface_label : placed?.label ?? null,
    facts: { ...o.facts, place: { value: "on_table", certainty: "confirmed", at_ms: nowMs, since_ms: nowMs } } };
}

/** 사용자 FSM 컵 치우기의 계획 입력 World State: 대상 컵을 놓였던 식탁 위로 두고(fsmCupOnTable), 그렇게 둔 컵은 사람이 든 물건에서도 뺀다
 *  (실제 U1203u 04-6: 컵만 식탁 위로 두고 사람 줄이 「든 물건 cup_1」이라 계획 모드가 집기를 빼 버렸다). 든 물건이 더 없으면 들고 있음 사실도 뺀다. */
export function fsmPlanWorld(d: DecisionRecord, world: WorldView, nowMs: number, placed: (id: string) => PlacedSurface | null): WorldView {
  const moved = new Set<string>();
  const objects = world.objects.map((o) => {
    const on = fsmCupOnTable(d, o, nowMs, placed(o.id));
    if (on !== o) moved.add(o.id);
    return on;
  });
  if (!moved.size) return { ...world, objects };
  const holding = world.person.holding.filter((id) => !moved.has(id));
  const facts = holding.length ? world.person.facts : Object.fromEntries(Object.entries(world.person.facts).filter(([k]) => k !== "holding"));
  return { ...world, objects, person: { ...world.person, holding, facts } };
}

export function startAct(core: HomeCore): (event: BrainLog) => void {
  const { ctx, twin, signals, policy, approvals, planner, plans, placeNames, layout } = core;
  const { env, history } = ctx;
  const { home } = twin;
  const now = () => core.nowMs();
  // 집 상태는 거울(가장 새 /world/state)로 읽고 가전 지금 상태는 허브 값으로 맞춘다. 노드는 실행 추적을 만든 뒤 띄우고 첫 상태를 받은 뒤에 판단·실행이 돈다
  const view = () => liveDevices(core.view()!, signals);
  if (home.singleResident) core.beer = new HomeBeer(core, home.singleResident);
  core.cup = new HomeCup(core);
  // 메시지 상자 문장은 모델 없이 판단 기록의 사실로만 만든다(src/brain/thought.ts). 다시 띄우면 이 집의 최근 메시지(10분 안)로 시작한다
  const feed = thoughtFeed({
    send: (m) => core.out.brain?.push("/brain/thought", { ...m, home: home.id }),
    seed: lastStoredThoughts(history.db, home.id, Date.now()),
  });
  core.thoughts = feed;
  const emit = (event: BrainLog) => {
    if (event.type === "execution") core.manual?.receipt({kind:"execution",planId:event.plan_id,state:event.state,text:event.text}, event.at_ms, JSON.stringify([event.at_ms,event.state,event.text]));
    if (event.type === "decision") core.lastDecision = event;
    core.app?.broadcast({ type: "brain", event });
    if (event.type === "execution" && core.out.act) core.out.act.push("/act/log", event);
    else if (!(event.type === "decision" && !event.source && core.out.brain)) history.brain(event);
    if (event.type === "decision") feed.decision(event);
  };
  const brainView = () => core.brainMirror!.view()!;
  // 시간 줄 사람 줄(src/brain/person.ts): World State 하는 일로 지금 사람 상태를 갖고 바뀔 때만 대시보드로 보낸다
  core.person = new PersonLane({
    emit: (m) => {
      core.out.brain?.push("/brain/person", m);
      core.out.brain?.push("/brain/person_changes", m);
      core.app?.broadcast(m);
    },
    memory: () => null,
  });
  // 실행 전 검사(src/act/check.ts): 시험 모드에서는 짝지은 실제 가전 단계를 막는다
  const deviceSteps = (p: PlanView) => p.steps.flatMap((s) => (s.target?.deviceId
    ? [{ deviceId: s.target.deviceId, paired: ["thinq", "relay"].includes(signals.sources()[s.target.deviceId]?.kind ?? "") }] : []));
  // 기기 단계(src/act/devices.ts): 말 요청과 같은 기기 도구·정책(위험 목록은 승인 토큰). 보내기 바로 앞에서 그 계획 단계가 아직인지 본다
  const direct = deviceRunner(signals, policy, twin.rooms);
  const tvPower = core.tvPower = new TvPowerWire(core.busClock(), () => core.out.act);
  const devices: typeof direct = { ...direct, run: (tool, id, args, live, commandId, why) => {
    if (commandId && core.specOf.get(id)?.kind === HOUSEHOLD_KINDS.viewerPower && (tool === "turn_off" || tool === "turn_on"))
      return tvPower.request(id, tool, commandId, live);
    return direct.run(tool, id, args, live, commandId, why);
  } };
  // 명령 대상 자리는 배치(면이면 윗면 가운데, 싱크볼이 있으면 싱크볼)에서
  const placeAt = placeLocator(layout?.editor, core.surfaces);
  // 계획 입력: 계획 모드·미리 만든 계획 다시 내기가 같은 맥락을 쓴다(이미 치운 물건 placed는 그때 것)
  const answers = history.db.cupAnswers;
  const resident = (world: WorldView) => {
    const people = Math.max(world.person.count, world.household_photo?.proof?.person_count ?? 0);
    return people > 1 ? null : home.singleResident ?? answers.demoResident(home.id, people);
  };
  const observedResident = (w: WorldView) => assistanceResident(w, resident(w), now(), core.act.staleMs);
  const policyResident = (w: WorldView) => observedResident(w)
    ?? (!w.person.visible && w.person.count === 0 && w.household_photo?.proof?.person_count === 0 ? home.singleResident ?? null : null);
  const interventionFor = (d: Pick<DecisionRecord, "action" | "source"> & { fsm?: { from: string | null } | null }, w: WorldView): Intervention =>
    d.source === "speech" || !d.action ? "default"
      : history.db.policyFor(home.id, policyResident(w), { action: d.action, context: assistanceContext(d, w) }, history.db.dayOf(now()));
  const preferenceScope = () => {
    const world = view();
    const user = observedResident(world);
    const context = assistanceContext({ fsm: { from: null } }, world);
    return user && context ? { user, context, since: world.person.since_ms } : null;
  };
  type Scope = NonNullable<ReturnType<typeof preferenceScope>>;
  const sameScope = (a: Scope, b: Scope | null) => b && a.user === b.user && a.context === b.context && a.since === b.since;
  const followupMs = 30_000;
  let voiceTurn = 0;
  let lastRequest: { scope: Scope; action: string; at: number } | null = null;
  core.captureProactiveRequest = () => {
    const scope = preferenceScope();
    if (!scope) return;
    const at = now();
    const turn = voiceTurn;
    return action => {
      if (turn === voiceTurn && now() - at <= followupMs && sameScope(scope, preferenceScope())) {
        lastRequest = { scope, action, at };
      }
    };
  };
  core.resumeProactive = (text, originId) => {
    voiceTurn++;
    const previous = lastRequest;
    lastRequest = null;
    const intent = proactiveIntent(text);
    if (!intent) return null;
    if (intent.kind === "decline") return "지금 설정을 유지할게요.";
    const scope = preferenceScope();
    const atMs = now();
    const action = intent.kind === "named" ? intent.action
      : previous && atMs >= previous.at && atMs - previous.at <= followupMs && sameScope(previous.scope, scope) ? previous.action : null;
    if (!action) return "어떤 일을 먼저 도와드리면 될까요?";
    if (!scope) return "지금 설정을 유지할게요.";
    return history.write.interventionPreference({ home: home.id, user: scope.user, action, context: scope.context, atMs, originId })
      .then((saved) => (saved ? "알겠어요. 다음 날부터 같은 상황에서 먼저 도울게요." : "지금 설정을 유지할게요."));
  };
  const discardLeftover = (world: WorldView) => answers.allowDiscard(home.id, resident(world));
  const planCtx = (d: DecisionRecord, task: TaskSpec, world: WorldView, ahead?: PlanAhead): PlanContext => ({
    decision: d, task: oldManualCup(d) ? { ...task, topLook: true } : task,
    world, floor: plans.floor(), places: core.places(), names: placeNames, rooms: twin.rooms, devices: deviceViews(signals), nowIso: new Date(now()).toISOString(),
    placed: new Map(core.tracker?.placed() ?? []), ...(ahead ? { ahead } : {}),
    // 계획 길은 폰 안내와 같은 이동 가능 점 격자를 따른다(src/layout/walk-grid.ts)
    ...(walk.way() ? { way: walk.way()! } : {}),
    // 관찰 흐름이 위에서 본 사진으로 안을 본다(topReady·lookContents top): 집기 전에 안을 보는 행동(TaskSpec.topLook)의 계획에 안 보기 단계가 든다
    topLook: true,
    discardLeftover: !d.manualCup && !!task.topLook && discardLeftover(world),
    // 부름의 목적지는 코드가 사용자 방으로 정한다(계획 모델은 그 목적지로 가는 계획만 낸다)
    ...(task.name === CALL_ACTION ? { call: callDestination(world, core.scene?.stations ?? null, plans.floor(), now()) } : {}),
  });
  core.makePlan = async ({ decision, ahead }, signal) => {
    const task = taskOf(decision.action);
    if (!task) return { ok: false, error: "행동 목록에 없는 행동" };
    if (interventionFor(decision, brainView()) === "defer_proactive") return { ok: false, error: "이번에는 먼저 돕지 않아요." };
    const action = decision.action;
    const beer = decision.source !== "speech" && isBeerAction(action);
    const cue = beer ? core.beer?.available(action) : null;
    if (beer && !cue) return { ok: false, error: "현재 맥주를 도울 근거가 없어요." };
    const current = brainView();
    const planningWorld = decision.manualCup
      ? fsmPlanWorld(decision, { ...current, objects: current.objects.filter(o => o.cls !== "cup" || o.id === followedId(current, decision.manualCup!.target)) },
        now(), (id) => core.userFsmAct?.placedSurface(id) ?? null)
      : cue?.object ? { ...current, objects: current.objects.filter(o => o.cls !== "beer_can" || o.id === cue.object) } : current;
    const basins = cue?.object ? (core.beer?.basinIds() ?? []) : [];
    if (cue?.object && !basins.length) return { ok: false, error: "놓을 싱크볼을 확인할 수 없어요." };
    const destination = cue?.object ? ` 마지막 놓기 대상은 싱크볼이 있는 싱크대 ${basins.join(", ")} 중 하나이며, ${cue.object}만 집어 놓는다.`
      : cue ? ` 마지막 놓기 대상은 시청자 곁에서 확인한 면 ${cue.surface}이다.` : "";
    const ctx = planCtx(decision, destination ? { ...task, description: task.description + destination } : task, planningWorld, ahead);
    // 부름인데 사용자 방을 모르면 사용자 찾기와 같은 자리 고르기(관찰 모드)로 목적지를 정한다
    if (ctx.call && !ctx.call.target && core.looker) {
      const map = core.scene?.stations ?? null;
      const chosen = await core.looker.chooseStation(callPlaces(ctx.call, map, plans.floor()), JSON.stringify(ctx.world.person_trail ?? []), [], signal);
      ctx.call = withChosenStation(ctx.call, map, plans.floor(), chosen);
    }
    const refs = ahead?.goal_id ? { goal_id: ahead.goal_id, object_id: ahead.object } : { decision_id: decision.id };
    const result = await inTraceContext(refs, () => planner.plan(ctx, signal));
    if (cue && result.ok && !core.beer?.reserve(decision, cue, result.plan)) return { ok: false, error: "맥주를 도울 근거가 달라졌어요." };
    return result;
  };
  const walk=walkingCache(core);
  const walking=walk.map;
  const stationFloor = floorLookup(core.plan.rooms);
  const events = {
    emit,
    log: ctx.log,
    thought: (text: string, decisionId: string) => feed.note(text, decisionId),
    help: (record: import("../../contract/history.js").HelpRecord) => {
      sendAgain(() => history.write.add("help", record.at_ms, record.text, { subject: record.action, data: record }), () => history.write.writable())
        .then(() => core.routinesChanged(), (e: Error) => ctx.log(`[경고] 도움 기록을 쓰지 못했어요: ${e.message}`));
      core.helpSaid = { text: record.text, atMs: Date.now() };
      core.speak();
    },
  };
  core.tracker = new ExecutionTracker({
    trace: core.trace,
    assistance: {
      boot: core.epoch.boot,
      homeEpoch: core.epoch.home,
      home: home.id,
      resident: observedResident,
      bindResident: policyResident,
      interventionFor,
      ended: (attempt, execution, endedMs, proofs) => {
        core.trace?.ended(attempt, execution, endedMs);
        const outcome = assistanceOutcome(attempt, execution, endedMs, proofs);
        if (outcome.action === "맥주 가져다주기" && outcome.proof?.kind === "confirmed_handoff") core.beer?.handoff(outcome.proof.evidence.subjectId);
        if (core.out.act) publishAssistanceOutcome(core.out.act, outcome);
      },
      targetDevice: (d, world) => {
        const kinds = taskOf(d.action)?.allow.devices?.kinds;
        const candidates = signals.list().filter(s => kinds?.includes(s.kind) && (!world.person.room || s.room === world.person.room));
        return candidates.length === 1 ? candidates[0]!.id : null;
      },
      readDevice: id => deviceEvidence(signals, id),
      cropVisible: id => !!core.looker?.evidenceSpot(id),
      evidence: {
        now,
        choose: (question, signal) => core.looker?.chooseEvidence(question, signal) ?? null,
        acquire: async (choice, signal) => {
          if (!("target" in choice) || signal.aborted) return null;
          const id = choice.target;
          if (choice.tool === "look_closer") {
            const ref = await core.looker?.acquireEvidence(id, signal);
            return ref ? { status: "found", ref } : { status: "unavailable" };
          }
          if (choice.tool === "read_device") {
            const ref = deviceEvidence(signals, id)?.ref;
            return ref ? { status: now() - ref.observedMs <= 10000 ? "found" : "stale", ref } : { status: "unavailable" };
          }
          const w = view();
          const o = w.objects.find(x => x.id === id);
          const p = w.household_photo;
          // Historical observations keep their capture time and do not confirm presence.
          if (!o?.position) return { status: "unavailable" };
          if (now() - o.last_seen_ms > 10000) return { status: "stale" };
          const ref = p && o.last_seen_ms === p.at_ms
            ? { source: "history", subjectId: id, observedMs: o.last_seen_ms, originId: p.id } : undefined;
          return { status: "position_known", ref };
        },
      },
    },
    cupAnswers: {
      discardLeftover: () => discardLeftover(view()),
      rememberLeftover: allow => {
        const who = resident(view());
        if (who) history.write.rememberCup(home.id, who, allow).catch((e: Error) => ctx.log(`[경고] 컵 답을 쓰지 못했어요: ${e.message}`));
      },
    },
    stations:{
      map:()=>core.scene?.stations ?? null,
      rev:()=>core.mirror?.rev() ?? 0,
      target:id=>{
        const map=core.scene?.stations, station=map?.stations.find(s=>s.id===id);
        if (!station) return null;
        const label=map!.zones.filter(z=>station.observes_zone_ids.includes(z.id)).map(z=>z.name).join("·") || null;
        const look={label,position:[station.look_at[0],stationFloor(station.look_at)+LOOK_HEIGHT_M,station.look_at[1]] as [number,number,number]};
        // 대기 자리는 걷기 격자 점 하나다(사용자 12-03): 폰 명령 · 트윈 클로이드 목적지 · 녹화 모드 도착이 같은 점을 쓴다
        const at=station.roles.includes("standby") ? standbyPoint(walk,station.position) : station.position;
        return {id,label:station.name,position:[at[0],stationFloor(at),at[1]],look};
      },
      recordedGridEye:()=>recordedGridEye(core,walk,ctx.env.PHONE_VIDEO_DIR?.trim()),
      choose:(job,signal)=>{
        const map=core.scene?.stations;
        if (!map) return Promise.resolve(null);
        const places=map.stations.filter(s=>job.candidates.includes(s.id)).map(({id,name})=>({id,name}));
        if (places.length!==job.candidates.length) return Promise.resolve(null);
        const visited=map.stations.filter(s=>job.visited.includes(s.id)).map(s=>s.name);
        return core.looker?.chooseStation(places,job.direction,visited,signal) ?? Promise.resolve(null);
      },
      tvAllowed:job=>{
        // 사용자 FSM이 낸 「turn off tv」는 FSM이 게이트다: 그 요청이면 허락한다(src/server/home/userfsm.ts)
        if (job.kind === "tv_off" && job.source === "manual_fsm") return userFsmTvAllowed(core, job);
        const fact=viewerAt(core.goalFacts,job.target_id,now());
        const latest=view().household_photo;
        // 근거가 지금 것이어야 한다: VLM 사진이면 가장 새 집 사진, YOLO 프레임이면 지금 World State에도 시청 자리에서 사용자를 못 본 구간이 이어진다
        const fresh=fact.by==="yolo" ? !!view().person.vacant : !!(latest?.proof && latest.at_ms===fact.photo);
        return !!(fresh &&
          core.tvWatch?.permits(job,fact,signals.powerStamp(job.target_id),now()));
      },
      result:r=>core.out.act?.push("/act/directive_result",r),
    },
    plans,
    clock: ctx.brain?.clock,
    approvals,
    offsetMinutes: history.db.offsetMinutes,
    // 계획 전 검사(LLM 없음) → 에이전트 계획 모드 한 번. 손 자리는 맞춘 눈(PlanHub 평면도의 로봇 자리)
    // 실행 추적이 놓기 단계를 끝낸 물건(placed)도 이미 치운 것으로 본다
    precheck: (d) => checkDecision({ decision: d, tasks: d.tasks ?? [...TASK_NAMES], world: view(), nowMs: now(), placed: core.tracker?.placed() }),
    // 계획 입력·제출 검사도 이미 치운 물건(placed, 이 계획을 만들 때 것)을 안다: 입력 줄에 「이미 치움」, 그 물건을 대상으로 한 계획은 버린다
    planner: (d, signal, ahead) => core.brainPlans!.plan(d, signal, ahead),
    // 처음 하는 일 묻기: 시험이 켜 볼 때만 넘긴다(기본 src/agent/approval.ts ASK_FIRST_TIME 끔)
    askFirst: ctx.askFirst,
    check: (d, p, seenSince) => {
      const world = view();
      if (oldManualCup(d)) {
        const original = d.manualCup;
        const cup = core.manual?.latest().runtime.cup;
        const targets = planObjectsOf(p, world, "cup", true);
        if (!core.phone?.acceptsManualActions() || !core.manual?.canDispatchFrom(original.episode, core.phone.videoRun()) ||
          !manualCupStillTarget(original, cup, world, targets))
          return { ok: false, reason: "no_target", text: "계획을 세울 때 확인한 컵이 달라졌어요." };
      }
      if (d.source !== "speech" && isBeerAction(d.action) && !core.beer?.valid(d, world, p))
        return { ok: false, reason: "unknown_task", text: "현재 맥주를 도울 근거가 없어요." };
      const input = {
        decision: d, tasks: d.tasks ?? [...TASK_NAMES], plan: p, world, nowMs: now(), staleMs: core.act.staleMs, mode: ctx.mode?.() ?? "test", deviceSteps: deviceSteps(p),
        placed: core.tracker?.placed(), ...(seenSince !== undefined ? { seenSince } : {}),
      };
      const c = checkPlan(input);
      // 통과면 본 항목을 실어 실행 추적이 Agent Trace에 실행 전 검사 통과 줄을 낸다
      return c.ok ? { ...c, ...passedChecks(input) } : c;
    },
    staleMs: core.act.staleMs,
    state: {
      view: view,
      guardObject: (id, on) => worldInput(core, { kind: "guard", id, on, at_ms: now() }),
      // 지금 단계가 보는 물건(집기·놓기·들고 감): 집 상태 노드가 VLM 식별에 쓴다(/world/input focus)
      focusObject: (id, f) => worldInput(core, { kind: "focus", id, focus: f ?? null, at_ms: now() }),
      // 찾기가 겨눈 자리의 같은 무리 물건을 계획 대상으로 잇는다(/world/input link). 잇는지는 집 상태와 같은 규칙(canRelink)으로 지금 보기에서 바로 답한다
      linkObject: (from, to) => {
        const objects = view().objects;
        if (!canRelink(objects.find((o) => o.id === from), objects.find((o) => o.id === to))) return false;
        worldInput(core, { kind: "link", from, to, at_ms: now() });
        return true;
      },
      // 따르기 단계 동안 그 컵의 창(그 뒤 사진만, 다 이어진 값이 확인 값을 바꿈)
      contentsAction: (id, on) => worldInput(core, { kind: "contents", id, on, at_ms: now() }),
    },
    layout: {
      floor: () => plans.floor(), walking,
      // 컵이 놓이기 전 미리 만들 때 사람 곁 면을 다 쓰고 둘 자리로 본다(goal.ts useSpot)
      surfaces: core.surfaces,
      locate: placeAt,
      names: placeNames,
      // 계획이 끝나면 사용자 위치를 확인하고 이 집의 충전 자리(장면과 함께 읽은 dock.json)로 돌아간다
      dock: () => core.scene?.dock ?? null,
    },
    phone: {
      // 실제 폰 명령(src/contract/phone.ts). 폰 서버가 지금 명령을 기억해 새로 붙은 폰에도 보낸다. 명령 대상 자리는 배치(면이면 윗면 가운데)에서
      toPhone: (m) => {
        if (core.out.act) {
          const queued = emitRobotCommand(core.out.act, m);
          const plan = core.plans.current();
          if (queued && m.type === "command" && plan?.id === m.id) {
            const step = plan.steps.find(candidate => candidate.id === m.step);
            if (step) core.trace?.command(m, step);
          }
        }
      },
      // 판본이 맞는 실제 폰이 붙어 있는가: 폰이 필요한 계획만 그때 시작한다(폰 서버를 켜지 않았으면 늘 붙어 있다고 본다)
      ready: () => !core.phoneOn || core.phoneReady,
      recordedPickPrecedes:(plan,pick,go,carryAt,reachAt)=>core.phone?.recordedPickPrecedes(plan,pick,go,carryAt,reachAt) ?? false,
      // 실제 폰의 승인 대기와 폰 대화 사용(실행 추적이 그동안 사람을 움직이게 하지 않는다)
      approvalsWaiting: () => core.phoneOwner?.kind === "approval",
      talking: () => core.phoneOwner?.kind === "dialog",
    },
    brain: {
      // 말 부탁(request_task·묻기 답)으로 만든 판단은 판단 기록과 Agent Trace 줄로만 남긴다
      sentSeq: () => 0,
      onSpeech: (d) => {
        if (core.trace) traceDecision(core.trace, d, () => goalEdgeOf(core.tracker?.goal()));
        emit(decisionLog(d, now(), !!core.keepHeard));
      },
      onRefused: () => {},
      habit: () => null,
      nudge: () => core.out.goal?.push("/brain/nudge", { rev: core.goalMirror!.rev() ?? 0 }),
      // 지금 모드의 행동 목록(쓰는 중 지킴·내용물 보류가 볼 행동)
      tasks: () => [...TASK_NAMES],
    },
    goals: {
      meal: () => core.scene?.stations?.meal_watch ? core.goalFacts?.meal : null,
      reuse: (d, plan, rename) => {
        const task = taskOf(d.action);
        const world = view();
        if (interventionFor(d, world) === "defer_proactive") return { ok: false, error: "이번에는 먼저 돕지 않아요." };
        return task ? resubmit(plan, planCtx(d, task, world), rename) : { ok: false, error: "행동 목록에 없는 행동" };
      },
      view: () => core.goalMirror?.view() ?? view(),
      prepare: (d, signal, ahead) => core.goalPlans!.plan(d, signal, ahead),
      update: () => {
        const rev = core.mirror?.rev();
        if (rev != null && rev !== core.goalPulse) {
          core.goalPulse = rev;
          core.out.act?.push("/goal/update", { rev });
        }
      },
      publish: (g) => {
        core.checkingVisit = g.status === "checking" && g.meal && g.object && g.checking_ms != null && g.check_until_ms != null
          ? {id:g.id, since:g.checking_ms, until:g.check_until_ms, cup:g.object, surface:g.meal.surface} : null;
        core.trace?.goal(g);
        publishGoal(core, g);
        core.machines.sample(core);
      },
    },
    manager: {
      learning: () => core.ctx.learning(),
      offerSpeech: (d) => {
        core.speechOrder = d.id;
        core.out.act?.push("/manager/request", { kind: "speech", input: { decision: d, rev: core.mirror?.rev() ?? 0,
          check: checkDecision({ decision: d, tasks: d.tasks!, world: view(), nowMs: now(), placed: core.tracker?.placed() }),
          at_ms: now() } });
      },
      cancelSpeech: () => { core.out.act?.push("/manager/request", { kind: "cancel" }); },
    },
    observe: {
      // 멈춘 집기·놓기 단계는 보기 담당(관찰 모드 A)에 알린다
      stalled: (s) => core.looker?.stalled(s) ?? false,
      // 내용물 보류(src/act/robot/contents.ts): 가까이 보기는 보기 담당이 한 번에 하나
      lookContents: (h) => core.looker?.contents(h) ?? false,
      // 가까이 가서 보기: 위에서 비추기가 끝났는가(관찰 흐름), 위에서 비추는 동안 그 컵의 보기 지킴(World State)
      topReady: (id, sinceMs) => core.looks?.topReady(id, sinceMs) ?? false,
      // 찾기(src/act/robot/find.ts): 비추기가 끝났는가(가까이 보기와 같은 프레임 고르기), 실행 전 찾기의 신선도는 실행 전 검사의 낡음 기준
      spotReady: (at, sinceMs) => core.looks?.spotReady(at, sinceMs) ?? false,
    },
    events,
    appliances: {
      // 가전 도구 줄(src/server/home/device-trace.ts): TV 규칙 끄기는 「끄기 실행」으로 그 요청 활동에, 그 밖은 열린 계획 단계에
      run: tracedRun({ trace: () => core.trace, plans, kindOf: (id) => core.specOf.get(id)?.kind }, devices),
      // 손으로 켜는 단계가 위험 목록 가전인지(켜기 전에 묻는다)와 묻는 글의 가전 이름
      handDevices: () => deviceViews(signals),
    },
  });
  return emit;
}

/** 보기 담당(src/act/look.ts): 멈춘 단계(A)와 판단 전 보기(B)에 관찰 모드를 한 번에 하나 부르고 고른 도구를 실행한다. 관찰 흐름을 연 뒤 부른다. */
export function startLooker(core: HomeCore, emit: (event: BrainLog) => void): void {
  const { ctx, observer } = core;
  const observed = core.looks!;
  const tracking = core.tracker!;
  const now = () => core.nowMs();
  const lookScope = (objectId: string, refs?: TraceRefs) => {
    const goal = core.goal;
    return !refs?.plan_id && goal?.object === objectId && goal.status !== "dropped" && goal.status !== "used"
      ? { ...refs, goal_id: goal.id } : refs;
  };
  core.looker = new Looker({
    observer,
    closer: (spot, signal, sinceMs, refs) => observed.closer(spot, signal, sinceMs, lookScope(spot.id, refs)),
    topLook: (spot, sinceMs, signal, refs) => observed.topLook(spot, sinceMs, signal, lookScope(spot.id, refs)),
    traceContext: inTraceContext,
    frame: () => observed.latest(), world: () => liveDevices(core.view()!, core.signals),
    emit,
    // 판단 전 보기(B)는 대상이 없다: 각본에 없는 「관찰 방법 선택」·「근접 관찰」을 내지 않는다(시나리오 우선, 11-28 B1·B14). 멈춘 단계 보기(A)는 그대로
    targets: () => [], placed: () => tracking.placed(), clock: ctx.brain?.clock,
    onLook: (spot) => {
      // 컵 안을 보는 명령은 이미 화면에 있다. 같은 컵의 6초 알림이 다음 집기 명령을 가리지 않게 한다.
      if (core.command?.view === "above" && core.command.target?.id === spot.id) return;
      core.lookSay = { place: spot.label, atMs: Date.now() };
      core.speak();
    },
  });
}
