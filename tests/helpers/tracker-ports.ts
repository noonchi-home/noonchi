import { ExecutionTracker, type TrackerOptions } from "../../src/act/track/tracker.js";

/** 시험에서 바꿀 입력만 골라 실제 실행 노드의 포트에 연결한다. */
export type TrackerFixture = Omit<TrackerOptions, "state" | "layout" | "phone" | "brain" | "goals" | "manager" | "observe" | "events" | "appliances"> & {
  discardLeftover?: () => boolean;
  rememberLeftover?: (allow:boolean) => void;
  world: TrackerOptions["state"]["view"];
  guardObject?: TrackerOptions["state"]["guardObject"];
  focusObject?: TrackerOptions["state"]["focusObject"];
  linkObject?: TrackerOptions["state"]["linkObject"];
  contentsAction?: TrackerOptions["state"]["contentsAction"];
  floor: TrackerOptions["layout"]["floor"];
  walking?: TrackerOptions["layout"]["walking"];
  locate?: TrackerOptions["layout"]["locate"];
  dock?: TrackerOptions["layout"]["dock"];
  batteryLow?: TrackerOptions["layout"]["batteryLow"];
  surfaces?: TrackerOptions["layout"]["surfaces"];
  names?: TrackerOptions["layout"]["names"];
  toPhone: TrackerOptions["phone"]["toPhone"];
  phoneReady?: TrackerOptions["phone"]["ready"];
  recordedPickPrecedes?: TrackerOptions["phone"]["recordedPickPrecedes"];
  sayAloud?: TrackerOptions["phone"]["sayAloud"];
  approvalsWaiting?: TrackerOptions["phone"]["approvalsWaiting"];
  talking?: TrackerOptions["phone"]["talking"];
  sentSeq?: TrackerOptions["brain"]["sentSeq"];
  onSpeech?: TrackerOptions["brain"]["onSpeech"];
  onRefused?: TrackerOptions["brain"]["onRefused"];
  habit?: TrackerOptions["brain"]["habit"];
  nudge?: TrackerOptions["brain"]["nudge"];
  tasks?: TrackerOptions["brain"]["tasks"];
  meal?: TrackerOptions["goals"]["meal"];
  onGoal?: TrackerOptions["goals"]["publish"];
  goalWorld?: TrackerOptions["goals"]["view"];
  prepareGoal?: TrackerOptions["goals"]["prepare"];
  reuse?: TrackerOptions["goals"]["reuse"];
  goalUpdate?: TrackerOptions["goals"]["update"];
  offerSpeech?: TrackerOptions["manager"]["offerSpeech"];
  cancelSpeech?: TrackerOptions["manager"]["cancelSpeech"];
  learning?: TrackerOptions["manager"]["learning"];
  strayed?: TrackerOptions["observe"]["strayed"];
  stalled?: TrackerOptions["observe"]["stalled"];
  lookContents?: TrackerOptions["observe"]["lookContents"];
  topReady?: TrackerOptions["observe"]["topReady"];
  spotReady?: TrackerOptions["observe"]["spotReady"];
  log?: TrackerOptions["events"]["log"];
  emit: TrackerOptions["events"]["emit"];
  thought?: TrackerOptions["events"]["thought"];
  help?: TrackerOptions["events"]["help"];
  handDevices?: TrackerOptions["appliances"]["handDevices"];
  devices?: TrackerOptions["appliances"]["run"];
};

export function testTracker(options: TrackerFixture): ExecutionTracker {
  const {
    discardLeftover, rememberLeftover,
    world, guardObject, focusObject, linkObject, contentsAction,
    floor, walking, locate, dock, batteryLow, surfaces, names,
    toPhone, phoneReady, recordedPickPrecedes, sayAloud, approvalsWaiting, talking,
    sentSeq, onSpeech, onRefused, habit, nudge, tasks,
    meal, onGoal, goalWorld, prepareGoal, reuse, goalUpdate,
    offerSpeech, cancelSpeech, learning,
    strayed, stalled, lookContents, topReady, spotReady,
    log, emit, thought, help,
    handDevices, devices,
    ...optionsOnly
  } = options;
  return new ExecutionTracker({
    ...optionsOnly,
    cupAnswers: {discardLeftover, rememberLeftover},
    state: { view: world, guardObject, focusObject, linkObject, contentsAction },
    layout: { floor, walking, locate, dock, batteryLow, surfaces, names },
    phone: { toPhone, ready: phoneReady, recordedPickPrecedes, sayAloud, approvalsWaiting, talking },
    brain: { sentSeq, onSpeech, onRefused, habit, nudge, tasks },
    goals: { meal, publish: onGoal, view: goalWorld, prepare: prepareGoal, reuse, update: goalUpdate },
    manager: { offerSpeech, cancelSpeech, learning },
    observe: { strayed, stalled, lookContents, topReady, spotReady },
    events: { log, emit, thought, help },
    appliances: { handDevices, run: devices },
  });
}
