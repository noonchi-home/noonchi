// 5단계: 밤에 그날 낮 기록으로 LLM이 사용자 FSM을 만든다(첫날은 빈 FSM에서, 둘째 날부터는 전날 FSM을 고친다).
// 규칙은 fsm.ts 한 곳(rulesPrompt로 지시문, checkFsm으로 확인). 밤 LLM은 온도 0으로 한 번 부르고 나온 판본을 그대로 쓴다(결정 4-4).
// 명세 6(여러 활동): 밤 지시문은 done의 뜻과 여러 활동이 켜질 수 있음만 준다(규칙 10은 fsm.ts). 어느 트리거로 done에 가는지는 오늘 기록을 보고 AI가 정한다.
// 어긴 곳은 errors에 남긴다. 답이 FSM 모양이 아니거나 LLM이 실패하면 전날 FSM을 그대로 쓴다.
// 지시문에는 행동 이름만 넣는다(행동 설명의 「언제 하는지」는 정답 힌트라 넣지 않는다). LLM은 정오 쪽 FsmLlm을 빌려 쓴다(생각하기 켬, 원 논문 반성과 같음).
import { TV_VACANCY_TIMER } from "../../shared/userfsm.js";
import type { FsmLlm } from "../llm/index.js";
import type { Generation, LlmMessage } from "../llm/index.js";
import { checkFsm, rulesPrompt, START_TIMER, STOP_TIMER, TIMEOUT, type Edge, type Lang, type Lists, type State, type UserFsm } from "./fsm.js";
import { IDLE, NOTHING, saidStates, type CameraResult, type Happened } from "./run.js";
import { UNKNOWN_STATE } from "./pick.js";

export interface NightInput {
  /** 그날 2초마다 LLM이 말한 「지금 상태 + 트리거」(pick.ts 결과)와 가전 트리거. */
  day: readonly CameraResult[];
  /** 그날 FSM 코드가 한 일(run.ts 결과). 화살표가 없어 무시하거나 상태만 맞춘 곳이 고칠 재료다. */
  happened: readonly Happened[];
  /** 전날 FSM. 첫날은 { states: [] }. */
  previous: UserFsm;
  lists: Lists;
}
export interface Built {
  fsm: UserFsm;
  /** 답에서 어긴 곳(통과면 빈 배열). */
  errors: string[];
  tries: number;
  /** 답이 FSM 모양이 아니거나 LLM이 실패해 전날 FSM을 그대로 쓰면 true. */
  kept: boolean;
}

const GENERATION: Generation = { temperature: 0, enable_thinking: true };

const clockOf = (offsetMinutes: number) => (t: number) => new Date(t + offsetMinutes * 60_000).toISOString().slice(11, 19);

/** 낮 기록을 줄로: 상태가 바뀌거나 트리거가 있는 줄만 남긴다(2초마다 같은 줄이 이어지는 것을 줄인다). */
export function dayLines(day: readonly CameraResult[], offsetMinutes = 540, lang: Lang = "ko"): string[] {
  const clock = clockOf(offsetMinutes);
  const out: string[] = [];
  let lastState: string | undefined;
  for (const d of [...day].sort((a, b) => a.t - b.t)) {
    const said = saidStates(d).join(", ") || undefined; // 활동이 여럿이면 상태를 「, 」로 잇는다
    if (said === lastState && d.trigger === NOTHING) continue;
    lastState = said;
    out.push(lang === "en" ? `${clock(d.t)} | state ${said ?? UNKNOWN_STATE} | trigger ${d.trigger}` : `${clock(d.t)} | 상태 ${said ?? UNKNOWN_STATE} | 트리거 ${d.trigger}`);
  }
  return out;
}

/** FSM 코드가 한 일을 줄로(타이머가 이미 돌던 것 같은 넘어감은 뺀다). */
export function happenedLines(happened: readonly Happened[], offsetMinutes = 540, lang: Lang = "ko"): string[] {
  const clock = clockOf(offsetMinutes);
  const en = (h: Happened): string | null => {
    switch (h.kind) {
      case "move": return `${h.from} → ${h.to} (${h.trigger})`;
      case "align": return `${h.from} → ${h.to} (state set without an arrow)`;
      case "unknown_state": return `${h.to}: not in the FSM, not moved`;
      case "ignore": return `${h.trigger} in ${h.from}: ignored, no arrow to take`;
      case "action": return `action ${h.action} (${h.trigger})`;
      case "timer_start": return `timer started (${h.trigger})`;
      case "timer_stop": return `timer stopped (${h.trigger})`;
      case "skip": return null;
    }
  };
  const ko = (h: Happened): string | null => {
    switch (h.kind) {
      case "move": return `${h.from} → ${h.to} (${h.trigger})`;
      case "align": return `${h.from} → ${h.to} (화살표 없이 상태만 맞춤)`;
      case "unknown_state": return `${h.to}: FSM에 없는 상태라 옮기지 않음`;
      case "ignore": return `${h.from}에서 ${h.trigger}: 탈 화살표가 없어 무시`;
      case "action": return `행동 ${h.action} (${h.trigger})`;
      case "timer_start": return `타이머 켬 (${h.trigger})`;
      case "timer_stop": return `타이머 끔 (${h.trigger})`;
      case "skip": return null;
    }
  };
  const text = lang === "en" ? en : ko;
  return happened.flatMap((h) => { const x = text(h); return x ? [`${clock(h.t)} | ${h.activity ? `[${h.activity}] ` : ""}${x}`] : []; });
}

// 밤 지시문은 원 논문 반성 지시문(reflector_fsm_build·reflector_fsm_update, 출처는 README 라이선스 절)을 한국어로 옮겨 뼈대로 쓰고,
// 우리 FSM 모양(목록에서만 고르기, 「<활동> ongoing」·「<활동> done」, 화살표에 붙는 행동, 타이머 세 화살표)만 바꿔 끼웠다. 첫날은 만들기, 둘째 날부터는 고치기.
const COMMON_HEAD = [
  "너는 한 사람의 하루 생활 기록을 보고, 집 안 로봇이 언제 어떻게 그 사람을 도와야 하는지를 적은 기억(사용자 FSM)을 만든다.",
  "",
  "# 환경",
  "- 한 사람이 사는 집이다. 로봇은 집 안을 다니며 물건을 옮기고 가전을 켜고 끌 수 있다.",
  "- 로봇이 할 수 있는 일은 아래 [규칙]의 행동 목록에 있는 것뿐이다.",
  "",
  "# 도움의 목표",
  "- 사람이 다 쓴 것으로 보이는 물건을 대신 치워 주기.",
  "- 사람이 다음에 필요할 물건을 미리 가져다주기.",
  "- 사람이 직접 하던 가전 조작을 대신 해 주기.",
  "- 그 밖에도 도움이 되는 일이면 된다. 단, 반드시 오늘(또는 전날까지) 기록에서 사람이 실제로 한 일에 근거해야 한다.",
];

const MEMORY_STRUCTURE = [
  "# 기억의 모양 (사용자 FSM)",
  "- 사람의 하루를 활동 단위로 나눈다. 활동마다 상태가 두 개다: 「<활동> ongoing」(그 일을 하는 동안)과 「<활동> done」(그 일을 마치고 다음 일을 기다리는 동안). 상태 하나는 뚜렷이 다른 활동이어야 하고, 스치듯 지나간 순간이면 안 된다.",
  "- 여러 활동이 함께 켜져 있을 수 있다(예: TV를 보며 마심). 화살표는 갈 상태의 활동만 바꾸고 출발 상태의 활동은 그대로 둔다. 활동은 그 활동의 「<활동> done」으로 갈 때만 끝난다. [오늘 로봇 기록]에서 줄 앞 «[활동]»은 그 줄이 바꾼 활동이다(활동이 둘 이상 켜졌을 때만 붙는다).",
  "- 「<활동> done」은 그 활동이 남긴 것이 정리됨이다(컵을 치움·버림, TV 끔, 그릇 치움). 남기는 게 없는 활동(using_phone, reading, resting 등)은 멈춤이다. 잠깐 내려놓거나 한 모금 쉬는 것은 done이 아니다(예: TV를 보며 가끔 마시는 동안 put down cup·drinking stopped로 done에 가면 안 된다). 어느 트리거로 done에 가는지는 오늘 기록을 보고 정한다.",
  "- 상태에서 나가는 화살표는 「트리거 / 행동 → 갈 상태」다. 낮에 그 상태에서 트리거가 오면 로봇이 그 행동을 하고 갈 상태로 옮긴다. 행동은 비워도 된다(상태만 옮김).",
  "- 같은 상태로 돌아오는 화살표(제자리 화살표)는 그 활동을 하는 동안 로봇이 할 일이다.",
  "- 한 상태에서 같은 트리거로 탈 수 있는 화살표는 하나뿐이다. 다른 트리거로 같은 행동이 필요하면 「또는」으로 트리거를 묶는다(on 목록에 여러 개).",
  `- 기다렸다가 도울 때는 「<활동> ongoing」 상태에 타이머 초(timerSec)를 두고 화살표 세 개를 한 세트로 쓴다:`,
  `  · 떠나는 트리거 / ${START_TIMER}(타이머 켜기) → 제자리`,
  `  · 돌아오는 트리거 / ${STOP_TIMER}(타이머 끄기) → 제자리 (돌아오는 트리거는 여러 개를 「또는」으로 묶을 수 있다)`,
  `  · ${TIMEOUT}(시간 다 됨) / 정리 행동 → 「<활동> done」`,
  "- 기다릴 까닭이 없으면 타이머 없이 「트리거 / 행동」 화살표 하나로 바로 돕는다.",
  `- 로봇은 낮에 사람의 지금 상태를 따로 보고 맞춘다. 그래서 처음 시작 상태(「${IDLE}」)는 FSM에 넣지 않는다.`,
];

const BUILD = [
  "# 입력",
  "- [전날 FSM]: 오늘이 첫날이라 없다.",
  "- [오늘 기록]: 2초마다 낮 판단 AI가 고른 사람의 지금 상태와 트리거. 바뀐 줄만 남겼다. 판단 AI가 틀릴 수 있다.",
  "- [오늘 로봇 기록]: 오늘 로봇이 한 일. 첫날은 FSM이 비어 있어 로봇은 보기만 했다.",
  "",
  "# 할 일",
  "- 오늘 기록으로 사용자 FSM을 처음부터 만든다. 내일부터 로봇은 이 FSM으로 사람을 돕는다. 사람을 최대한 잘 돕는 FSM을 만드는 것이 목표다.",
  "",
  "# 만드는 법",
  "- 먼저 (생각하는 단계에서) 오늘 기록에서 사람이 직접 한 일을 하나씩 다시 적는다. 예: 다 쓴 물건을 직접 치움, 가전을 직접 켜거나 끔. 그다음 그 일마다 로봇이 어떻게 대신 해 줄 수 있었을지 구체적으로 생각한다(더 일찍 가져다주기, 다 쓴 뒤 치워 주기 등). 규칙은 이렇게 «대신 해 줄 기회»를 중심으로 만든다. 사람이 오늘 다루지 않은 물건이나 하지 않은 일로 화살표를 지어내지 않는다.",
  "- 화살표의 행동은 사람이 실제로 한 일을 그대로 대신하는 것이어야 한다(같은 물건, 같은 일). 행동 목록에 그 일과 맞는 행동이 없으면 행동을 비운다. 그럴듯해 보여도 사람이 하지 않은 도움은 넣지 않는다.",
  "- 트리거가 사람이 어떤 물건을 다루는 중이라는 뜻이면(예: «picked up cup», «poured into cup»), 그 물건과 행동이 다루는 물건이 같으면 안 된다. 같은 물건 트리거는 금지다.",
  "- 쓸 때를 생각한다: 이 FSM을 쓰는 날에는 사람이 로봇의 도움을 기대하고 움직인다. 로봇이 먼저 해 버리면 사람이 하지 않게 될 행동(예: 사람이 직접 치움)을 트리거로 삼은 도움 화살표는 영영 타지 않는다. 도움 화살표의 트리거는 로봇이 돕든 말든 사람이 여전히 할 행동이어야 한다(예: 자리를 떠남, 가전이 켜짐). 사람이 직접 정리한 일은 도움 화살표의 트리거가 아니라 「<활동> done」으로 가는 행동 없는 화살표로 쓴다.",
  "- 사람이 물건을 들고 있거나 만지고 있는 동안에는 로봇이 그 물건에 아무것도 할 수 없다. 사람이 내려놓고 떠난 뒤에 돕는다. 이럴 때는 타이머 세트로 기다렸다가 돕는다.",
  "- 오늘 기록에서 뚜렷이 이어진 활동만 상태로 만든다. 판단 AI가 한두 번 스치듯 고른 상태나 트리거로는 상태나 화살표를 만들지 않는다.",
  "- 활동이 하나 끝나고 다음 활동이 시작되는 트리거로 상태 사이 화살표를 만든다. 「<활동> done」에서는 다음 활동이 시작되는 트리거로 그 활동의 「<활동> ongoing」으로 가는 화살표를 둔다.",
  "- 타이머 초는 오늘 기록에서 사람이 자리를 떠났다가 돌아오기까지 걸린 시간을 보고 정한다. 돌아온 적이 있으면 그 시간보다 길게 잡는다.",
];

const UPDATE = [
  "# 입력",
  "- [전날 FSM]: 오늘 낮에 로봇이 쓴 사용자 FSM.",
  "- [오늘 기록]: 2초마다 낮 판단 AI가 고른 사람의 지금 상태와 트리거. 바뀐 줄만 남겼다. 판단 AI가 틀릴 수 있다.",
  "- [오늘 로봇 기록]: 전날 FSM으로 오늘 로봇이 한 일(상태 이동, 행동, 타이머, 탈 화살표가 없어 무시한 트리거, 화살표 없이 상태만 맞춘 곳).",
  "",
  "# 할 일",
  "- 전날 FSM, 오늘 기록, 오늘 로봇 기록을 보고 사용자 FSM을 고친다. 처음부터 다시 만들지 않는다. 내일부터 로봇은 고친 FSM으로 사람을 돕는다. 사람을 최대한 잘 돕는 FSM을 만드는 것이 목표다.",
  "",
  "# 고치는 법",
  "- 먼저 (생각하는 단계에서) 오늘 기록에서 사람이 직접 한 일을 하나씩 다시 적는다. 그다음 그 일마다 로봇이 어떻게 대신 해 줄 수 있었을지 구체적으로 생각한다. 규칙은 이렇게 «대신 해 줄 기회»를 중심으로 만든다. 사람이 다루지 않은 물건이나 하지 않은 일로 화살표를 지어내지 않는다.",
  "- 화살표의 행동은 사람이 실제로 한 일을 그대로 대신하는 것이어야 한다. 행동 목록에 맞는 행동이 없으면 행동을 비운다. 그럴듯해 보여도 사람이 하지 않은 도움은 넣지 않는다.",
  "- 트리거가 사람이 어떤 물건을 다루는 중이라는 뜻이면, 그 물건과 행동이 다루는 물건이 같으면 안 된다. 같은 물건 트리거는 금지다.",
  "- 쓸 때를 생각한다: 도움 화살표의 트리거는 로봇이 돕든 말든 사람이 여전히 할 행동이어야 한다. 사람이 직접 정리한 일은 도움 화살표의 트리거가 아니라 「<활동> done」으로 가는 행동 없는 화살표로 쓴다.",
  "- 오늘 기록에 아직 FSM에 없는 뚜렷한 활동이 있으면 그 활동의 「<활동> ongoing」·「<활동> done」 상태를 더한다.",
  "- 오늘 사람이 직접 한 일 중 로봇이 대신 할 수 있는데 FSM에 아직 없는 것이 있으면 화살표를 더한다. 더하는 화살표의 행동도 오늘 사람이 직접 한 일이어야 한다. 애매하면 더하지 않는다.",
  "- FSM에 이미 있는 행동을 오늘 로봇이 아니라 사람이 직접 했다면: 그 화살표의 트리거에 오늘 본 다른 트리거를 「또는」으로 더하거나, 그 화살표를 맞는 상태로 옮기거나 복사한다. 원래 트리거는 지우지 않고 더하기만 한다.",
  "- 오늘 로봇 기록에서 타이머가 켜진 뒤 사람이 돌아왔다면(돌아오는 트리거가 왔다면): 그 트리거가 타이머를 끄지 않는다면 「또는」으로 더하고, 타이머 초를 떠났다가 돌아오기까지 걸린 시간보다 길게 늘린다.",
  "- 「탈 화살표가 없어 무시」나 「화살표 없이 상태만 맞춤」은 화살표가 빠졌다는 신호다. 맞는 화살표를 더할지 본다.",
  "- 상태 설명·트리거·화살표가 너무 빡빡하거나 느슨하거나 애매하면 다듬는다.",
  "- 상태나 화살표는 분명히 틀렸을 때만 지운다. 예: 트리거가 탔는데 그 행동이 부적절했을 때. 오늘 그 트리거가 안 나왔다는 이유만으로 지우지 않는다.",
];

const OUTPUT = [
  "# 답 칸 설명",
  "- id: 상태 이름. 상태 목록 그대로.",
  "- timerSec: 타이머 초(숫자). 타이머를 쓰는 「<활동> ongoing」에만 둔다.",
  "- on: 트리거 이름 목록. 트리거 목록 이름 그대로. 여러 개면 그중 하나만 와도 탄다.",
  `- action: 행동 이름 하나. 행동 목록 이름 그대로, 또는 ${START_TIMER}·${STOP_TIMER}. 할 일이 없으면 칸을 뺀다.`,
  "- to: 갈 상태 이름.",
  "",
  "# 답 (JSON 하나만, 마크다운·설명 없이)",
  '{"states": [{"id": "<상태>", "timerSec": <숫자, 없으면 칸을 뺌>, "next": [{"on": ["<트리거>", "..."], "action": "<행동, 없으면 칸을 뺌>", "to": "<상태>"}]}]}',
];


// 영어판(한국어판과 같은 기록으로 견준다). 원 논문 반성 지시문 원문 말투에 가깝게, 줄 수와 자리는 한국어판과 같다(slice로 자른다).
const COMMON_HEAD_EN = [
  "You read one person's daily record and build the memory (the user FSM) that tells a household robot when and how to help that person.",
  "",
  "# Environment",
  "- One person lives in the home. The robot moves around the home, carries objects and turns appliances on and off.",
  "- The robot can only do the actions in the action list under [Rules].",
  "",
  "# Goals of assistance",
  "- Clear away objects the person seems to be done with.",
  "- Bring objects the person will need next, before they need them.",
  "- Take over appliance operations the person did by hand.",
  "- Anything else that helps is fine, but it must be grounded in what the person actually did in today's (or earlier) record.",
];

const MEMORY_STRUCTURE_EN = [
  "# Memory structure (user FSM)",
  "- Split the person's day into activities. Each activity has two states: \"<activity> ongoing\" (while doing it) and \"<activity> done\" (after finishing it, waiting for the next thing). Each state must be a clearly distinct activity, not a passing moment.",
  "- Several activities can be on at once (e.g. drinking while watching TV). An arrow changes only the activity of its next state; the activity of the state it leaves stays on. An activity ends only by going to its own \"<activity> done\". In [Today's robot record], \"[<activity>]\" in front of a line is the activity that line changed (shown only while two or more activities are on).",
  "- \"<activity> done\" means what the activity left behind has been cleared away (the cup taken away or thrown out, the TV turned off, the dishes cleared). For an activity that leaves nothing behind (using_phone, reading, resting, ...), it means the activity stopped. Briefly putting something down or pausing between sips is not done (e.g. while drinking now and then during TV, do not go to done on put down cup or drinking stopped). Decide from today's record which trigger leads to done.",
  "- An arrow leaving a state is \"trigger / action → next state\". During the day, when the trigger comes in that state, the robot does the action and moves to the next state. The action may be empty (just move).",
  "- An arrow back to the same state (a self-loop) is what the robot does while that activity goes on.",
  "- In one state, at most one arrow may fire on the same trigger. If another trigger needs the same action, list both triggers on that arrow (several in on).",
  "- To wait before helping, give the \"<activity> ongoing\" state a timerSec and use three arrows as one set:",
  `  · leaving trigger / ${START_TIMER} (start the timer) → same state`,
  `  · returning trigger / ${STOP_TIMER} (stop the timer) → same state (several returning triggers may share this arrow)`,
  `  · ${TIMEOUT} (the timer ran out) / clearing action → "<activity> done"`,
  "- If there is no reason to wait, help at once with a single \"trigger / action\" arrow without a timer.",
  `- During the day the robot checks the person's current state separately. So do not put the starting state ("${IDLE}") in the FSM.`,
];

const BUILD_EN = [
  "# Inputs",
  "- [Previous FSM]: none, today is the first day.",
  "- [Today's record]: the person's current state and trigger picked every 2 seconds by the daytime judge. Only changed lines are kept. The judge can be wrong.",
  "- [Today's robot record]: what the robot did today. On the first day the FSM is empty, so the robot only watched.",
  "",
  "# Task",
  "- Build the user FSM from scratch from today's record. From tomorrow the robot helps the person with this FSM. The goal is the FSM that helps the person best.",
  "",
  "# How to build",
  "- First (while thinking), list one by one what the person did by themselves in today's record, e.g. cleared away an object they were done with, turned an appliance on or off. Then, for each, think concretely how the robot could have done it for them (bring it earlier, clear it away after use, ...). Build the rules around these take-over opportunities. Never invent arrows for objects the person did not handle or things the person did not do today.",
  "- An arrow's action must take over exactly what the person actually did (same object, same task). If no action in the list fits, leave the action empty. Never add help the person did not do, however plausible it looks.",
  "- If a trigger means the person is handling some object (e.g. \"picked up cup\", \"poured into cup\"), the action must not act on that same object. Same-object triggers are forbidden.",
  "- Think about the day the FSM is used: the person will expect the robot's help. A help arrow triggered by something the person would no longer do once the robot helps (e.g. the person clearing it themselves) would never fire. A help arrow's trigger must be something the person still does whether or not the robot helps (e.g. leaving the seat, an appliance turning on). Write what the person cleared up themselves as an action-less arrow to \"<activity> done\", not as a help trigger.",
  "- While the person holds or touches an object, the robot can do nothing to it. Help after the person puts it down and leaves; use the timer set to wait in such cases.",
  "- Make states only for activities that clearly lasted in today's record. Do not make states or arrows from states or triggers the judge picked only once or twice in passing.",
  "- Make arrows between states with the trigger where one activity ends and the next starts. From \"<activity> done\", add an arrow to that activity's \"ongoing\" on the trigger that starts it again.",
  "- Set timerSec from how long the person took to come back after leaving the seat in today's record. If they came back, make it longer than that time.",
];

const UPDATE_EN = [
  "# Inputs",
  "- [Previous FSM]: the user FSM the robot used today.",
  "- [Today's record]: the person's current state and trigger picked every 2 seconds by the daytime judge. Only changed lines are kept. The judge can be wrong.",
  "- [Today's robot record]: what the robot did today with the previous FSM (state moves, actions, timers, triggers ignored for lack of an arrow, states set without an arrow).",
  "",
  "# Task",
  "- Revise the user FSM from the previous FSM, today's record and today's robot record. Do not rebuild it from scratch. From tomorrow the robot helps the person with the revised FSM. The goal is the FSM that helps the person best.",
  "",
  "# How to revise",
  "- First (while thinking), list one by one what the person did by themselves in today's record. Then, for each, think concretely how the robot could have done it for them. Build the rules around these take-over opportunities. Never invent arrows for objects the person did not handle or things the person did not do.",
  "- An arrow's action must take over exactly what the person actually did. If no action in the list fits, leave the action empty. Never add help the person did not do, however plausible it looks.",
  "- If a trigger means the person is handling some object, the action must not act on that same object. Same-object triggers are forbidden.",
  "- Think about the day the FSM is used: a help arrow's trigger must be something the person still does whether or not the robot helps. Write what the person cleared up themselves as an action-less arrow to \"<activity> done\", not as a help trigger.",
  "- If today's record shows a clear activity that is not in the FSM yet, add its \"ongoing\" and \"done\" states.",
  "- If the person did something by themselves today that the robot could take over and the FSM has no arrow for it, add one. The added arrow's action must also be something the person did today. When unsure, do not add.",
  "- If the person, not the robot, did an action that is already in the FSM: add another trigger seen today to that arrow, or move or copy the arrow to the right state. Never remove the original trigger; only add.",
  "- If today's robot record shows the person came back after the timer started (a returning trigger came): if that trigger does not stop the timer yet, add it to the stop arrow, and make timerSec longer than the time between leaving and coming back.",
  "- \"ignored, no arrow to take\" and \"state set without an arrow\" are signs of a missing arrow. Consider adding the right arrow.",
  "- Refine triggers and arrows that are too strict, too loose or ambiguous.",
  "- Remove a state or arrow only when it is clearly wrong, e.g. its trigger fired and the action was inappropriate. Never remove one just because its trigger did not come today.",
];

const OUTPUT_EN = [
  "# Answer fields",
  "- id: state name, exactly as in the state list.",
  "- timerSec: timer seconds (a number). Only on an \"ongoing\" state that uses the timer.",
  "- on: list of trigger names, exactly as in the trigger list. With several, any one fires the arrow.",
  `- action: one action name, exactly as in the action list, or ${START_TIMER} / ${STOP_TIMER}. Leave the field out when there is nothing to do.`,
  "- to: next state name.",
  "",
  "# Answer (one JSON object only, no markdown or explanation)",
  '{"states": [{"id": "<state>", "timerSec": <number, leave out if none>, "next": [{"on": ["<trigger>", "..."], "action": "<action, leave out if none>", "to": "<state>"}]}]}',
];

export function nightMessages(i: NightInput, offsetMinutes = 540, lang: Lang = "ko"): LlmMessage[] {
  const first = i.previous.states.length === 0;
  const en = lang === "en";
  const build = en ? BUILD_EN : BUILD, update = en ? UPDATE_EN : UPDATE;
  const system = [
    ...(en ? COMMON_HEAD_EN : COMMON_HEAD),
    "",
    ...(first ? build.slice(0, 7) : update.slice(0, 7)),
    "",
    ...(en ? MEMORY_STRUCTURE_EN : MEMORY_STRUCTURE),
    "",
    en ? "[Rules]" : "[규칙]",
    rulesPrompt(i.lists, lang),
    "",
    ...(first ? build.slice(8) : update.slice(8)),
    "",
    ...(en ? OUTPUT_EN : OUTPUT),
  ].join("\n");
  const days = dayLines(i.day, offsetMinutes, lang), robot = happenedLines(i.happened, offsetMinutes, lang);
  if (en) {
    const user = [
      "[Previous FSM]", i.previous.states.length ? JSON.stringify(i.previous) : "(none, today is the first day)", "",
      "[Today's record: current state and trigger judged every 2 seconds, changed lines only]", ...(days.length ? days : ["(none)"]), "",
      "[Today's robot record]", ...(robot.length ? robot : ["(none)"]),
    ].join("\n");
    return [{ role: "system", content: system }, { role: "user", content: [{ type: "text", text: user }] }];
  }
  const user = [
    "[전날 FSM]",
    i.previous.states.length ? JSON.stringify(i.previous) : "(없음, 오늘이 첫날)",
    "",
    "[오늘 기록: 2초마다 판단한 지금 상태와 트리거, 바뀐 줄만]",
    ...(days.length ? days : ["(없음)"]),
    "",
    "[오늘 로봇 기록]",
    ...(robot.length ? robot : ["(없음)"]),
  ].join("\n");
  return [{ role: "system", content: system }, { role: "user", content: [{ type: "text", text: user }] }];
}

/** LLM 답을 FSM 모양으로 읽는다. 모양이 틀리면 어긴 곳 목록. */
export function parseFsm(raw: string): UserFsm | string[] {
  const body = raw.match(/\{[\s\S]*\}/)?.[0];
  let v: unknown;
  try { v = body ? JSON.parse(body) : undefined; } catch { v = undefined; }
  if (!v || typeof v !== "object" || !Array.isArray((v as { states?: unknown }).states)) return ["답이 {\"states\": [...]} 모양의 JSON이 아니다"];
  const errors: string[] = [];
  const states: State[] = [];
  const isText = (x: unknown): x is string => typeof x === "string" && x.length > 0;
  (v as { states: unknown[] }).states.forEach((s, i) => {
    const o = s as Record<string, unknown>;
    if (!o || typeof o !== "object" || !isText(o.id) || !Array.isArray(o.next)) { errors.push(`states[${i}]: id(글)와 next(목록)가 있어야 한다`); return; }
    if (o.timerSec !== undefined && typeof o.timerSec !== "number") errors.push(`상태 ${o.id}: timerSec는 숫자여야 한다`);
    const next: Edge[] = [];
    o.next.forEach((e, j) => {
      const x = e as Record<string, unknown>;
      if (!x || typeof x !== "object" || !Array.isArray(x.on) || !x.on.every(isText) || !isText(x.to) || (x.action !== undefined && !isText(x.action))) {
        errors.push(`화살표 ${o.id}[${j}]: on(글 목록), to(글), action(글, 없으면 뺌) 모양이어야 한다`);
        return;
      }
      const when = x.when;
      if (when !== undefined && (!Array.isArray(when) || !when.every(isText))) {
        errors.push("when must list trigger names");
        return;
      }
      next.push({ on: [...(x.on as string[])], to: x.to, ...(when ? { when: [...when] } : {}),
        ...(x.action !== undefined ? { action: x.action as string } : {}) });
    });
    states.push({ id: o.id, ...(typeof o.timerSec === "number" ? { timerSec: o.timerSec } : {}),
      ...(o.timerEvidence === TV_VACANCY_TIMER ? { timerEvidence: TV_VACANCY_TIMER } : {}), next });
  });
  return errors.length ? errors : { states };
}

/** 밤에 FSM을 만든다: 한 번 묻고 나온 FSM을 그대로 쓴다(어긴 곳은 errors). FSM 모양이 아니거나 LLM이 실패하면 전날 FSM을 그대로 쓴다. */
export async function buildFsm(llm: Pick<FsmLlm, "complete">, i: NightInput, o: { offsetMinutes?: number; timeoutMs?: number; lang?: Lang } = {}): Promise<Built> {
  const messages = nightMessages(i, o.offsetMinutes ?? 540, o.lang ?? "ko");
  let raw: string;
  try {
    raw = await llm.complete(messages, GENERATION, "reflector", o.timeoutMs ?? 300_000);
  } catch (e) {
    return { fsm: i.previous, errors: [`LLM 실패: ${(e as Error).message}`], tries: 1, kept: true };
  }
  const parsed = parseFsm(raw);
  if (Array.isArray(parsed)) return { fsm: i.previous, errors: parsed, tries: 1, kept: true };
  return { fsm: parsed, errors: checkFsm(parsed, i.lists), tries: 1, kept: false };
}
