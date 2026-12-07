// 영상 다시 돌리기: 하루치 입력(카메라 키워드 글 + 가전 트리거)을 시각 순서로 넣어 낮을 돌리고, 밤에 FSM을 만든다. 여러 날이면 이어서 돈다.
// 실제 로봇·World State와는 아직 잇지 않았다(6단계). keyword 쪽 판단 글(KeywordGraph) 결과를 파일로 받아 쓴다. lang: 지시문 말(ko·en).
import type { SofaViewingObservation } from "../../contract/userfsm.js";
import type { FsmLlm } from "../llm/index.js";
import type { Lang, Lists, UserFsm } from "./fsm.js";
import { buildFsm, type Built } from "./night.js";
import { TriggerPicker, type CameraTrigger, type Picked } from "./pick.js";
import { UserFsmRunner, type CameraResult, type Happened } from "./run.js";
import { SOFA_WATCH } from "./labels.js";

/** 하루치 입력 한 줄: 카메라 키워드 글(2초마다) 또는 가전 트리거. t는 밀리초. */
export type DayInput =
  | { t: number; text: string; sofa_viewing?: Omit<SofaViewingObservation, "t"> }
  | { t: number; appliance: string; device_id?: string };
export interface ReplayLists { states: string[]; cameraTriggers: CameraTrigger[]; applianceTriggers: string[]; actions: string[] }
export interface DayResult { picked: (Picked & { text: string })[]; happened: Happened[]; night: Built }

export const fsmLists = (l: ReplayLists): Lists => ({ states: l.states, signals: [...l.cameraTriggers.map((x) => x.name), ...l.applianceTriggers, SOFA_WATCH], actions: l.actions });

/** 하루를 돌리고 밤에 FSM을 만든다. */
export async function replayDay(llm: Pick<FsmLlm, "complete">, lists: ReplayLists, fsm: UserFsm, inputs: readonly DayInput[], o: { offsetMinutes?: number; lang?: Lang } = {}): Promise<DayResult> {
  const runner = new UserFsmRunner(fsm);
  const picker = new TriggerPicker(llm, { states: lists.states, triggers: lists.cameraTriggers }, o);
  const picked: DayResult["picked"] = [];
  const happened: Happened[] = [];
  const day: CameraResult[] = [];
  const ordered = [...inputs].sort((a, b) => a.t - b.t);
  for (const x of ordered) {
    if ("appliance" in x) {
      runner.appliance({ t: x.t, trigger: x.appliance, deviceId: x.device_id });
      day.push({ t: x.t, trigger: x.appliance });
      continue;
    }
    const p = await picker.pick(x.text, x.t, runner.fromStates(), fsm);
    picked.push({ ...p, text: x.text });
    day.push(p.result);
    if (x.sofa_viewing) runner.observeSofa({ t: x.t, ...x.sofa_viewing });
    happened.push(...runner.camera(p.result, x.t));
  }
  const last = ordered.at(-1);
  if (last && "appliance" in last) happened.push(...runner.clock(last.t));
  const night = await buildFsm(llm, { day, happened, previous: fsm, lists: fsmLists(lists) }, o);
  return { picked, happened, night };
}
