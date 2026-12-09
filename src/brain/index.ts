// FSM 판단·야간 반성의 LLM 연결(src/brain/llm/)·기록·반성(구현명세서 6.12·6.13)
// 다른 도메인은 이 입구로만 가져온다.
export { decisionWorld, goalEdgeOf, traceDecision } from "./decide.js";
export { TEMP_STATE, type FsmMemory, type DecisionMemory, edgeLearned, isoWithOffset, seedTrigger } from "./decision.js";
export { PersonLane, stateOfWorld } from "./person.js";
export { type GoalPick, goalAhead } from "./goal.js";
export { habitView } from "./habit.js";
export { openRuntimeHistory, withRuntimeHistory, type RuntimeHistory } from "./history/runtime.js";
export { HISTORY_KINDS, HISTORY_SPECS, HistoryDb, savedChanges, addDays, calendarDay, dayWindow, historyTzMinutes, type DaySkip, type HistoryKind, type StoredPhoto } from "./history/db.js";
export { policyFor, type HabitContext, type Intervention, type InterventionPreference } from "./history/intervention.js";
export { learnBeerRules, matchesBeerRule, type BeerEvent, type BeerRule } from "./history/beer-rules.js";
export { CUP_LEAVE_ON, CUP_NEXT_ON, cupChecks, cupRuleOf, withCupRule, type CupRule } from "./history/cup-rules.js";
export { DAY_TEXT, FEEDBACK_TEXT, LEARNING_TEXT, MODE_TEXT, PHOTO_TEXT, REFLECT_TEXT } from "./history/labels.js";
export { publicReflection } from "./history/reflection-wire.js";
export { reflectionDetail } from "./history/reflection-detail.js";
export { type DeviceNote, attachRecorder, deviceRecorder, recordBrainLog, recordPlan, recordFeedback, topic } from "./history/recorder.js";
export { memoryForDay, previewDayMemory } from "./history/reflect.js";
export { datasetWriter, loadRetention, queueExpiredPhotos, removeQueuedPhotoFiles, sweep } from "./history/retention.js";
export { daySummary, isDay } from "./history/summary.js";
export { FsmLlm, fsmLlmSettings } from "./llm/index.js";
export { type ThoughtFeed, decisionLines, lastStoredThoughts, storeThought, thoughtFeed } from "./thought.js";

export { BrainPlans, dailyMemory, planningRoutes, type MakePlan } from "./node.js";
export { decisionLog } from "./decide.js";
export { findRoutines, minuteOfDay, routineAllows, routineEdge, withRoutines, ROUTINE_WINDOW_MIN, STUDY_STATE, type HelpRoutine } from "./history/routines.js";
export { readDayMemory } from "./history/reflect.js";
export { ManualLearning, StaleManualCursor, UserFsmVersions, type UserFsmVersion } from "./manual/store.js";
export { reflectUserFsm } from "./manual/reflection.js";
export { UserFsmAct, type FsmJudgment, type PlacedSurface } from "./userfsm/exec.js";
export { ApplianceTriggers, PICK_LISTS, startUserFsmNode, UserFsmJudge } from "./userfsm/node.js";
export { JudgmentFiles, judgmentKey } from "./userfsm/recorded.js";
export { TIMEOUT, WATCHING_DONE, type UserFsm } from "./userfsm/fsm.js";
export { WATCHING_TV } from "./userfsm/labels.js";
export { SOFA_DEPARTURE, tvVacancyState } from "./userfsm/tv-vacancy-policy.js";
export { ALIGN } from "./userfsm/run.js";
