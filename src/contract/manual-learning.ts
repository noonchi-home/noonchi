export type ManualSignal =
  | "watching" | "viewer_left" | "viewing_area_empty" | "viewer_present" | "tv_on" | "tv_off"
  | "drinking" | "cup_left" | "cup_on_table" | "cup_carried" | "cup_carried_by_resident" | "cup_reused" | "cup_missing_on_return" | "cup_in_sink"
  | "cup_empty" | "cup_contains_drink" | "cup_contents_unknown" | "drink_finished" | "timeout";
export type ManualAction = "observe" | "wait" | "consider_tv_off" | "consider_cup_cleanup" | "start_timer" | "stop_timer";
export type ManualState = "watching" | "watch_ended" | "drinking" | "drink_ended";

/** A stable source plus media offset identifies the original observation across replays. */
export interface ManualEvidence {
  ref: string;
  offsetMs: number;
  medium: "phone" | "device" | "video" | "external" | "simulated" | "clock";
  footage?: {fromFrame:number; frame:number; fromPtsMs:number; ptsMs:number; actorId:string|null; detail:string; profile:string};
}
export type CameraInput =
  | { source: "camera"; evidence: ManualEvidence & { medium: "phone" } }
  | { source: "video"; evidence: (ManualEvidence & { medium: "video" }) | null };
export interface ManualObservation {
  atMs: number;
  scene: string;
  actor: "resident" | "performer" | "agent" | "device" | "unknown";
  signal: ManualSignal;
  /** The same physical cup or TV retains its identifier across observations. */
  target: string;
  evidence: ManualEvidence;
  /** Required for timeout. Matches the timer that originally fired. */
  timerId?: string;
}
export interface ManualEdge { from: ManualState; to: ManualState; signals: ManualSignal[]; action: ManualAction; delayMs?: number }
export interface ManualFsm { states: ManualState[]; edges: ManualEdge[] }
export interface ManualPolicy {
  context: "cup_left_on_table";
  compare: ["contents", "next_activity"];
  priority: ("inspect_cup" | "observe_next")[];
  reconsiderOn: ManualSignal[];
}
export interface ManualVersions { fsm: number; policy: number }
export interface ManualDecision {
  action: "observe_next" | "inspect_cup" | "ask_resident" | "carry_cup" | "turn_off" | "wait";
  reason: string;
  target: string | null;
  /** Stable choice ID for a single command. Its presence does not acknowledge execution. */
  id: string;
}
export interface ManualRuntime {
  current: ManualState | null;
  timer: { id: string; target: string; dueMs: number; state: ManualState } | null;
  cup: { id: string; episode: string; scene?: string; onTable: boolean; contents: "unknown" | "empty" | "drink"; left: boolean; leftEvidence?: string; nextKnown: boolean; pending: boolean; sent: boolean;
    /** 이 사용 회차에서 컵 안 확인을 골랐다. performerHeld: 확인 중에 시연자가 그 컵을 들었다(떠난 컵으로 남는다).
     *  prepare: 자리 떠남 화살표를 탄 떠남 관찰(leftEvidence와 같은 키). 그때 컵 치우기 계획을 미리 만들고, cup.left가 풀리면 지운다(사용자 결정 12-02, 기획서 #15·3.3). */
    inspecting?: true; performerHeld?: true; prepare?: string } | null;
  tv: { id: string; power: "unknown" | "on" | "off"; viewers: "unknown" | "present" | "empty"; left: boolean; sent: boolean; pendingWatchFrame?: string } | null;
  decision: ManualDecision | null;
}
export interface ManualScores { earlyCleanup: number; missedHelp: number; unnecessaryMoves: number; unnecessaryQuestions: number; duplicates: number }
export interface ManualComparison {
  fsm: "before" | "candidate"; policy: "before" | "candidate"; scores: ManualScores;
  unrecognizedPersonalCleanup: number; servedEvidence: string[];
  missedResidentOutcomes?: string[];
}
export type ManualReceipt =
  | { kind: "phone_command"; planId: string; step: string; text: string }
  | { kind: "phone_response"; planId: string; step: string; choice: string; via: "voice" | "button" }
  | { kind: "execution"; planId: string; state: import("./events.js").ExecState; text: string };
export interface ManualReflection {
  before: ManualVersions; after: ManualVersions; evidence: string[];
  reason: string[]; comparisons: ManualComparison[]; independentValidation: boolean;
  evaluation: "offline_replay"; executionEntries: number[]; reviewedEvidence: string[];
}
export interface ManualEntry {
  seq: number; atMs: number; versions: ManualVersions; runtime: ManualRuntime;
  /** Local device/phone adapter supplied this observation during the live session. */
  live?: true;
  /** Isolated playback socket which supplied this observation. */
  videoRun?: string;
  /** First or last decoded video frame, used only to clock a passive archive replay. */
  replayBoundary?: { edge: "first" | "last"; scene: string; frame: number; evidence: ManualEvidence & {medium:"video"} };
  observation?: ManualObservation; reflection?: ManualReflection; restore?: ManualVersions;
  receipt?: ManualReceipt & { selection?: {seq:number; versions:ManualVersions} };
}
export interface ManualSnapshot {
  session: string; home: string; seq: number; versions: ManualVersions; fsm: ManualFsm; policy: ManualPolicy;
  catalog: { states: readonly ManualState[]; signals: readonly ManualSignal[]; actions: readonly ManualAction[] };
  runtime: ManualRuntime; entries: ManualEntry[];
}
