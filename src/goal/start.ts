// start.ts — 목표 노드. World State 구독 노드(startWorldMirror, 이름 "goal")로 /world/state를 받고, 그 가장 새 World State로 목표 판단을 돌린다.
// 250ms 타이머와 새 rev마다: 조건 사실(GoalTriggers) → TV 규칙(TvWatch) → 사용자 찾기(RoomWatch) → 도움 습관 시각(HabitWatch) → afterTick(목표 갱신).
// 같은 rev에 새 집 사진(새 VLM 답)만 오면 끄고 켤 TV가 있을 때 조건 사실과 TV 규칙만 돈다(TV 끄기 5초). 새 사진마다 전부 돌리면
// 같은 상태를 받는 대시보드 world 발행이 늦는다(tests/latency-world.test.ts p95 26~60ms). 요청은 /goal/intent로 낸다.
// 서버(src/server/home/observe.ts)와 시험 재생(tests/helpers/scenario1-replay.ts)이 이 함수 하나를 쓴다.
import type { Body, Bus, BusNode, Clock, Outbox } from "../bus/index.js";
import type { StationMap } from "../contract/stations.js";
import { startWorldMirror, type WorldMirror } from "../world/index.js";
import { goalRoutes } from "./node.js";
import { RoomWatch, cupCarried, type CheckingVisit } from "./room-watch.js";
import type { GoalTriggers, TriggerFacts } from "./triggers.js";
import { TvWatch, viewerAt, type TvOfferNote } from "./tv-watch.js";
import { manualViewer, PicturedViewingPosition, TvEvidencePublisher } from "./tv-evidence.js";
import { HabitWatch } from "./habit-watch.js";
import { TvHabitWatch } from "./tv-habit.js";
import type { TvHabitEvent } from "../contract/tv-habit.js";
import type { WorldView } from "../contract/world.js";
import type { HelpRoutine } from "../brain/index.js";

type AfterRev = Parameters<NonNullable<Parameters<typeof startWorldMirror>[0]["routes"]>>[1];

export interface GoalNode { mirror: WorldMirror; out: Outbox; rooms: RoomWatch; tv: TvWatch; habits: HabitWatch; picturedViewer:PicturedViewingPosition }

/** 목표 노드를 준비한다(구독까지, 시작은 띄우는 곳이 모든 노드를 준비한 뒤). */
export async function startGoalNode(o: {
  bus: Bus; epoch: { boot: string; home: string }; clock: Clock; log?: (s: string) => void;
  triggers: GoalTriggers;
  /** 방 사이 문(사용자 찾기 자리 고르기). */
  portals: ConstructorParameters<typeof RoomWatch>[1];
  map: () => StationMap | null;
  /** 끄고 켤 수 있는 TV(시청 전원 종류) 기기 id들. */
  viewers: () => readonly string[];
  /** 지금 확인 중인 목표의 사용자 찾기 창과 그 컵·면. 없으면 null. */
  checking: () => (CheckingVisit & { cup: string; surface: string }) | null;
  closed?: () => boolean;
  /** 새로 매긴 조건 사실(실행 추적·TV 허락이 읽는다). */
  onFacts?: (facts: TriggerFacts, view: WorldView) => void;
  /** 250ms 타이머·새 rev 판단의 끝(목표 갱신). */
  afterTick?: () => void;
  /** 목표 노드에 더 붙일 구독. */
  routes?: (node: BusNode, afterRev: AfterRev, out: Outbox) => void;
  /** 지금 기억에 든 도움 습관(src/brain/history/routines.ts). 시각이 되면 그 자리로 확인하러 간다(HabitWatch). 없으면 빈 목록. */
  routines?: () => readonly HelpRoutine[];
  /** 집 시간대(분, 습관 시각). 기본 540. */
  offsetMinutes?: number;
  /** ms → 시스템 날짜(HistoryDb.dayOf): 습관 방문 「하루 한 번」의 하루. */
  dayOf: (ms: number) => string;
  /** 관찰 학습 중인가(src/server/learning.ts). 참이면 TV 규칙이 끄기·켜기를 내지 않고 습관 방문을 하지 않는다. 관찰 방문(RoomWatch)은 그대로. */
  learning: () => boolean;
  learnedTvOff?: () => boolean;
  manualLearning?: () => boolean;
  manualCameraSource?: (capturedAt: number) => string | undefined;
  cameraScreenOffAt?: (change:Body<"/device/changes">) => number | undefined;
  cameraScreenOnAt?: (change:Body<"/device/changes">) => number | undefined;
  /** TV 규칙이 끄기 요청을 낸 근거(Agent Trace TV 규칙 줄, src/server/home/trace.ts tvOffer). */
  onTvOffer: (n: TvOfferNote) => void;
  onTvEvidence?: (e: Body<"/goal/tv_evidence">) => void;
  /** 이 집 id(TV 시청 종료 사건). */
  home: string;
  /** TV 시청 종료(시나리오 2 학습, src/goal/tv-habit.ts): 그때의 World State와 함께. 관찰 학습과 상관없이 낸다. */
  onTvHabit: (e: TvHabitEvent, view: WorldView) => void;
}): Promise<GoalNode> {
  let out: Outbox | null = null, mirror: WorldMirror | null = null;
  let evaluateGoals: (() => void) | null = null, evaluateTv: (() => void) | null = null;
  const rooms = new RoomWatch((intent) => out?.push("/goal/intent", intent), o.portals);
  const tv = new TvWatch((intent) => out?.push("/goal/intent", intent),
    { held: () => !!o.manualLearning?.() || o.learning(), offHeld: o.learnedTvOff, note: o.onTvOffer });
  const tvEvidence = new TvEvidencePublisher(e => {
    if (out?.push("/goal/tv_evidence", e)) o.onTvEvidence?.(e);
  });
  const picturedViewer=new PicturedViewingPosition();
  const habits = new HabitWatch((intent) => out?.push("/goal/intent", intent));
  let habitView: WorldView | null = null;
  const tvHabit = new TvHabitWatch(o.home, (e) => { if (habitView) o.onTvHabit(e, habitView); });
  mirror = await startWorldMirror({
    bus: o.bus, epoch: o.epoch, name: "goal", clock: o.clock, log: o.log,
    onView: () => evaluateGoals?.(),
    onPhoto: () => { if (tv.armed() || o.manualLearning?.()) evaluateTv?.(); },
    routes: (node, afterRev) => {
      const goalOut = out = goalRoutes(node, o.clock, o.triggers, rooms, tv, habits, change=>{
        if (!o.manualLearning?.() || !o.viewers().includes(change.id)) return;
        const at=o.cameraScreenOffAt?.(change);
        const source=at===undefined ? undefined : o.manualCameraSource?.(at);
        if (at!==undefined && source) tvEvidence.screenOff(change.id,at,source);
        const on=o.cameraScreenOnAt?.(change);
        const onSource=on===undefined ? undefined : o.manualCameraSource?.(on);
        if (on!==undefined && onSource) tvEvidence.screenOn(change.id,on,onSource);
      });
      node.on("/world/tv_watching", e => {
        if (!o.manualLearning?.() || !o.viewers().includes(e.device_id)) return;
        const source=o.manualCameraSource?.(e.observed_ms);
        if (source) picturedViewer.watching(e.device_id,e.observed_ms,source);
        tvEvidence.sample(e.device_id, "watching", e.observed_ms, null, e.rev, source);
      });
      node.on("/world/viewing_position", e=>{
        if (!o.manualLearning?.() || !o.viewers().includes(e.device)) return;
        const source=o.manualCameraSource?.(e.observed_ms);
        if (!source) return;
        const since=picturedViewer.sample(e,source);
        if (since!==null) tvEvidence.sample(e.device,"viewing_area_empty",e.observed_ms,since,e.rev,source);
        else if (e.reading==="other_person_present" || e.reading==="watching")
          tvEvidence.sample(e.device,"viewer_present",e.observed_ms,null,e.rev,source);
      });
      o.routes?.(node, afterRev, goalOut);
      // 조건 사실을 새로 매기고 TV 규칙을 돌린다. 새 집 사진마다는 이것만 돈다(사용자 찾기·목표 갱신은 250ms 타이머와 새 rev에)
      const facts = () => {
        const view = mirror?.view(), rev = mirror?.rev();
        if (o.closed?.() || !view || rev == null) return null;
        const map = o.map(), now = o.clock.now();
        const goalFacts = o.triggers.evaluateTriggers(view, rev, map, now);
        o.onFacts?.(goalFacts, view);
        habitView = view;
        for (const id of o.viewers()) {
          const evidence = viewerAt(goalFacts, id, now);
          tv.tick(id, evidence, rev, now);
          if (o.manualLearning?.()) {
            const v = manualViewer(evidence, view.household_photo, now, goalFacts.photoValidUntil, id);
            const observed = v === "viewing_area_empty" ? evidence.photo : view.household_photo?.at_ms ?? null;
            if (v && observed !== null) tvEvidence.sample(id, v, observed, evidence.since, rev, o.manualCameraSource?.(observed));
          }
          // TV 시청 종료: 그 TV의 지금 전원(World State 가전 상태 낱말 on·off)
          const state = view.devices.find((d) => d.id === id)?.state ?? [];
          tvHabit.tick(id, state.includes("on") ? "on" : state.includes("off") ? "off" : null, evidence, now);
        }
        return { view, rev, map, now, goalFacts };
      };
      evaluateTv = () => { facts(); };
      node.every(250, evaluateGoals = () => {
        const f = facts();
        if (!f) return;
        const { view, rev, map, now, goalFacts } = f;
        const checking = o.checking();
        const cup = checking && view.objects.find((x) => x.id === checking.cup);
        rooms.tick({ now, rev, map, facts: goalFacts, checking,
          personSeen: view.person.visible || !!(checking && view.household_photo?.proof &&
            view.household_photo.at_ms >= checking.since && view.household_photo.proof.person_count > 0),
          cupSeen: !!(checking && cup?.status === "present" && cup.surface === checking.surface &&
            cup.last_seen_ms >= checking.since && !cup.carried && cup.facts.place?.certainty === "confirmed" && cup.facts.place.value !== "in_hand"),
          cupCarried: cupCarried(view.person, goalFacts.meal, view.objects, now) });
        // 배운 도움 습관의 시각이면 확인하러 간다(확인 중인 목표·실행 중이면 미룬다)
        habits.tick({ now, rev, map, routines: o.routines?.() ?? [], offsetMinutes: o.offsetMinutes ?? 540, busy: rooms.isBusy() || !!checking || o.learning() || !!o.manualLearning?.(), dayOf: o.dayOf });
        o.afterTick?.();
      });
    },
  });
  return { mirror, out: out!, rooms, tv, habits, picturedViewer };
}
