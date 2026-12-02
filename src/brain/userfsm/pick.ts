// 4단계: 2초마다 판단 글(최근 10초, keyword 쪽 src/brain/keyword/text.ts KeywordGraph가 만든다)을 받아 LLM에게 「지금 상태 + 트리거」를 묻는다.
// 판단 글은 사진 AI가 사진 한 장마다 바로 답한 장면그래프다(2026-12-02 사용자 결정, keyword 쪽 PR #6): 사람 줄 {person}{방}, 물건·가전 줄 {물건}{상태}{방},
// 관계 줄 {person}{관계}{대상}(자세 sitting_on·lying_on·standing_at도 관계, 쓰러짐 의심은 {person}{fallen_on}{floor}). 장소는 사람·물건 모두 방이다. 낱말은 영어.
// 답은 run.ts(UserFsmRunner.camera)에 넘긴다. LLM은 정오 쪽 PamLlm을 고치지 않고 빌려 쓴다(생각하기 끔).
// 지시문에는 행동 이름·사용자 습관을 넣지 않는다(정답 누설 방지). 지시문은 한국어판·영어판 두 가지다(lang, 2026-12-02 사용자 결정: 같은 기록으로 견준다).
// 한 장만 보고 믿지 않기는 판단 글이 한다(두 번 이어지면 확정, 두 번 이어 안 나와야 없어짐). 같은 변화를 두 번 세지 않도록, 코드가 「직전에 성공한 판단의 글에 없던
// start·end 줄」에 「(새로)」를 붙이고 그 줄에서만 트리거를 고르게 한다. 시각으로 가르지 않는다: 변화는 몇 초 늦게 알려질 수 있다.
import type { PamLlm } from "../pam/llm.js";
import type { Generation, PamMessage } from "../pam/prompt.js";
import type { Lang, UserFsm } from "./fsm.js";
import { IDLE, NOTHING, SEAT_UNSEEN, type CameraResult } from "./run.js";
import { SEAT_OUT_OF_VIEW, SEAT_VACANT } from "../keyword/text.js";
import { evidenceProblem, TRIGGER_DEFS, type Evidence } from "../keyword/triggers.js";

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
/** 판단 글의 사람 자리 줄은 판단 글을 만드는 쪽(src/brain/keyword/text.ts)에서 가져온다: 두 쪽이 다른 줄을 쓰지 않게. */
export { SEAT_OUT_OF_VIEW, SEAT_VACANT };
/** 카메라 Trigger 정의(온톨로지 변화). 고른 Trigger에 정의가 있으면 근거가 정의와 맞고 판단 글에 그 변화 줄이 있어야 받는다(형식 검사, 결정 4-8).
 *  정의가 없는 말 Trigger는 근거 없이 받는다. */
const DEFS = new Map(TRIGGER_DEFS.map((d) => [d.name, d]));
const GENERATION: Generation = { temperature: 0, enable_thinking: false };

// 낮 지시문은 PAM 논문 판단 지시문(src/brain/pam/prompts/paper/predictor_fsm.txt)을 뼈대로 쓰고(역할·환경·입력·할 일·기억은 참고·
// 관찰 한 문장과 까닭 한 문장을 먼저 쓰고 답), 우리 일(할 일 대신 「지금 상태 + 트리거」를 목록에서 고름, 「(새로)」 줄)을 끼웠다. 영어판은 논문 원문 말투에 가깝게 썼다.
function systemPrompt(lang: Lang, lists: PickLists): string {
  const { states, triggers } = lists;
  const rules = triggers.map((x) => (x.rule ? `  · ${x.name} (${x.rule})` : `  · ${x.name}`));
  if (lang === "en") return [
    "You are the situation-understanding part of a household robot that helps a person at home. Every 2 seconds you pick the person's current state and the one change (trigger) that just happened.",
    "You do not decide what the robot does. The robot's memory (the user FSM) decides that from the state and trigger you pick. So do not ask whether to help; only report accurately what is going on now.",
    "",
    "# Environment",
    "- One person lives in the home. A photo AI writes what the robot's camera sees as a scene graph with fixed words, one photo at a time. You do not see photos; you only read this text.",
    "",
    "# Inputs",
    `- [Current state]: the person's state as the robot knows it now. It starts as "${IDLE}".`,
    "- [User FSM]: the robot's memory: states and \"trigger / action → next state\" arrows. It is a reference (see \"Memory is a reference\").",
    "- [Observation]: the scene graph of about the last 10 seconds. It only holds what each photo showed; it never names the activity. Line shapes:",
    "  · Person line {person}{room}: the room the person is in, e.g. {person}{kitchen}.",
    `    When the person is not visible: {person}{left_seat}{room} (the spot where the person was is in view and empty), {person}{seat_out_of_view}{room} (that spot is out of the camera view, so unknown), {person}{not_visible}{unknown}. The room is where the person was last seen.`,
    "  · Object line {object}{state}{room}: an object's or appliance's state and the room it is in, e.g. {cup_2}{has_contents}{kitchen}, {tv_living}{screen_on}{living}.",
    "    Object states: has_contents, empty, contents_unknown (the inside cannot be seen, so the contents are unknown; it does NOT mean empty), open, closed, screen_on, screen_off, in_use, not_in_use, water_running, visible (seen, no other state).",
    "    Room: the room name, or unknown. It does not say on which furniture or in the sink.",
    "  · Relation line {person}{relation}{target}: what the person does with that target. No line means no relation.",
    "    Posture: sitting_on, lying_on (the person sits or lies on the target), standing_at (the person stands at the target), fallen_on (a fall is suspected; always {person}{fallen_on}{floor}).",
    "    With objects: holding, drinking_from (the person drinks from it), mouth_on (it touches the lips, other than drinking), pouring_into (liquid is poured into it), rinsing, wiping, stirring, cutting, touching, pressing, reaching_into, looking_at (the person's face points at it).",
    "  · \"HH:MM:SS start <line>\": that line appeared at that time. \"HH:MM:SS end <line>\": that line was gone after that time. Times are photo times and may be earlier than your previous judgment.",
    "  · \"[ongoing] <line> since HH:MM:SS (Ns)\": a line that still holds.",
    "  · \"(new)\" in front of a line: a start/end line that arrived after your previous judgment. The robot's code adds it.",
    "  · \"HH:MM:SS 사람이 말함: 「…」\": words the person said (Korean).",
    "",
    "# Task 1: pick the current state",
    `- One state from this list, or "${UNKNOWN_STATE}": ${states.join(", ")}`,
    "- Read the whole observation (with or without \"(new)\"). The observation never names the activity, so judge it from the relation lines (posture, what the person holds, drinks from, pours into, looks at), the person and object lines (which room, object states) and how they change.",
    "- \"<activity> ongoing\": the observation now shows the person doing that activity.",
    "- \"<activity> done\": the person was doing that activity just before (the current state was its \"ongoing\"), has stopped now, and no other activity has started yet.",
    `- If the person is visible and the activity is clear from the observation, pick that state rather than "${UNKNOWN_STATE}".`,
    `- If the person is not visible, or is visible but the observation cannot tell the activity, answer "${UNKNOWN_STATE}".`,
    "",
    "# Task 2: pick the trigger",
    `- One trigger from this list, or "${NOTHING}", or "${SEAT_UNSEEN}". The text in brackets is how to recognise it in the observation.`,
    "- A camera trigger is one change in the scene graph: a relation line starting or ending, or an attribute value changing (the person's room, an object's contents). In the brackets, cup_N is a cup, bottle or can id such as cup_2, food_N a food or bowl id, <furniture> a furniture word and <room> a room name.",
    ...rules,
    `- If a ${SEAT_OUT_OF_VIEW} line is present, the trigger is "${SEAT_UNSEEN}". Without that line, never pick "${SEAT_UNSEEN}".`,
    "- Otherwise pick a trigger only from a change in a line marked \"(new)\". Do not pick from lines already judged (without \"(new)\"), so the same change is not counted twice.",
    `- If several "(new)" lines match triggers, pick one. Prefer changes that move the state: the person leaving or coming back, putting an object somewhere, an activity starting or stopping. If nothing matches, "${NOTHING}".`,
    "",
    "# Task 3: write the evidence",
    "- For a camera trigger, write the change you picked it from, with the words exactly as in that line:",
    '  · a relation starting or ending: {"subject": "person", "relation": "holding", "object": "cup_2", "change": "start"}',
    '  · an attribute value changing: {"class": "person", "attribute": "place", "from": "living", "to": "not_visible"} (from is the value before; attributes are place, contents, vision)',
    `- For ${NOTHING}, ${SEAT_UNSEEN} or a trigger from spoken words, the evidence is null.`,
    "- The robot's code checks the evidence against the trigger and the observation lines. A trigger whose evidence does not match is dropped.",
    "",
    "# Memory is a reference",
    "- [User FSM] is only a reference. If a trigger in the FSM matches the observation, use that name. A trigger that is not in the FSM may still be picked when it matches the observation; that record is what the FSM is revised from at night.",
    "- Never pick a trigger the observation does not show just because an FSM arrow's action looks plausible.",
    "",
    "# Answer",
    "- observation: the current scene in one sentence (the person, the objects they handle, what changed).",
    "- reasoning: one sentence on why you picked this state and trigger (which lines).",
    "- Answer with one JSON object only (no explanation, no markdown):",
    `{"observation": "<one sentence>", "reasoning": "<one sentence>", "state": "<state or ${UNKNOWN_STATE}>", "trigger": "<trigger, ${NOTHING} or ${SEAT_UNSEEN}>", "evidence": <evidence or null>}`,
  ].join("\n");
  return [
    "너는 집 안 생활을 돕는 가사 로봇의 «상황 판단» 부분이다. 2초마다 사람의 지금 상태 하나와, 방금 새로 일어난 변화(트리거) 하나를 고른다.",
    "로봇이 무엇을 할지는 네가 정하지 않는다. 네가 고른 상태와 트리거를 보고 로봇의 기억(사용자 FSM)이 정한다. 그러니 «도와야 하나»가 아니라 «지금 무슨 일이 있나»만 정확히 고른다.",
    "",
    "# 환경",
    "- 한 사람이 사는 집이다. 로봇 카메라가 본 것을 사진 AI가 사진 한 장마다 정해진 낱말의 장면그래프로 적어 준다. 너는 사진을 보지 않고 이 글만 본다. 낱말은 영어 그대로다.",
    "",
    "# 입력",
    `- [지금 상태]: 로봇이 지금 알고 있는 사람의 상태. 맨 처음은 «${IDLE}»다.`,
    "- [사용자 FSM]: 로봇의 기억. 상태와 «트리거 / 행동 → 갈 상태» 화살표. 참고용이다(아래 «기억은 참고»).",
    "- [관찰]: 최근 약 10초의 장면그래프. 사진마다 보인 것만 적혀 있다(무슨 활동을 하는지는 적혀 있지 않다). 줄 모양은 이렇다.",
    "  · 사람 줄 {person}{방}: 사람이 있는 방. 예: {person}{kitchen}.",
    `    사람이 안 보이면 {person}{left_seat}{방}(사람이 있던 자리는 보이는데 사람이 없음), {person}{seat_out_of_view}{방}(사람이 있던 자리가 카메라 밖이라 모름), {person}{not_visible}{unknown}. 방은 사람을 마지막으로 본 방이다.`,
    "  · 물건 줄 {물건}{상태}{방}: 물건·가전의 상태와 그것이 있는 방. 예: {cup_2}{has_contents}{kitchen}, {tv_living}{screen_on}{living}.",
    "    물건 상태: has_contents(내용물 있음), empty(비었음), contents_unknown(안쪽이 안 보여 내용물을 모름. 비었다는 뜻이 아니다), open·closed(열림·닫힘), screen_on·screen_off(화면 켜짐·꺼짐), in_use·not_in_use(작동 중·꺼짐), water_running(물이 흐름), visible(다른 상태 없이 보임).",
    "    방: 방 이름, 모르면 unknown. 어느 가구 위인지, 싱크대 안인지는 적지 않는다.",
    "  · 관계 줄 {person}{관계}{대상}: 사람이 그 대상에 하는 일. 줄이 없으면 그 관계가 없다.",
    "    자세: sitting_on(그 위에 앉음), lying_on(그 위에 누움), standing_at(그 앞에 서 있음), fallen_on(쓰러짐 의심, 늘 {person}{fallen_on}{floor}).",
    "    물건과: holding(들고 있음), drinking_from(그것으로 마심), mouth_on(마시는 것 말고 입에 댐), pouring_into(그 그릇에 따름), rinsing(헹굼), wiping(닦음), stirring(휘젓기·뜨기), cutting(자름), touching(만짐), pressing(누름), reaching_into(손을 넣음), looking_at(얼굴이 그쪽을 향함).",
    "  · «HH:MM:SS start <줄>»: 그 시각에 그 줄이 생김. «HH:MM:SS end <줄>»: 그 시각 뒤로 그 줄이 없어짐. 시각은 사진 시각이라 직전 판단보다 앞 시각일 수 있다.",
    "  · «[ongoing] <줄> since HH:MM:SS (N초)»: 지금도 이어지는 줄.",
    "  · «(새로)»가 앞에 붙은 줄: 직전 판단 뒤에 새로 들어온 start·end 줄. 로봇 코드가 붙인다.",
    "  · «HH:MM:SS 사람이 말함: 「…」»: 들은 말.",
    "",
    "# 할 일 1: 지금 상태 고르기",
    `- 상태 목록에서 하나, 또는 «${UNKNOWN_STATE}»: ${states.join(", ")}`,
    "- 관찰 전체를 본다(«(새로)»와 상관없이). 관찰에는 활동 이름이 없으니, 관계 줄(자세, 무엇을 들고 있는지, 마시는지, 따르는지, 바라보는지)과 사람·물건 줄(어느 방인지, 물건 상태), 그리고 그 변화를 보고 지금 무슨 활동을 하는지 판단한다.",
    "- 「<활동> ongoing」: 그 활동을 하고 있는 것이 지금 관찰로 보인다.",
    "- 「<활동> done」: 바로 앞까지 그 활동을 했는데(지금 상태가 그 활동의 ongoing이었다) 지금은 멈췄고, 아직 다른 활동이 시작되지 않았다.",
    `- 사람이 보이고 무슨 활동인지 관찰로 분명하면 «${UNKNOWN_STATE}»이라고 하지 말고 그 상태를 고른다.`,
    `- 사람이 안 보이거나, 사람은 보이는데 무슨 활동인지 관찰로 가릴 수 없으면 «${UNKNOWN_STATE}»다.`,
    "",
    "# 할 일 2: 트리거 고르기",
    `- 트리거 목록에서 하나, 또는 «${NOTHING}», «${SEAT_UNSEEN}». 괄호는 관찰 글로 알아내는 기준이다.`,
    "- 카메라 트리거는 장면그래프의 변화 하나다: 관계 줄이 생기거나 없어짐, 또는 속성 값이 바뀜(사람이 있는 방, 물건 내용물). 괄호에서 cup_N은 컵·병·캔 번호(예: cup_2), food_N은 음식·그릇 번호, <furniture>는 가구 낱말, <room>은 방 이름이다.",
    ...rules,
    `- ${SEAT_OUT_OF_VIEW} 줄이 있으면 트리거는 «${SEAT_UNSEEN}»이다. 그 줄이 없으면 «${SEAT_UNSEEN}»을 고르지 않는다.`,
    "- 그 밖에는 «(새로)»가 붙은 줄에 나온 변화만 트리거로 고른다. 앞에서 이미 판단한 줄(«(새로)» 없음)로는 고르지 않는다. 같은 일을 두 번 세지 않기 위해서다.",
    `- «(새로)» 줄 가운데 트리거에 맞는 것이 여러 개면 하나만 고른다. 사람이 자리를 떠나거나 돌아오는 것, 물건을 넣는 것, 활동이 시작되거나 멈추는 것처럼 상태를 바꾸는 변화를 먼저 고른다. 맞는 것이 없으면 «${NOTHING}».`,
    "",
    "# 할 일 3: 근거 적기",
    "- 카메라 트리거를 고르면 그 트리거를 고른 변화를 줄에 적힌 낱말 그대로 근거로 적는다.",
    '  · 관계가 생기거나 없어짐: {"subject": "person", "relation": "holding", "object": "cup_2", "change": "start"}',
    '  · 속성 값이 바뀜: {"class": "person", "attribute": "place", "from": "living", "to": "not_visible"} (from은 바뀌기 전 값, 속성은 place·contents·vision)',
    `- «${NOTHING}», «${SEAT_UNSEEN}», 들은 말 트리거면 근거는 null이다.`,
    "- 로봇 코드가 근거를 트리거 정의·관찰 줄과 견준다. 맞지 않으면 그 트리거는 버린다.",
    "",
    "# 기억은 참고",
    "- [사용자 FSM]은 참고용이다. FSM에 나온 트리거가 관찰에 맞으면 그 이름을 쓴다. 하지만 FSM에 없는 트리거라도 관찰에 맞으면 고른다. 그 기록이 밤에 FSM을 고치는 재료가 된다.",
    "- FSM 화살표의 행동이 그럴듯해 보인다는 까닭으로 관찰에 없는 트리거를 고르지 않는다.",
    "",
    "# 답",
    "- observation: 지금 장면을 한 문장으로(사람, 사람이 다루는 물건, 바뀐 것 중심).",
    "- reasoning: 상태와 트리거를 고른 까닭을 한 문장으로(어느 줄 때문인지).",
    "- JSON 하나로만 답한다(설명·마크다운 없이):",
    `{"observation": "<한 문장>", "reasoning": "<한 문장>", "state": "<상태 또는 ${UNKNOWN_STATE}>", "trigger": "<트리거, ${NOTHING} 또는 ${SEAT_UNSEEN}>", "evidence": <근거 또는 null>}`,
  ].join("\n");
}

export class TriggerPicker {
  /** 직전에 성공한 판단의 글에 있던, 「(새로)」를 가릴 줄들. */
  private seen = new Set<string>();

  constructor(
    private readonly llm: Pick<PamLlm, "complete">,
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

  messages(text: string, currentState: string, fsm?: UserFsm): PamMessage[] {
    const lang = this.o.lang ?? "ko";
    const has = fsm && fsm.states.length;
    const user = lang === "en"
      ? [`[Current state] ${currentState}`, `[User FSM] ${has ? fsmText(fsm, lang) : "(none yet)"}`, "[Observation] (\"(new)\" marks lines that arrived after your previous judgment)", this.marked(text) || "(none)"]
      : [`[지금 상태] ${currentState}`, `[사용자 FSM] ${has ? fsmText(fsm, lang) : "(아직 없음)"}`, "[관찰] («(새로)»는 직전 판단 뒤에 새로 들어온 줄)", this.marked(text) || "(없음)"];
    return [{ role: "system", content: systemPrompt(lang, this.lists) }, { role: "user", content: [{ type: "text", text: user.join("\n") }] }];
  }

  /** t 시각의 판단 글을 받아 LLM에게 묻고, run.ts에 넘길 카메라 결과를 돌려준다. 실패하면 상태는 unknown, 트리거는 none. */
  async pick(text: string, t: number, currentState: string, fsm?: UserFsm): Promise<Picked> {
    const rejected: string[] = [];
    let raw: string | null = null;
    let state = UNKNOWN_STATE;
    let trigger = NOTHING;
    let evidence: Evidence | undefined;
    try {
      raw = await this.llm.complete(this.messages(text, currentState, fsm), GENERATION, "predictor", this.o.timeoutMs ?? 10_000);
      const body = raw.match(/\{[\s\S]*\}/)?.[0];
      let answer: { state?: unknown; trigger?: unknown; evidence?: unknown } | null = null;
      try { answer = body ? JSON.parse(body) : null; } catch { answer = null; }
      if (!answer) rejected.push("답이 JSON이 아니다");
      else {
        this.seen = new Set(text.trim().split(/\r?\n/).filter(TriggerPicker.watched));
        if (answer.state === UNKNOWN_STATE || (typeof answer.state === "string" && this.lists.states.includes(answer.state))) state = answer.state;
        else rejected.push(`목록에 없는 상태: ${String(answer.state)}`);
        const names = [NOTHING, SEAT_UNSEEN, ...this.lists.triggers.map((x) => x.name)];
        const def = typeof answer.trigger === "string" ? DEFS.get(answer.trigger) : undefined;
        const problem = def ? evidenceProblem(def, answer.evidence, text)
          : answer.trigger === SEAT_UNSEEN && !text.includes(SEAT_OUT_OF_VIEW) ? `«${SEAT_OUT_OF_VIEW}» 줄이 없는데 고른 «${SEAT_UNSEEN}»` : null;
        if (typeof answer.trigger !== "string" || !names.includes(answer.trigger)) rejected.push(`목록에 없는 트리거: ${String(answer.trigger)}`);
        else if (problem) rejected.push(problem);
        else {
          trigger = answer.trigger;
          if (def) evidence = answer.evidence as Evidence;
        }
      }
    } catch (e) {
      rejected.push(`LLM 실패: ${(e as Error).message}`);
    }
    return { result: { t, trigger, ...(evidence ? { evidence } : {}), ...(state === UNKNOWN_STATE ? {} : { state }) }, raw, rejected };
  }
}
