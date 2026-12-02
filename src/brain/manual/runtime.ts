import type { ManualDecision, ManualFsm, ManualObservation, ManualPolicy, ManualRuntime, ManualState } from "../../contract/manual-learning.js";
import { MANUAL_ACTIONS, MANUAL_SIGNALS, MANUAL_STATES } from "../../shared/manual-learning.js";

export const emptyFsm = (): ManualFsm => ({ states: [], edges: [] });
export const basePolicy = (): ManualPolicy => ({ context: "cup_left_on_table", compare: ["contents", "next_activity"],
  priority: ["inspect_cup", "observe_next"], reconsiderOn: ["cup_on_table", "cup_empty", "cup_contains_drink", "cup_reused", "watching", "drink_finished", "timeout"] });
export const idle = (): ManualRuntime => ({ current: null, timer: null, cup: null, tv: null, decision: null });
export const sourceKey = (o: ManualObservation): string => JSON.stringify([o.evidence.ref, o.evidence.offsetMs, o.target, o.signal]);
export const recordingRef = (o: ManualObservation): string | null =>
  o.evidence.medium === "video" || o.evidence.medium === "external" ? o.evidence.ref : null;

export function validateManualFsm(fsm: ManualFsm): void {
  const states = new Set(fsm.states);
  if (states.size !== fsm.states.length || fsm.states.some(s => !MANUAL_STATES.includes(s))
    || states.has("watching") !== states.has("watch_ended") || states.has("drinking") !== states.has("drink_ended")) throw new Error("활동 상태 쌍이 맞지 않습니다.");
  const triggers = new Set<string>();
  for (const edge of fsm.edges) {
    if (!states.has(edge.from) || !states.has(edge.to) || !MANUAL_ACTIONS.includes(edge.action) || !edge.signals.length) throw new Error("허용되지 않은 활동 전이입니다.");
    if (edge.action === "start_timer" && (!Number.isSafeInteger(edge.delayMs) || (edge.delayMs ?? 0) <= 0)) throw new Error("대기 시간이 필요합니다.");
    for (const signal of edge.signals) {
      const key = edge.from + ":" + signal;
      if (!MANUAL_SIGNALS.includes(signal) || triggers.has(key)) throw new Error("같은 상태와 신호에 화살표가 겹칩니다.");
      triggers.add(key);
    }
  }
}

/** Used both by the online decision node and by the side-effect-free candidate evaluator. */
export function advance(previous: ManualRuntime, fsm: ManualFsm, policy: ManualPolicy, o: ManualObservation, execution: boolean | string = false): ManualRuntime {
  const r = structuredClone(previous);
  const evidenceId = sourceKey(o);
  const select = (action: ManualDecision["action"], reason: string, target: string | null = o.target, id = evidenceId) => {
    r.decision = { action, reason, target, id: JSON.stringify([id, action]) };
  };
  if (["watching", "viewer_left", "drinking", "cup_left", "cup_reused", "cup_carried_by_resident", "drink_finished"].includes(o.signal) && o.actor !== "resident") {
    select("wait", "사용자 본인의 활동인지 미확인");
    return r;
  }
  if (o.signal === "timeout" && (!r.timer || r.timer.id !== o.timerId || r.timer.target !== o.target || r.timer.dueMs > o.atMs)) {
    select("wait", "이미 취소됐거나 현재 시점과 맞지 않는 타이머");
    return r;
  }
  if (o.signal === "timeout") r.timer = null;
  const repeatedDeparture = (o.signal === "cup_left" && r.cup?.id === o.target && r.cup.left)
    || (o.signal === "viewer_left" && r.tv?.id === o.target && r.tv.left);
  const changeState = (to: ManualState) => {
    if (r.current !== to) r.timer = null;
    r.current = to;
  };
  let confirmedWatch = false;
  if (["tv_on", "tv_off", "watching", "viewer_left", "viewing_area_empty", "viewer_present"].some(s => s === o.signal)) {
    if (!r.tv || r.tv.id !== o.target) r.tv = { id: o.target, power: "unknown", viewers: "unknown", left: false, sent: false };
    // The vision and device nodes may publish the two observations of one capture in either order.
    const frame = o.evidence.medium === "video" || o.evidence.medium === "phone"
      ? JSON.stringify([execution, o.scene, o.evidence.medium, o.evidence.ref, o.evidence.offsetMs]) : undefined;
    confirmedWatch = o.signal === "tv_on" && frame !== undefined && r.tv.pendingWatchFrame === frame;
    if (o.signal === "watching" && r.tv.power !== "on" && frame !== undefined) r.tv.pendingWatchFrame = frame;
    else delete r.tv.pendingWatchFrame;
    if (o.signal === "tv_on") r.tv.power = "on";
    if (o.signal === "tv_off") { r.tv.power = "off"; r.tv.sent = false; }
    if (o.signal === "watching") { r.tv.viewers = "present"; r.tv.left = false; r.tv.sent = false; }
    if (o.signal === "viewer_present") r.tv.viewers = "present";
    if (o.signal === "viewer_left" && !repeatedDeparture) { r.tv.left = true; r.tv.viewers = "unknown"; }
    if (o.signal === "viewing_area_empty") r.tv.viewers = "empty";
  }
  if (o.signal === "drinking" && (!r.cup || r.cup.id !== o.target || r.cup.sent || r.cup.scene !== o.scene)) {
    if (r.cup && r.timer?.target === r.cup.id) r.timer = null;
    r.cup = { id: o.target, episode: evidenceId, scene: o.scene, contents: "unknown", onTable: false, left: false, nextKnown: false, pending: false, sent: false };
  }
  const cup = r.cup;
  if (cup?.id === o.target) {
    if (o.signal === "cup_on_table") { cup.onTable = true; delete cup.performerHeld; }
    if (o.signal === "cup_empty") cup.contents = "empty";
    if (o.signal === "cup_contains_drink") cup.contents = "drink";
    if (o.signal === "cup_contents_unknown") cup.contents = "unknown";
    if (o.signal === "cup_left" && !cup.left) { cup.left = true; cup.leftEvidence = evidenceId; }
    // 컵 안 확인 중에 시연자가 그 컵을 먼저 들면 떠난 컵으로 남긴다: 손에서 본 내용물 확정으로 다음 판단(운반·묻기)을 이어 간다
    // (11-28 사용자 결정 「시연자가 먼저 움직여도 시나리오 단계는 막지 않는다」를 확인 계획에도, 12-02 control)
    if (o.signal === "cup_carried" && o.actor === "performer" && cup.inspecting && cup.left && cup.pending && !cup.sent) {
      cup.onTable = false; cup.performerHeld = true;
    } else if (o.signal === "cup_carried_by_resident" || o.signal === "cup_carried") {
      cup.onTable = false; cup.left = false; cup.pending = false;
      delete cup.leftEvidence; delete cup.prepare;
      if (r.timer?.target === cup.id) r.timer = null;
    }
    if (o.signal === "cup_in_sink") { cup.onTable = false; cup.pending = false; cup.sent = true; }
    if (o.signal === "cup_reused" || (o.signal === "drinking" && cup.left)) {
      const newUse = cup.left || cup.sent;
      cup.left = false; delete cup.leftEvidence; delete cup.prepare; cup.pending = false; cup.sent = false; cup.nextKnown = false; cup.contents = "unknown";
      delete cup.inspecting; delete cup.performerHeld;
      if (newUse) cup.episode = evidenceId;
      if (r.timer?.target === o.target) r.timer = null;
    }
  }
  const watching = (o.signal === "watching" || confirmedWatch) && r.tv?.power === "on";
  if (watching && cup?.left) cup.nextKnown = true;
  if (o.signal === "drink_finished" && cup?.id === o.target && cup.left) cup.nextKnown = true;

  const isCupSignal = o.signal.startsWith("cup_") || o.signal === "drink_finished";
  const validTarget = (!isCupSignal || cup?.id === o.target) && (o.signal !== "watching" || watching)
    && ((o.signal !== "cup_in_sink" && o.signal !== "cup_carried") || o.actor === "resident")
    && (o.signal !== "viewing_area_empty" || (r.tv?.left && r.tv.viewers === "empty"));
  const edge = validTarget ? fsm.edges.find(e => e.from === r.current && e.signals.includes(confirmedWatch ? "watching" : o.signal)) : undefined;
  if (edge) {
    changeState(edge.to);
    // 자리 떠남 화살표를 탄 처음 떠남: 화살표 행동과 상관없이 그 컵의 컵 치우기 계획을 미리 만든다(사용자 결정 12-02, 기획서 #15·3.3)
    if (o.signal === "cup_left" && cup?.left && cup.leftEvidence === evidenceId) cup.prepare = evidenceId;
    if (edge.action === "start_timer" && !r.timer && !repeatedDeparture) r.timer = { target: o.target, id: evidenceId, state: edge.to, dueMs: o.atMs + edge.delayMs! };
    if (edge.action === "stop_timer" || o.signal === "timeout") r.timer = null;
    if (edge.action === "consider_cup_cleanup" && cup?.left) cup.pending = true;
    if (edge.action === "consider_tv_off" && r.tv?.power === "on" && r.tv.left && r.tv.viewers === "empty" && !r.tv.sent) {
      r.tv.sent = true;
      select("turn_off", "시청 종료, 빈 시청 자리와 켜진 TV 확인");
      return r;
    }
  } else if (watching && fsm.states.includes("watching")) changeState("watching");
  else if ((o.signal === "drinking" || (o.signal === "cup_reused" && cup?.id === o.target)) && o.actor === "resident" && fsm.states.includes("drinking")) changeState("drinking");
  const considersLeftCup = fsm.edges.some(e => e.from === "drinking" && e.signals.includes("cup_left"));
  if (cup?.left && cup.nextKnown && considersLeftCup) cup.pending = true;
  if (cup?.left && !cup.sent && (cup.pending || considersLeftCup)
    && (o.signal === "cup_left" || policy.reconsiderOn.includes(o.signal))) {
    if (!cup.onTable && !cup.performerHeld) select("observe_next", "원래 컵이 식탁에 남았는지 확인", cup.id);
    else if (!cup.pending && !cup.nextKnown && (policy.priority[0] === "observe_next" || cup.contents !== "unknown")) {
      select("observe_next", "사용 종료 미확정 · 다음 활동 관찰", cup.id);
    } else if (cup.contents === "unknown") {
      select("inspect_cup", "컵 내용물 미확인", cup.id, cup.episode);
      cup.inspecting = true;
    }
    else if (!cup.pending) select("observe_next", "사용 종료 미확정 · 다음 활동 관찰", cup.id);
    else if (cup.contents === "drink") select("ask_resident", "남은 음료 처리 의사 확인", cup.id, cup.episode);
    else {
      select("carry_cup", "원래 컵이 식탁에 남고 비었음을 확인", cup.id, cup.episode);
      cup.sent = true;
    }
    return r;
  }
  select("wait", o.signal === "cup_reused" ? "같은 컵을 다시 사용함" : "새 실행 근거 대기");
  return r;
}
