// 4단계: 2초마다 판단 글(최근 10초, keyword 쪽 src/brain/keyword/text.ts KeywordGraph가 만든다)을 받아 LLM에게 「켜진 활동마다 상태 + 트리거」를 묻는다.
// 판단 글 줄 하나는 B 장면그래프 온톨로지 요소 하나다(2026-12-03 슬라이드 v7, keyword 쪽 text.ts): 사람 줄 {person}{방 또는 not_visible}, 물건·가전 줄 {물건}{내용물·비전 상태}{방},
// 관계 줄 {주어}{관계}{대상}(holding·mouth_on·sitting_on·lying_on·standing_at·placed_on·inside). 장소는 사람·물건 모두 방이다. 낱말은 영어.
// 답은 run.ts(UserFsmRunner.camera)에 넘긴다. LLM은 정오 쪽 FsmLlm을 고치지 않고 빌려 쓴다(생각하기 끔).
// 지시문에는 행동 이름·사용자 습관을 넣지 않는다(정답 누설 방지). 지시문은 한국어판·영어판 두 가지다(lang, 2026-12-02 사용자 결정: 같은 기록으로 견준다).
// 한 장만 보고 믿지 않기는 판단 글이 한다(두 번 이어지면 확정, 두 번 이어 안 나와야 없어짐). 같은 변화를 두 번 세지 않도록, 코드가 「직전 판단의 글에 없던
// start·end 줄」에 「(새로)」를 붙이고 그 줄에서만 트리거를 고르게 한다. 시각으로 가르지 않는다: 변화는 몇 초 늦게 알려질 수 있다.
// Trigger 안전망(plans/2026-12-03-demo-expectations.md 2절): 「(새로)」 줄이 Trigger 정의와 딱 맞으면 코드가 그 Trigger를 낸다(cameraChanges).
// LLM은 근거를 쓰고, 맞는 변화가 둘 이상일 때만 고른다(LLM이 못 고르면 이른 줄부터). 고르지 않은 변화는 「(새로)」로 남겨 다음 판단에서 낸다.
// 정의와 다르거나 이미 낸 변화로 고른 LLM Trigger는 버린다.
// 답의 state는 활동마다 하나씩 적은 목록이다(명세 6·7). 옛 꼴 답(글 하나)도 받는다: 가짜 LLM·녹화 답이 옛 꼴이다. 지시문이 바뀌어 녹화 답 열쇠(지시문 해시)는 모두 바뀐다(계획 Ruling 8).
import type { FsmLlm } from "../llm/index.js";
import type { Generation, LlmMessage } from "../llm/index.js";
import { activityOf, type Lang, type UserFsm } from "./fsm.js";
import { IDLE, NOTHING, type CameraResult } from "./run.js";
import { cameraChanges, evidenceProblem, sameChange, TRIGGER_DEFS, type CameraChange, type Evidence } from "../keyword/triggers.js";

/** FSM을 지시문에 넣을 글로: 상태마다 한 줄, 화살표는 「트리거 또는 … / 행동 → 갈 상태」. */
export const fsmText = (fsm: UserFsm, lang: Lang = "ko"): string => {
  const w = lang === "en" ? { timer: "timer", sec: "s", or: " or ", none: "no action", empty: "(no arrows)" } : { timer: "타이머", sec: "초", or: " 또는 ", none: "행동 없음", empty: "(화살표 없음)" };
  return fsm.states.map((s) => `\n- ${s.id}${s.timerSec ? ` (${w.timer} ${s.timerSec}${w.sec})` : ""}: ${s.next.map((e) => `${e.on.join(w.or)} / ${e.action ?? w.none} → ${e.to}`).join("; ") || w.empty}`).join("");
};

/** 카메라 트리거 하나: 이름과 판단 글로 알아내는 기준. */
export interface CameraTrigger { name: string; rule: string }
export interface PickLists { states: readonly string[]; triggers: readonly CameraTrigger[] }
export interface Picked { result: CameraResult; raw: string | null; rejected: string[] }

export const UNKNOWN_STATE = "unknown";
/** 카메라 Trigger 정의(온톨로지 변화). 고른 Trigger에 정의가 있으면 근거가 정의와 맞고 판단 글의 「(새로)」 줄에 그 변화가 있어야 받는다(형식 검사, 결정 4-8).
 *  정의가 없는 말 Trigger는 근거 없이 받는다. */
const DEFS = new Map(TRIGGER_DEFS.map((d) => [d.name, d]));
const GENERATION: Generation = { temperature: 0, enable_thinking: false };
const DAY_S = 86_400;
/** 판단 글 줄 시각(그날의 초, 판단 글 시간대) → 그 초가 시작한 촬영 시각(ms). 사진 시각 t와 가장 가까운 날로 잇고, t보다 늦으면 t다
 *  (줄 시각은 사진 뒤에 온 감지로 정해진 사실일 수 있다, 실제 04-4 33.6초). */
function lineMs(sec: number, t: number, offsetMinutes: number): number {
  const local = t + offsetMinutes * 60_000;
  const diff = ((sec - Math.floor(local / 1000)) % DAY_S + DAY_S + DAY_S / 2) % DAY_S - DAY_S / 2;
  return Math.min(t, t - (local % 1000) + diff * 1000);
}

// 낮 지시문은 원 논문 판단 지시문(predictor_fsm, 출처는 README 라이선스 절)을 뼈대로 쓰고(역할·환경·입력·할 일·기억은 참고·
// 관찰 한 문장과 까닭 한 문장을 먼저 쓰고 답), 우리 일(할 일 대신 「켜진 활동마다 상태 + 트리거」를 목록에서 고름, 「(새로)」 줄)을 끼웠다. 영어판은 논문 원문 말투에 가깝게 썼다.
function systemPrompt(lang: Lang, lists: PickLists): string {
  const { states, triggers } = lists;
  const rules = triggers.map((x) => (x.rule ? `  · ${x.name} (${x.rule})` : `  · ${x.name}`));
  if (lang === "en") return [
    "You are the situation-understanding part of a household robot that helps a person at home. Every 2 seconds you pick the person's current state for each activity and the one change (trigger) that just happened.",
    "You do not decide what the robot does. The robot's memory (the user FSM) decides that from the state and trigger you pick. So do not ask whether to help; only report accurately what is going on now.",
    "",
    "# Environment",
    "- One person lives in the home. A photo AI writes what the robot's camera sees as a scene graph with fixed words, one photo at a time. You do not see photos; you only read this text.",
    "",
    "# Inputs",
    `- [Current state]: the person's states as the robot knows them now: one per activity that is on, plus the last state entered, separated by commas. It starts as "${IDLE}".`,
    "- [User FSM]: the robot's memory: states and \"trigger / action → next state\" arrows. It is a reference (see \"Memory is a reference\").",
    "- [Observation]: the scene graph of about the last 10 seconds. It only holds what each photo showed; it never names the activity. Line shapes:",
    "  · Person line {person}{room}: the room the person is in, e.g. {person}{kitchen}. When the person is not visible: {person}{not_visible}.",
    "  · Object line {object}{value}{room}: an object's or appliance's contents or on/off state and the room it is in, e.g. {cup_2}{has_contents}{kitchen}, {tv_living}{turned_on}{living}. {object}{room} when there is no such value.",
    "    Values: has_contents, empty, contents_unknown (the inside cannot be seen, so the contents are unknown; it does NOT mean empty), turned_on, turned_off.",
    "  · Relation line {subject}{relation}{target}. No line means no relation.",
    "    The person with an object: holding (the person holds it), mouth_on (its rim touches the person's lips).",
    "    The person with furniture: sitting_on, lying_on (the person sits or lies on it), standing_at (the person stands at it).",
    "    An object with furniture: placed_on (it rests on top, e.g. {cup_2}{placed_on}{table}), inside (it is inside, e.g. {cup_2}{inside}{sink}).",
    "  · \"HH:MM:SS start <line>\": that line appeared at that time. \"HH:MM:SS end <line>\": that line was gone after that time. Times are photo times and may be earlier than your previous judgment.",
    "  · \"[ongoing] <line> since HH:MM:SS (Ns)\": a line that still holds.",
    "  · \"(new)\" in front of a line: a start/end line that arrived after your previous judgment. The robot's code adds it.",
    "  · \"HH:MM:SS 사람이 말함: 「…」\": words the person said (Korean).",
    "",
    "# Task 1: pick the current state",
    `- States only from this list: ${states.join(", ")}`,
    `- A person can do several activities at once (e.g. drinking while watching TV). For each activity in [Current state] (except ${IDLE}), answer its current state: "<activity> ongoing" or "<activity> done". One state per activity.`,
    '- If the observation shows the person doing an activity that is not in [Current state], add its "<activity> ongoing".',
    "- Read the whole observation (with or without \"(new)\"). The observation never names the activity, so judge it from the relation lines (posture, what the person holds or puts to the lips, where objects are), the person and object lines (which room, contents, on/off) and how they change.",
    "- \"<activity> ongoing\": the observation now shows the person doing that activity.",
    "- \"<activity> done\": what the activity left behind has been cleared away (the cup taken away or thrown out, the TV turned off, the dishes cleared). For an activity that leaves nothing behind (using_phone, reading, resting, ...), it means the activity stopped.",
    "- Briefly putting something down or pausing between sips is not done (e.g. while drinking now and then during TV, put down cup or drinking stopped alone is not drinking done).",
    "- Where the person stands (standing_at) does not show what they do there: standing at the sink is not washing dishes.",
    "- An activity goes on through short pauses within it: putting the cup down between sips while staying in the seat is still drinking. Starting another activity does not end it; it goes on until it is done.",
    "- When the person is visible again, answer again for each activity as it looks now. Also read the lines that ended while the person was away (\"end <line>\"): e.g. if drinking ongoing is in [Current state] and the cup is gone, drinking done.",
    "- If the person is visible and the observation shows an activity's state clearly, answer that state rather than leaving the activity out.",
    "- If the person is not visible, or the observation cannot tell an activity's state, leave that activity out. If no activity can be answered, answer an empty list [].",
    "",
    "# Task 2: pick the trigger",
    `- One trigger from this list, or "${NOTHING}". The text in brackets is how to recognise it in the observation.`,
    "- A camera trigger is one change in the scene graph: a relation line starting or ending, or an attribute value changing (the person's room, an object's contents). In the brackets, cup_N is a cup, bottle or can id such as cup_2, food_N a food or bowl id, <furniture> a furniture word and <room> a room name.",
    ...rules,
    "- Otherwise pick a trigger only from a change in a line marked \"(new)\". Do not pick from lines already judged (without \"(new)\"), so the same change is not counted twice.",
    `- If several "(new)" lines match triggers, pick one. Prefer changes that move the state: the person leaving or coming back, putting an object somewhere, an activity starting or stopping. When the person lets go of an object and the same moment shows where it went (holding ends and inside or placed_on starts), pick where it went. If nothing matches, "${NOTHING}".`,
    "",
    "# Task 3: write the evidence",
    "- For a camera trigger, write the change you picked it from, with the words exactly as in that line:",
    '  · a relation starting or ending: {"subject": "person", "relation": "holding", "object": "cup_2", "change": "start"}',
    '  · an attribute value changing: {"class": "person", "attribute": "place", "from": "living", "to": "not_visible"} (from is the value before; attributes are place, contents, vision)',
    `- For ${NOTHING} or a trigger from spoken words, the evidence is null.`,
    "- The robot's code checks the evidence against the trigger and the observation lines. A trigger whose evidence does not match is dropped.",
    "",
    "# Memory is a reference",
    "- [User FSM] is only a reference. If a trigger in the FSM matches the observation, use that name. A trigger that is not in the FSM may still be picked when it matches the observation; that record is what the FSM is revised from at night.",
    "- Never pick a trigger the observation does not show just because an FSM arrow's action looks plausible.",
    "",
    "# Answer",
    "- observation: the current scene in one sentence (the person, the objects they handle, what changed).",
    "- reasoning: one sentence on why you picked the state of each activity and the trigger (which lines).",
    "- Answer with one JSON object only (no explanation, no markdown):",
    `{"observation": "<one sentence>", "reasoning": "<one sentence>", "state": ["<one state per activity>", "..."], "trigger": "<trigger or ${NOTHING}>", "evidence": <evidence or null>}`,
  ].join("\n");
  return [
    "너는 집 안 생활을 돕는 가사 로봇의 «상황 판단» 부분이다. 2초마다 사람이 하는 활동마다 지금 상태와, 방금 새로 일어난 변화(트리거) 하나를 고른다.",
    "로봇이 무엇을 할지는 네가 정하지 않는다. 네가 고른 상태와 트리거를 보고 로봇의 기억(사용자 FSM)이 정한다. 그러니 «도와야 하나»가 아니라 «지금 무슨 일이 있나»만 정확히 고른다.",
    "",
    "# 환경",
    "- 한 사람이 사는 집이다. 로봇 카메라가 본 것을 사진 AI가 사진 한 장마다 정해진 낱말의 장면그래프로 적어 준다. 너는 사진을 보지 않고 이 글만 본다. 낱말은 영어 그대로다.",
    "",
    "# 입력",
    `- [지금 상태]: 로봇이 지금 알고 있는 사람의 상태. 켜진 활동마다 하나와 마지막으로 들어간 상태를 쉼표로 적는다. 맨 처음은 «${IDLE}»다.`,
    "- [사용자 FSM]: 로봇의 기억. 상태와 «트리거 / 행동 → 갈 상태» 화살표. 참고용이다(아래 «기억은 참고»).",
    "- [관찰]: 최근 약 10초의 장면그래프. 사진마다 보인 것만 적혀 있다(무슨 활동을 하는지는 적혀 있지 않다). 줄 모양은 이렇다.",
    "  · 사람 줄 {person}{방}: 사람이 있는 방. 예: {person}{kitchen}. 사람이 안 보이면 {person}{not_visible}.",
    "  · 물건 줄 {물건}{값}{방}: 물건·가전의 내용물이나 켜짐·꺼짐과 그것이 있는 방. 예: {cup_2}{has_contents}{kitchen}, {tv_living}{turned_on}{living}. 그런 값이 없으면 {물건}{방}.",
    "    값: has_contents(내용물 있음), empty(비었음), contents_unknown(안쪽이 안 보여 내용물을 모름. 비었다는 뜻이 아니다), turned_on(켜짐), turned_off(꺼짐).",
    "  · 관계 줄 {주어}{관계}{대상}. 줄이 없으면 그 관계가 없다.",
    "    사람과 물건: holding(들고 있음), mouth_on(그 가장자리가 입술에 닿음).",
    "    사람과 가구: sitting_on(그 위에 앉음), lying_on(그 위에 누움), standing_at(그 앞에 서 있음).",
    "    물건과 가구: placed_on(그 위에 놓임, 예: {cup_2}{placed_on}{table}), inside(그 안에 있음, 예: {cup_2}{inside}{sink}).",
    "  · «HH:MM:SS start <줄>»: 그 시각에 그 줄이 생김. «HH:MM:SS end <줄>»: 그 시각 뒤로 그 줄이 없어짐. 시각은 사진 시각이라 직전 판단보다 앞 시각일 수 있다.",
    "  · «[ongoing] <줄> since HH:MM:SS (N초)»: 지금도 이어지는 줄.",
    "  · «(새로)»가 앞에 붙은 줄: 직전 판단 뒤에 새로 들어온 start·end 줄. 로봇 코드가 붙인다.",
    "  · «HH:MM:SS 사람이 말함: 「…」»: 들은 말.",
    "",
    "# 할 일 1: 지금 상태 고르기",
    `- 상태는 이 목록에서만 고른다: ${states.join(", ")}`,
    `- 사람은 여러 활동을 함께 할 수 있다(예: TV를 보며 마심). [지금 상태]의 활동마다(${IDLE} 빼고) 지금 상태를 하나씩 답한다: «<활동> ongoing» 또는 «<활동> done». 한 활동에는 상태 하나만 답한다.`,
    "- [지금 상태]에 없는 활동이라도 사람이 지금 그 활동을 하는 것이 관찰로 보이면 그 «<활동> ongoing»을 더해 답한다.",
    "- 관찰 전체를 본다(«(새로)»와 상관없이). 관찰에는 활동 이름이 없으니, 관계 줄(자세, 무엇을 들거나 입에 대는지, 물건이 어디 놓였는지)과 사람·물건 줄(어느 방인지, 내용물, 켜짐·꺼짐), 그리고 그 변화를 보고 지금 무슨 활동을 하는지 판단한다.",
    "- 「<활동> ongoing」: 그 활동을 하고 있는 것이 지금 관찰로 보인다.",
    "- 「<활동> done」: 그 활동이 남긴 것이 정리됨(컵을 치움·버림, TV 끔, 그릇 치움). 남기는 게 없는 활동(using_phone, reading, resting 등)은 멈춤.",
    "- 잠깐 내려놓거나 한 모금 쉬는 것은 done이 아니다(예: TV를 보며 가끔 마시는 동안 put down cup·drinking stopped만으로 drinking done이라 하지 않는다).",
    "- 사람이 선 곳(standing_at)은 거기서 무엇을 하는지 보여 주지 않는다: 싱크대 앞에 서 있다고 설거지하는 것은 아니다.",
    "- 활동은 그 안의 짧은 멈춤에도 이어진다: 한 모금 사이에 컵을 내려놓고 자리에 그대로 있으면 아직 마시는 중이다. 다른 활동을 시작해도 앞 활동은 done이 될 때까지 이어진다.",
    "- 사람이 다시 보이면 지금 보이는 대로 활동마다 다시 답한다. 안 보이던 동안 없어진 줄(«end <줄>»)도 본다: 예를 들어 [지금 상태]에 drinking ongoing이 있는데 컵이 없어졌으면 drinking done이다.",
    "- 사람이 보이고 어떤 활동의 상태가 관찰로 분명하면 그 활동을 빼지 말고 그 상태를 답한다.",
    "- 사람이 안 보이거나 어떤 활동의 상태를 관찰로 가릴 수 없으면 그 활동은 답하지 않는다. 답할 활동이 하나도 없으면 빈 목록 []이다.",
    "",
    "# 할 일 2: 트리거 고르기",
    `- 트리거 목록에서 하나, 또는 «${NOTHING}». 괄호는 관찰 글로 알아내는 기준이다.`,
    "- 카메라 트리거는 장면그래프의 변화 하나다: 관계 줄이 생기거나 없어짐, 또는 속성 값이 바뀜(사람이 있는 방, 물건 내용물). 괄호에서 cup_N은 컵·병·캔 번호(예: cup_2), food_N은 음식·그릇 번호, <furniture>는 가구 낱말, <room>은 방 이름이다.",
    ...rules,
    "- 그 밖에는 «(새로)»가 붙은 줄에 나온 변화만 트리거로 고른다. 앞에서 이미 판단한 줄(«(새로)» 없음)로는 고르지 않는다. 같은 일을 두 번 세지 않기 위해서다.",
    `- «(새로)» 줄 가운데 트리거에 맞는 것이 여러 개면 하나만 고른다. 사람이 자리를 떠나거나 돌아오는 것, 물건을 넣는 것, 활동이 시작되거나 멈추는 것처럼 상태를 바꾸는 변화를 먼저 고른다. 사람이 물건을 놓는 것과 그 물건이 간 곳이 같은 때 함께 보이면(holding 끝과 inside·placed_on 시작) 간 곳을 고른다. 맞는 것이 없으면 «${NOTHING}».`,
    "",
    "# 할 일 3: 근거 적기",
    "- 카메라 트리거를 고르면 그 트리거를 고른 변화를 줄에 적힌 낱말 그대로 근거로 적는다.",
    '  · 관계가 생기거나 없어짐: {"subject": "person", "relation": "holding", "object": "cup_2", "change": "start"}',
    '  · 속성 값이 바뀜: {"class": "person", "attribute": "place", "from": "living", "to": "not_visible"} (from은 바뀌기 전 값, 속성은 place·contents·vision)',
    `- «${NOTHING}»이나 들은 말 트리거면 근거는 null이다.`,
    "- 로봇 코드가 근거를 트리거 정의·관찰 줄과 견준다. 맞지 않으면 그 트리거는 버린다.",
    "",
    "# 기억은 참고",
    "- [사용자 FSM]은 참고용이다. FSM에 나온 트리거가 관찰에 맞으면 그 이름을 쓴다. 하지만 FSM에 없는 트리거라도 관찰에 맞으면 고른다. 그 기록이 밤에 FSM을 고치는 재료가 된다.",
    "- FSM 화살표의 행동이 그럴듯해 보인다는 까닭으로 관찰에 없는 트리거를 고르지 않는다.",
    "",
    "# 답",
    "- observation: 지금 장면을 한 문장으로(사람, 사람이 다루는 물건, 바뀐 것 중심).",
    "- reasoning: 활동마다 상태와 트리거를 고른 까닭을 한 문장으로(어느 줄 때문인지).",
    "- JSON 하나로만 답한다(설명·마크다운 없이):",
    `{"observation": "<한 문장>", "reasoning": "<한 문장>", "state": ["<활동마다 상태 하나>", "..."], "trigger": "<트리거 또는 ${NOTHING}>", "evidence": <근거 또는 null>}`,
  ].join("\n");
}

export class TriggerPicker {
  /** 직전 판단에서 다룬, 「(새로)」를 가릴 줄들. */
  private seen = new Set<string>();
  /** 앞서 고른 카메라 Trigger의 시각: 뒤에 고른 변화는 이보다 이르지 않다(FSM이 사건을 고른 차례대로 받는다). */
  private lastAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly llm: Pick<FsmLlm, "complete">,
    private readonly lists: PickLists,
    private readonly o: { offsetMinutes?: number; timeoutMs?: number; lang?: Lang } = {},
  ) {}

  /** 「(새로)」를 가릴 줄: 시각으로 시작하는 start·end 줄과 들은 말 줄(남아 있는 동안 글이 같다). [ongoing] 줄은 (N초)가 2초마다 바뀌어 가리지 않는다. */
  private static watched(line: string): boolean {
    return /^\d{2}:\d{2}:\d{2} /.test(line);
  }

  /** 직전 글에 없던 줄에 「(새로) 」를 붙인 관찰 글. */
  marked(text: string): string {
    const tag = this.o.lang === "en" ? "(new)" : "(새로)";
    return text.trim().split(/\r?\n/).map((l) => (TriggerPicker.watched(l) && !this.seen.has(l) ? `${tag} ${l}` : l)).join("\n");
  }

  messages(text: string, current: string | readonly string[], fsm?: UserFsm): LlmMessage[] {
    const lang = this.o.lang ?? "ko";
    const has = fsm && fsm.states.length;
    const currentState = typeof current === "string" ? current : current.join(", ");
    const user = lang === "en"
      ? [`[Current state] ${currentState}`, `[User FSM] ${has ? fsmText(fsm, lang) : "(none yet)"}`, "[Observation] (\"(new)\" marks lines that arrived after your previous judgment)", this.marked(text) || "(none)"]
      : [`[지금 상태] ${currentState}`, `[사용자 FSM] ${has ? fsmText(fsm, lang) : "(아직 없음)"}`, "[관찰] («(새로)»는 직전 판단 뒤에 새로 들어온 줄)", this.marked(text) || "(없음)"];
    return [{ role: "system", content: systemPrompt(lang, this.lists) }, { role: "user", content: [{ type: "text", text: user.join("\n") }] }];
  }

  /** t 시각의 판단 글을 받아 LLM에게 묻고, run.ts에 넘길 카메라 결과를 돌려준다. LLM이 실패하면 상태는 unknown이고, 트리거는 코드가 찾은 변화 또는 none. */
  async pick(text: string, t: number, current: string | readonly string[], fsm?: UserFsm): Promise<Picked> {
    const rejected: string[] = [];
    let raw: string | null = null;
    let state = UNKNOWN_STATE;
    const states: string[] = [];
    const watched = text.trim().split(/\r?\n/).filter(TriggerPicker.watched);
    // 코드가 내는 Trigger도 이 판단의 목록 안에서만이다
    const listed = new Set(this.lists.triggers.map((x) => x.name));
    const found = cameraChanges(watched.filter((l) => !this.seen.has(l)), text).filter((c) => listed.has(c.def.name));
    const messages = this.messages(text, current, fsm);
    let answer: { state?: unknown; trigger?: unknown; evidence?: unknown } | null = null;
    try {
      raw = await this.llm.complete(messages, GENERATION, "predictor", this.o.timeoutMs ?? 10_000);
      const body = raw.match(/\{[\s\S]*\}/)?.[0];
      try { answer = body ? JSON.parse(body) : null; } catch { answer = null; }
      if (!answer) rejected.push("답이 JSON이 아니다");
    } catch (e) {
      rejected.push(`LLM 실패: ${(e as Error).message}`);
    }
    // LLM이 고른 것: 코드가 찾은 변화 하나, 또는 정의가 없는 말·가전 Trigger
    let said: CameraChange | string | null = null;
    if (answer) {
      if (Array.isArray(answer.state)) {
        // 활동마다 하나(명세 6·7): unknown은 말없이 빼고, 목록 밖·같은 활동의 둘째는 버린다
        for (const x of answer.state as unknown[]) {
          if (x === UNKNOWN_STATE) continue;
          if (typeof x !== "string" || !this.lists.states.includes(x)) rejected.push(`목록에 없는 상태: ${String(x)}`);
          else if (states.some((y) => activityOf(y) === activityOf(x))) rejected.push(`한 활동에 상태가 둘: ${x}`);
          else states.push(x);
        }
      } else if (answer.state === UNKNOWN_STATE || (typeof answer.state === "string" && this.lists.states.includes(answer.state))) state = answer.state;
      else rejected.push(`목록에 없는 상태: ${String(answer.state)}`);
      const names = [NOTHING, ...this.lists.triggers.map((x) => x.name)];
      const def = typeof answer.trigger === "string" ? DEFS.get(answer.trigger) : undefined;
      const problem = def ? evidenceProblem(def, answer.evidence, text) : null;
      if (typeof answer.trigger !== "string" || !names.includes(answer.trigger)) rejected.push(`목록에 없는 트리거: ${String(answer.trigger)}`);
      else if (problem) rejected.push(problem);
      else if (def) said = found.find((c) => c.def === def && sameChange(c.evidence, answer!.evidence)) ?? (rejected.push(`새 줄에 없는 변화로 고른 «${def.name}»`), null);
      else if (answer.trigger !== NOTHING) said = answer.trigger;
    }
    const chosen = said ?? found[0] ?? null;
    // 고르지 않은 변화의 줄은 다음 판단에서도 「(새로)」다. LLM이 답하지 못한 판단의 들은 말 줄도 그렇다.
    const left = new Set(found.filter((c) => c !== chosen).flatMap((c) => c.lines));
    if (answer || chosen) this.seen = new Set(watched.filter((l) => !left.has(l) && (answer || /^\d{2}:\d{2}:\d{2} (start|end) /.test(l) || this.seen.has(l))));
    const trigger = chosen === null ? NOTHING : typeof chosen === "string" ? chosen : chosen.def.name;
    const change = chosen !== null && typeof chosen !== "string" ? chosen : null;
    const evidence = change?.evidence;
    // 카메라 Trigger의 시각은 그 변화가 난 시각(판단 글 줄 시각)이다: 판단은 한 번에 하나라 변화가 적힌 사진보다 늦은 사진에서 고를 수 있고,
    // FSM 시각(타이머 시작 · Timeout · Stop_Timer 차례)은 변화가 난 시각으로 센다. 판단 글 시간대를 모르면 사진 시각이다
    // 남아 있던 옛 변화를 뒤 판단에서 골랐으면(실제 04-4 34.7초에 고른 29.6초 줄) 앞서 고른 변화 시각이다
    const at = change && this.o.offsetMinutes !== undefined ? Math.min(t, Math.max(this.lastAt, lineMs(change.sec, t, this.o.offsetMinutes))) : t;
    if (trigger !== NOTHING) this.lastAt = Math.max(this.lastAt, at);
    return { result: { t: at, trigger, ...(evidence ? { evidence } : {}), ...(states.length === 1 ? { state: states[0] } : states.length > 1 ? { states } : state === UNKNOWN_STATE ? {} : { state }) }, raw, rejected };
  }
}
