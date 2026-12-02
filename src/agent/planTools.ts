// 에이전트 계획 모드의 도구와 계획 검사. 만든 계획의 모양은 docs/plan-contract.md다.
// 에이전트는 submit_plan 한 번으로 계획 전체를 낸다. 낼 때마다 전체를 새로 검사해 틀리면 틀린 단계마다 번호와 이유를 돌려준다(모델이 고친 전체를 다시 낸다).
// 경로는 모델이 아니라 assemblePlan(src/agent/planShape.ts)이 이동 단계마다 잇는다. 기기를 바꾸는 도구는 계획 모드에 없다:
// 기기 단계는 도구 이름·인자만 적어 두고, 실행 추적(src/act/track/)이 그 단계가 되면 정책(승인 규칙)을 거쳐 부른다.
import { z } from "zod";
import { copyRules } from "../shared/copy.js";
import type { AgentPlan, AgentStep, AgentStepKind, PlanAhead, PlanResult } from "../contract/plan-work.js";
export type { AgentPlan, AgentStep, AgentStepKind, PlanAhead, PlanResult } from "../contract/plan-work.js";
import { ASK_CHOICES } from "../act/prompts.js";
import type { PlanTarget, StepKind, XZ } from "../contract/plan.js";
import { followedId, planIdOf, type Placed, type TaskSpec } from "../act/tasks.js";
import type { DeviceView, DecisionRecord } from "../contract/events.js";
import type { DraftStep, PlanHead } from "./planShape.js";
import { assemblePlan } from "./planShape.js";
import type { WalkWay } from "../layout/index.js";
import type { WorldObject, WorldView } from "../contract/world.js";
import type { RoomSpec } from "../contract/devices.js";
import type { FloorPlan } from "../layout/index.js";
import { ALL_ACTS, CAUTION_LINE, DEVICE_VERB, EXTRA_ITEMS, GOAL, ITEM_CLASS, NOTICES, NOTICE_KEYS, PEEK_TEXT, STEP_ACTS, STEP_COMMAND, STEP_LABEL, STEP_TEXT, TOP_TEXT, noticeLabel, type StepAct } from "../act/labels.js";

const CLEAR_CUP = GOAL.clearCup;
import { KINDS, KIND_ORDER, kindEntry } from "../devices/kinds.js";
import { KIND_LABELS, findTypeRule } from "../devices/index.js";
import { placeName, type PlaceNames } from "../layout/index.js";
import { OBJECT_NAME } from "../world/labels.js";
import { CLASSES, DEVICE_STATES, type DeviceStateKey } from "../world/vocab.js";
import { ConditionSchema, checkCondition, conditionProblems, type Condition, type ConditionHome } from "../world/index.js";
import { RISKY_NAME_PROBLEM, riskyNames } from "./policy.js";
import { PRESS_REMOTE, TOOLS, type ToolDef, type ToolResult } from "./tools.js";
import { HUMAN_KINDS, riskyHand, selfStopWait } from "./plan-rules.js";


/** 에이전트 단계 → 화면 단계 종류(src/contract/plan.ts). */
export const VIEW_KIND: Record<AgentStepKind, StepKind> = { go: "move", pick: "act", place: "act", do: "act", ask: "ask", say: "ask", device: "device", wait: "wait" };

/** 알림 단계에 끝나는 조건이 없으면 이만큼(초) 뒤에 넘긴다. */
export const SAY_HOLD_S = 4;

/** 사람이 고를 수 있는 물건 이름(item): 낱말 표 물건 이름과 시나리오 이름. */
export const STEP_ITEMS = [...new Set([...Object.values(CLASSES).filter((c) => c.role === "object").map((c) => c.label), ...EXTRA_ITEMS])] as [string, ...string[]];

/** 손으로 다루는 가전 동작 → hand_device to. 이 동작은 가전 대상에만, 그 가전의 같은 hand_device와 함께만 쓴다. */
export const HAND_ACT: Partial<Record<StepAct, "on" | "off" | "open" | "close">> = { 켜기: "on", 끄기: "off", 열기: "open", 닫기: "close" };
/** 가전마다 사람이 손으로 할 수 있는 동작. 여기 없는 가전·동작은 버린다(이름 표가 아니라 동작으로 막는다). */
export const DEVICE_ACTS: Partial<Record<string, readonly StepAct[]>> = Object.fromEntries(KIND_ORDER.flatMap((k) => { const h = KINDS[k].hand; return h ? [[k, h]] : []; }));
/** 손 조작 동작의 끝 조건에 쓰는 가전 상태 후보(그 가전에 있는 첫 것). */
const HAND_STATES: Record<"on" | "off" | "open" | "close", readonly DeviceStateKey[]> = {
  on: ["on", "running"], off: ["off", "stopped"], open: ["door_open"], close: ["door_closed"],
};

/** 계획 한도: 단계 수(기본 maxSteps, 행동이 따로 정하면 TaskSpec.maxSteps, 가장 길어도 hardMaxSteps), 단계 종류마다 시간 한도(초), 답 단추 수. */
export const PLAN_LIMITS = {
  maxSteps: 8,
  hardMaxSteps: 14,
  timeoutS: { go: [10, 1800], pick: [10, 1800], place: [10, 1800], do: [10, 1800], ask: [10, 1800], say: [SAY_HOLD_S + 1, 600], device: [10, 600], wait: [10, 14_400] } as Record<AgentStepKind, [number, number]>,
  choices: [2, 3] as [number, number],
};

/** 기기 단계에 쓸 수 있는 도구: 기기를 바꾸는 도구(src/agent/tools.ts). 리모컨 단추(press_remote)는 그 도구를 쓰는 할 일의 계획 도구 모양(REMOTE_STEP_ARGS)에만 넣는다(다른 계획 요청은 그대로다). */
export const DEVICE_TOOLS = Object.keys(DEVICE_VERB).filter((t) => t !== PRESS_REMOTE) as [string, ...string[]];
/** 리모컨 단추(press_remote)를 쓰는 할 일인가(리모컨 단추 누르기). */
export const usesRemote = (task: Pick<TaskInfo, "allow">): boolean => !!task.allow.devices?.tools.includes(PRESS_REMOTE);

/** 기기 단계 until로 결과를 확인할 수 있는 도구와 그 상태(조건 낱말 가전 상태 키). 여기 없는 도구(밝기·냉난방 설정 등)는 상태 하나로 확인하지 못해 until을 받지 않는다. */
export const TOOL_STATES: Record<string, readonly string[]> = {
  turn_on: ["on", "running", "faucet_on", "water_on", "heating_on"], turn_off: ["off", "stopped", "faucet_off", "water_off", "heating_off"],
  start: ["running"], stop: ["stopped"], lock: ["locked"], unlock: ["unlocked"],
};

/** 컵 안 보기 단계의 시간 한도(ms). 이 안에 위에서 본 사진이 모이지 않으면 실패로 닫는다. */
export const TOP_LOOK_MS = 60_000;

/** 대신 물건(ahead.stand)이 있으면 그 물건을 World State 물건 맨 앞에 넣은 계획 맥락(같은 id 물건은 뺀다). 없으면 그대로. */
export function withStand(ctx: PlanContext): PlanContext {
  const stand = ctx.ahead?.stand;
  return stand ? { ...ctx, world: { ...ctx.world, objects: [stand, ...ctx.world.objects.filter((o) => o.id !== stand.id)] } } : ctx;
}

export type TaskInfo = TaskSpec;
/** 평면도 물건 하나(가구·가전·도면 설비): id·종류·방·자리와 이름(name 배치 이름, short 부를 짧은 이름), 싱크볼 가운데(있을 때). */
export interface PlaceInfo { id: string; type: string; room: string | null; position: XZ; name: string; short: string; basin?: XZ }

/** 계획 입력의 평면도 물건(벽·바닥·문·창은 뺀다). 서버(src/server/home/act.ts)와 시험이 같이 쓴다.
 *  name은 배치 이름(없으면 id), short는 부르는 이름(src/layout/names.ts placeName, 없으면 배치 이름). */
export function placesOf(floor: FloorPlan, names: PlaceNames = {}): PlaceInfo[] {
  return [...floor.objects.values()].filter((p) => !/^(walls|floors)$|door|win/.test(p.type)).map((p) => {
    const name = names.layoutName?.(p.id) ?? p.id;
    return { id: p.id, type: p.type, room: p.room, position: p.position, name, short: placeName(p.id, p.type, names) ?? name, ...(p.basin ? { basin: p.basin } : {}) };
  });
}

/** 계획 입력. floor.robot은 손(맞춘 폰 눈) 자리다. placed는 실행 추적이 놓기를 끝낸 물건(이미 치운 것, src/act/robot/steps.ts placed):
 *  입력 물건 줄에 「이미 치움」을 붙이고, 그 물건을 집거나 놓는 단계는 버린다. */
export interface PlanContext {
  decision: DecisionRecord;
  task: TaskInfo;
  world: WorldView;
  floor: FloorPlan;
  places: PlaceInfo[];
  rooms: RoomSpec[];
  devices: DeviceView[];
  nowIso: string;
  placed?: Placed;
  /** 부르는 이름 자료(카탈로그 종류 이름·배치 이름, src/layout/names.ts). [가전] 종류는 devices에서 본다. */
  names?: PlaceNames;
  /** 미리 세운 목표의 계획이면 그 목표(입력에 [미리 세운 목표] 줄, 계획 검사는 목표 물건만 받는다). */
  ahead?: PlanAhead;
  /** 위에서 보기를 하는 집(관찰 흐름이 위에서 본 사진으로 컵 안을 본다, 서버가 넘긴다): 집기 전에 늘 안을 보는 행동(TaskSpec.topLook)의 계획에 컵 안 보기 단계를 넣는다. */
  topLook?: true;
  /** Confirmed preference for the identified resident in this planning snapshot. */
  discardLeftover?: boolean;
  /** 부름에 응하기의 목적지(src/agent/call-target.ts, 코드가 정함). 있으면 입력에 [부름 목적지] 줄을 넣고, 계획 검사는 첫 go가 그 목적지(모르면 후보 중 하나)인 계획만 받는다. */
  call?: import("./call-target.js").CallDestination;
  /** 걷기 길 자료(이동 가능 점 격자·가구 앞자리·방 대기 자리, src/layout/walk-grid.ts walkWay). 없으면 계획 길을 그리지 않는다. */
  way?: WalkWay;
}


/** 단계 하나의 인자(submit_plan steps의 한 칸 + 번호). 종류마다 쓰는 칸은 PlanDraft.add가 본다. */
export const STEP_ARGS = z.object({
  step: z.number().int().min(1).describe("몇 번째 단계인지(1부터). 고칠 때는 같은 번호로 다시 보낸다"),
  kind: z.enum(["go", "pick", "place", "do", "device", "ask", "say", "wait"]).describe("go 이동·pick 집기·place 내려놓기·do 그 자리에서 하는 일(사람이 함), device 가전 조작, ask 질문, say 알림, wait 기다리기"),
  label: z.string().min(1).max(30).optional().describe("device: 화면 단계 이름(예: 건조기 시작). 그 밖의 단계 이름은 서버가 정한다"),
  target: z.string().min(1).optional().describe("go: 평면도 물건 id(방 id 아님, 집으러 가면 그 물건이 놓인 면 id), place: 평면도 id, pick·do: World State 물건 id 또는 평면도 id, device: 가전 id"),
  object: z.string().min(1).optional().describe("pick·place: 든 World State 물건 id"),
  act: z.enum(ALL_ACTS).optional().describe(`사람 단계(go·pick·place·do)마다 꼭 쓴다: ${Object.entries(STEP_ACTS).map(([k, v]) => `${k} ${v.join("·")}`).join(", ")}. 사람에게 하는 말은 서버가 동작·대상·물건으로 만든다`),
  item: z.enum(STEP_ITEMS).optional().describe("물건 이름(목록 안 한국어): 안 보이는 물건·do에서 다루는 것·끝 알림. pick·place가 World State 물건이면 쓰지 않는다(서버가 그 물건 종류 이름으로 부른다)"),
  notice: z.enum(NOTICE_KEYS).optional().describe(`say·wait: 알림·기다리기 열쇠(${NOTICE_KEYS.join("·")}). 폰 글과 화면 이름은 서버가 만든다. 끝은 wait에 쓰지 않는다`),
  question: z.string().min(1).max(60).optional().describe("ask: 짧은 질문, 「?」로 끝남(「주세요」 없이)"),
  choices: z.enum(["clear_keep", "yes_no", "help"]).optional().describe("ask: 답 묶음. clear_keep 치워 주세요·그대로 둬요, yes_no 네·아니요, help 물 한 잔·괜찮아요(부름에 응해 무엇을 도와드릴지 물을 때)"),
  tool: z.enum(DEVICE_TOOLS).optional().describe("device: 기기를 바꾸는 도구 이름"),
  args: z.record(z.string(), z.unknown()).optional().describe("device: 그 도구 인자(device_id 빼고)"),
  hand_device: z.object({ id: z.string().min(1), to: z.enum(["on", "off", "open", "close"]) }).optional()
    .describe("do 켜기·끄기·열기·닫기: 그 대상 가전(id는 target과 같음)과 동작(on·off·open·close). 그 밖의 단계에는 쓰지 않는다"),
  until: z.record(z.string(), z.unknown()).optional().describe(`끝나는 조건: World State 조건 JSON(조건 낱말의 키만). wait에는 꼭. place는 자리 사실 또는 트윈 자리(손에 없음, not in_hand)를 any로 묶고, 그 any와 사람이 들고 있지 않음(not person_holding)을 all로 묶는다. 트윈 자리는 위에 놓기면 놓을 면(target) 위, 안에 넣기(싱크대)면 그 면의 싱크볼 안(part basin). 물건 id 조건({"object": id})은 모두 follow: true(종류 이름 조건·person_holding에는 쓰지 않음)`),
  timeout_s: z.number().int().describe("이 단계 시간 한도(초)"),
  on_timeout: z.enum(["ask", "fail"]).optional().describe("시간이 지나면 ask 계속할지 묻기, fail 실패(기본)"),
});
export type StepArgs = z.infer<typeof STEP_ARGS>;
/** 리모컨 단추 누르기 계획의 단계 칸: 기기 도구에 press_remote를 더한다. */
export const REMOTE_STEP_ARGS = STEP_ARGS.extend({ tool: z.enum([...DEVICE_TOOLS, PRESS_REMOTE]).optional().describe("device: 기기를 바꾸는 도구 이름") });

const isId = (name: string) => /_\d+$/.test(name);
const worldObject = (w: WorldView, id: string): WorldObject | undefined => w.objects.find((o) => o.id === id);

/** 조건 안의 물건 이름(id·종류). */
export function objectNames(c: Condition, out: string[] = []): string[] {
  if ("all" in c) c.all.forEach((x) => objectNames(x, out));
  else if ("any" in c) c.any.forEach((x) => objectNames(x, out));
  else if ("seq" in c) c.seq.forEach((x) => objectNames(x, out));
  else if ("not" in c) objectNames(c.not, out);
  else if ("for_s" in c) objectNames(c.cond, out);
  else if ("object" in c) out.push(c.object);
  return out;
}

/** 종류 이름 물건 조건의 follow를 뺀다: follow는 id 하나를 옮겨 붙은 새 id까지 따라가는 표시라 종류 이름(그 종류 아무거나)에는 뜻이 없다.
 *  모델이 「물건 조건은 follow」를 안 보인 컵 종류에도 붙여 차례를 버리던 것(2026-11-22 실제 모델 4/5판)을 받는다. id 조건은 그대로 둔다. */
export function classWithoutFollow(c: Condition): Condition {
  if ("all" in c) return { ...c, all: c.all.map(classWithoutFollow) };
  if ("any" in c) return { ...c, any: c.any.map(classWithoutFollow) };
  if ("seq" in c) return { ...c, seq: c.seq.map(classWithoutFollow) };
  if ("not" in c) return { ...c, not: classWithoutFollow(c.not) };
  if ("for_s" in c) return { ...c, cond: classWithoutFollow(c.cond) };
  if ("object" in c && c.follow && !isId(c.object)) {
    const { follow: _drop, ...rest } = c;
    return rest as Condition;
  }
  return c;
}

/** 조건 안에서 내용물(facts.contents)을 보는 물건 이름(id·종류): 따르기·채우기가 담는 그릇. */
export function contentsNames(c: Condition, out: string[] = []): string[] {
  if ("all" in c) c.all.forEach((x) => contentsNames(x, out));
  else if ("any" in c) c.any.forEach((x) => contentsNames(x, out));
  else if ("seq" in c) c.seq.forEach((x) => contentsNames(x, out));
  else if ("not" in c) contentsNames(c.not, out);
  else if ("for_s" in c) contentsNames(c.cond, out);
  else if ("object" in c && c.facts && "contents" in c.facts) out.push(c.object);
  return out;
}

/** 조건 안의 「사람이 들고 있음」(person_holding) 물건 이름(id·종류). */
export function heldNames(c: Condition, out: string[] = []): string[] {
  if ("all" in c) c.all.forEach((x) => heldNames(x, out));
  else if ("any" in c) c.any.forEach((x) => heldNames(x, out));
  else if ("seq" in c) c.seq.forEach((x) => heldNames(x, out));
  else if ("not" in c) heldNames(c.not, out);
  else if ("for_s" in c) heldNames(c.cond, out);
  else if ("person_holding" in c) out.push(c.person_holding);
  return out;
}

/** 화면에 그대로 나가는 글: 60자 아래, 화살표·괄호·구현 이름 없음(npm run lint와 같은 규칙). */
function copyProblem(what: string, text: string | undefined): string[] {
  if (text === undefined) return [];
  const hit = copyRules(text);
  return hit.length ? [`${what}: 화면 글 규칙(${hit.join(", ")})에 맞지 않습니다`] : [];
}

interface Added { step: Omit<AgentStep, "id">; at: XZ | null }

/** 계획 한 번의 초안. 도구(planTools)가 쓰고, OpenAI를 부르지 않는 합성 기록(scripts/seed-history.ts)도 같은 검사로 쓴다. */
export const SUBMIT_PLAN = "submit_plan";
/** item 모양 오류에 붙는 고칠 길(지시문: pick·place가 World State 물건이면 item을 쓰지 않는다). */
const ITEM_HINT = "World State 물건을 집거나 놓으면 item을 쓰지 않는다";
/** 틀린 제출의 오류 글 끝에 붙는 다시 내라는 말(차례 기록에는 빼고 남긴다, src/agent/planner.ts). */
export const RESUBMIT_HINT = "계획 전체를 고쳐 submit_plan으로 다시 보내세요.";

export class PlanDraft {
  private readonly added: Added[] = [];
  private done: AgentPlan | null = null;
  /** 틀린 단계가 있으면 그 번호: 고칠 때까지 끝내기를 받지 않는다. */
  private blocked: number | null = null;
  private readonly home: ConditionHome;
  /** 이 계획의 단계 칸 모양(리모컨 단추 누르기면 press_remote를 받는다). */
  readonly stepArgs: typeof STEP_ARGS;

  constructor(readonly ctx: PlanContext) {
    this.stepArgs = usesRemote(ctx.task) ? REMOTE_STEP_ARGS : STEP_ARGS;
    this.home = {
      devices: ctx.devices.map((d) => ({ id: d.id, kind: d.kind, twinAttrs: d.twinAttrs })),
      rooms: ctx.floor.rooms.map((r) => r.id),
      hasPlace: (id) => ctx.floor.objects.has(id),
      hasBasin: (id) => !!ctx.floor.objects.get(id)?.basin,
    };
  }

  get finished(): AgentPlan | null {
    return this.done;
  }

  /** 이 행동 계획의 단계 수 상한. */
  get maxSteps(): number {
    return Math.min(this.ctx.task.maxSteps ?? PLAN_LIMITS.maxSteps, PLAN_LIMITS.hardMaxSteps);
  }

  /** 단계 하나를 검사하고 그 번호(step) 자리에 둔다. 이미 있는 번호면 그 단계와 뒤 단계를 지우고 다시 둔다(고쳐 다시 보낼 때).
   *  틀리면 그 번호부터 지우고 까닭을 돌려준다(모델에게 돌려줄 한국어). 그 뒤 번호는 앞 번호가 없어 받지 않는다. */
  add(raw: unknown): { ok: true; step: number } | { ok: false; error: string } {
    if (this.done) return { ok: false, error: "이미 끝낸 계획입니다." };
    const parsed = this.parse(raw);
    if (typeof parsed === "string") return { ok: false, error: parsed };
    const n = parsed.step;
    if (n > this.maxSteps) return { ok: false, error: `단계는 ${this.maxSteps}개까지입니다.` };
    if (n > this.added.length + 1) return { ok: false, error: `${n}번 앞에 ${this.added.length + 1}번 단계가 없습니다. ${this.added.length + 1}번부터 번호 순서대로 보내세요.` };
    this.added.length = n - 1;
    const r = this.check(parsed);
    if (typeof r === "string") {
      this.blocked = n;
      return { ok: false, error: `${n}번 단계: ${r}.` };
    }
    this.blocked = null;
    this.added.push(r);
    return { ok: true, step: n };
  }



  /** 단계 칸 모양(STEP_ARGS). 틀리면 칸마다 까닭. item이 물건 이름 목록에 없으면 zod 값 목록(36개) 대신 그 값과 고칠 길을 말한다
   *  (2026-11-19 plan1: 값 목록만 받은 모델이 다음 차례에 person_holding 물건까지 「컵」으로 바꿨다). */
  private parse(raw: unknown): StepArgs | string {
    const parsed = this.stepArgs.safeParse(raw);
    if (parsed.success) return parsed.data;
    return parsed.error.issues.map((i) => {
      const where = i.path.join(".") || "(전체)";
      const item = i.code === "invalid_value" && i.path.length === 1 && i.path[0] === "item";
      return item ? `${where}: 물건 이름 목록에 없는 값 ${JSON.stringify((raw as { item?: unknown }).item)}(${ITEM_HINT})` : `${where}: ${i.message}`;
    }).join("; ");
  }

  /** 단계 하나의 모양과 검사(submit). 모양이 틀린 칸이 맨 바깥 칸(번호·종류·시간 한도 말고)뿐이면 그 칸을 뺀 나머지로 단계 검사도 해
   *  같은 단계의 다른 틀린 칸도 함께 말한다(2026-11-19 plan1: item 모양 오류만 받고 act 없음은 다음 차례에야 받았다). 뺀 칸은 「있어야 합니다」로 다시 말하지 않는다. */
  private inspect(raw: Record<string, unknown>): Added | string {
    const shape = this.parse(raw);
    if (typeof shape !== "string") return this.check(shape);
    const fields = [...new Set((this.stepArgs.safeParse(raw).error?.issues ?? []).map((i) => i.path[0]))];
    if (!fields.length || fields.some((f) => typeof f !== "string" || f === "step" || f === "kind" || f === "timeout_s")) return shape;
    const rest = this.stepArgs.safeParse(Object.fromEntries(Object.entries(raw).filter(([k]) => !fields.includes(k))));
    if (!rest.success) return shape;
    const r = this.check(rest.data);
    const more = typeof r === "string" ? r.split("; ").filter((e) => !fields.some((f) => e === `${rest.data.kind}에는 ${String(f)}가 있어야 합니다`)) : [];
    return [shape, ...more].join("; ");
  }

  /** submit_plan: 낼 때마다 계획 전체를 새로 검사한다(앞 제출은 남지 않는다). 단계 번호는 배열 순서다.
   *  틀린 단계마다 번호와 까닭을 모아 「전체를 다시 보내라」를 붙여 한 번에 돌려준다(2026-11-18: 첫 틀린 단계만 돌려주면 집기·놓기가 같은 실수를 해도
   *  고치는 데 단계마다 한 차례씩 들어 모델 차례 3번을 넘겼다). 틀린 단계는 두지 않아, 뒤 단계는 틀린 단계 없이 검사한다. 다 맞으면 끝낸다(finish). */
  submit(raw: unknown): { ok: true; plan: AgentPlan } | { ok: false; error: string } {
    if (this.done) return { ok: true, plan: this.done };
    const again = (e: string) => ({ ok: false as const, error: `${e} ${RESUBMIT_HINT}` });
    const steps = (raw as { steps?: unknown } | null)?.steps;
    if (!Array.isArray(steps) || steps.length === 0) return again("steps에 단계가 없습니다.");
    if (steps.length > this.maxSteps) return again(`단계는 ${this.maxSteps}개까지입니다.`);
    this.added.length = 0;
    this.blocked = null;
    const wrong: string[] = [];
    for (const [i, step] of steps.entries()) {
      const n = i + 1;
      const r = this.inspect({ ...(step && typeof step === "object" ? step : {}), step: n });
      if (typeof r === "string") wrong.push(`${n}번 단계: ${r}.`);
      else this.added.push(r);
    }
    if (wrong.length) {
      this.added.length = 0;
      return again(wrong.join(" "));
    }
    const f = this.finish();
    if (!f.ok) return again(f.error);
    // 모델이 낸 인자 그대로 둔다: 미리 만든 계획을 다른 판단·World State로 다시 낼 때 쓴다(resubmit)
    f.plan.submitted = structuredClone(raw);
    return f;
  }

  /** 계획 전체를 검사하고 끝낸다. */
  finish(): { ok: true; plan: AgentPlan } | { ok: false; error: string } {
    if (this.done) return { ok: true, plan: this.done };
    if (this.added.length === 0) return { ok: false, error: "단계가 없습니다." };
    if (this.blocked !== null) return { ok: false, error: `${this.blocked}번 단계가 틀린 채라 끝내지 않습니다. 그 단계부터 고쳐 다시 더하세요.` };
    const missing = this.ctx.task.allow.need.filter((k) => !this.added.some((a) => a.step.kind === k));
    if (missing.length) return { ok: false, error: `이 할 일(${this.ctx.task.name})에는 ${missing.join(", ")} 단계가 있어야 합니다.` };
    if (this.added.slice(0, -1).some((a) => a.step.kind === "ask")) return { ok: false, error: "질문(ask)은 답으로 갈라지지 않게 마지막 단계에만 둡니다." };
    // 가전 단계는 그 가전 자리에서 사람이 하는 단계(가기·꺼내기·넣기) 뒤에 둔다(사람이 넣기 전에 건조기를 켜지 않게)
    for (const [i, a] of this.added.entries()) {
      const dev = a.step.device?.deviceId;
      const later = dev ? this.added.slice(i + 1).findIndex((b) => HUMAN_KINDS.includes(b.step.kind) && b.step.target === dev) : -1;
      if (later >= 0) return { ok: false, error: `${i + 1}번 가전 단계는 같은 가전 자리에서 사람이 하는 ${i + 2 + later}번 단계 뒤에 둡니다.` };
    }
    // 손으로 켠 위험 목록 가전은 그 뒤에 같은 가전을 끄는 단계가 있어야 한다(켠 채 끝나는 계획을 받지 않는다).
    // 끄는 단계: 같은 가전 hand_device off do, 또는 저절로 꺼지는 가전(등록부 selfStop)이면 그 가전의 꺼짐 기다리기(selfStopWait)
    for (const [i, a] of this.added.entries()) {
      if (!riskyHand(a.step, this.ctx.devices)) continue;
      const dev = a.step.hand!.deviceId;
      const offs = (b: Added) => (b.step.hand?.deviceId === dev && b.step.hand.to === "off") || selfStopWait(b.step, this.ctx.devices) === dev;
      if (!this.added.slice(i + 1).some(offs)) {
        return { ok: false, error: `켠 가전은 계획 안에서 끕니다: ${i + 1}번 단계 뒤에 ${dev}를 끄는 do(hand_device to off)를 두세요.` };
      }
    }
    const { decision, task, floor, nowIso } = this.ctx;
    const id = planIdOf(decision.id);
    const steps: AgentStep[] = this.added.map((a, i) => ({ ...a.step, id: `${id}:${i + 1}` }));
    // 내려놓기 물건은 앞 집기의 World State 물건이다(없으면 그것으로 채움). 집기·내려놓기 조건의 물건도 그 물건이다
    for (const [i, s] of steps.entries()) {
      // 보이는 물건 집기 앞 가기는 그 물건이 놓인 자리(평면도 id)로 간다(2026-11-19 tall plan1: 컵이 식탁 위인데 탁자로 가는 계획이 통과해 다시 검사도 넘고 판이 실패했다).
      // 자리는 계획 안에서 이어 간다: 그 물건을 앞 단계에서 놓았으면 그 놓은 자리, 아니면 World State 면(Codex P2: 전자레인지에 넣었다 꺼내는 계획을 처음 면으로 버렸다)
      const put = s.kind === "pick" && s.object ? steps.slice(0, i).map((x, k) => ({ x, k })).reverse().find(({ x }) => x.kind === "place" && x.object === s.object) : undefined;
      const laid = s.kind === "pick" && s.object ? put?.x.target ?? worldObject(this.ctx.world, s.object)?.surface ?? null : null;
      const go = laid && floor.objects.has(laid) ? steps.slice(0, i).map((x) => x.kind).lastIndexOf("go") : -1;
      // 그 자리로 가는 go가 앞에 없어도 버린다(2026-11-20 wide-mug pfsm12: 미리 만들기 답이 가기 없이 「pick 내리기 cup_0」으로 시작해 식탁으로 가는 명령이 빠졌다).
      // 폰이 이미 그 자리 곁이면 그 go는 바로 끝난다
      if (laid && floor.objects.has(laid) && go < 0) {
        return { ok: false, error: `${i + 1}번에서 집을 물건 ${s.object}이 놓인 자리 ${laid}로 가는 go가 앞에 없습니다. 그 앞에 go(target ${laid})를 두세요.` };
      }
      if (go >= 0 && steps[go]!.target !== laid) {
        return { ok: false, error: `${go + 1}번 go target(${steps[go]!.target})은 ${i + 1}번에서 집을 물건 ${s.object}이 놓인 자리가 아닙니다${put ? `(${put.k + 1}번에서 놓은 자리)` : ""}. 그 자리 ${laid}로 가세요.` };
      }
      // 보이는 물건 집기: 조건이 보는 물건과 들고 있음(person_holding) 물건은 그 물건 id나 그 종류만
      if (s.kind === "pick" && s.object && s.until && [...objectNames(s.until), ...heldNames(s.until)].some((n) => n !== s.object && n !== this.clsOf(s.object!))) {
        return { ok: false, error: `${i + 1}번 집기 until은 집는 물건(${s.object})만 봅니다` };
      }
      // 안 보이는 물건 집기(object 없음): 조건이 보는 물건·든 물건은 이 할 일이 집는 종류여야 한다(병 집기를 컵의 손에 있음으로 끝내지 않게).
      // 집는 종류가 없는 할 일(세탁물 등)은 보지 않는다
      const carry = task.carry ?? task.target;
      const carries = carry ? [carry, ...(task.carryAlso ?? [])] : [];
      if (s.kind === "pick" && !s.object && s.until && carry && [...objectNames(s.until), ...heldNames(s.until)].some((n) => !carries.includes(this.clsOf(n) as never))) {
        return { ok: false, error: `${i + 1}번 집기 until은 집는 물건 종류(${carry})만 봅니다` };
      }
      // 그 자리에서 하는 일: 대상이 World State 물건이면 조건은 그 물건 id만, 평면도 자리면 이 할 일의 대상 종류만 본다(다른 컵을 보고 끝내지 않게)
      // 들고 있음(person_holding) 물건도 같은 기준이다(그 컵에 따르면서 다른 컵을 든 것으로 끝내지 않게)
      if (s.kind === "do" && s.until) {
        const names = [...objectNames(s.until), ...heldNames(s.until)];
        const thing = s.target && worldObject(this.ctx.world, s.target) ? s.target : null;
        if (thing && names.some((n) => n !== thing)) return { ok: false, error: `${i + 1}번 do until은 그 일을 받는 물건(${thing})만 봅니다` };
        if (!thing && task.target && names.some((n) => this.clsOf(n) !== task.target)) return { ok: false, error: `${i + 1}번 do until은 이 할 일의 대상 종류(${task.target})만 봅니다` };
      }
      if (s.kind !== "place") continue;
      const pickStep = steps.slice(0, i).reverse().find((p) => p.kind === "pick");
      const picked = pickStep?.object ?? null;
      if (s.object && picked && s.object !== picked) return { ok: false, error: `${i + 1}번 내려놓기 물건(${s.object})이 앞에서 집은 물건(${picked})과 다릅니다` };
      s.object ??= picked;
      // 계획 때 안 보인 물건을 자리로 집었으면(물 한 잔 가져다주기: 사용자 곁에서 계획하면 주방 컵이 안 보인다) 그 집기 조건이 본 종류만 본다
      const unseenKinds = !s.object && pickStep?.until ? new Set([...objectNames(pickStep.until), ...heldNames(pickStep.until)].filter((n) => !worldObject(this.ctx.world, n))) : null;
      if (s.until && objectNames(s.until).some((n) => n !== s.object && !unseenKinds?.has(n))) return { ok: false, error: `${i + 1}번 내려놓기 until은 든 물건(${s.object ?? "없음"}) id만 봅니다` };
    }
    // 부름 목적지는 코드가 정한다(사용자 방의 관찰 자리 면). 계획 모델이 다른 곳으로 보내면 받지 않는다
    const call = this.ctx.call;
    if (call) {
      const go = steps.find((s) => s.kind === "go")?.target ?? null;
      if (call.target ? go !== call.target : !go || !call.candidates.includes(go))
        return { ok: false, error: call.target
          ? `부름 목적지는 ${call.target}입니다(사용자가 마지막으로 보인 방 ${call.room}). 첫 go target을 ${call.target}로 쓰세요`
          : `사용자 방을 모릅니다. 첫 go target은 후보(${call.candidates.join(", ")}) 중 하나로 쓰세요` };
    }
    // 미리 세운 목표의 계획은 목표 물건만 쓴다: 같은 종류의 다른 World State 물건을 쓰는 단계(물건·대상·끝 조건)는 버린다(컵이 둘이면 다른 컵 계획을 받지 않는다)
    const goal = this.ctx.ahead?.object;
    if (goal) {
      const cls = this.clsOf(goal);
      for (const [i, s] of steps.entries()) {
        const names = [s.object, s.target, ...(s.until ? objectNames(s.until) : [])].filter((n): n is string => !!n && !!worldObject(this.ctx.world, n));
        const other = names.find((n) => n !== goal && this.clsOf(n) === cls);
        if (other) return { ok: false, error: `${i + 1}번 단계: 미리 세운 목표의 물건은 ${goal}입니다(받지 않는 물건: ${other})` };
      }
    }
    // 집기 전에 늘 대상 안을 위에서 본다(TaskSpec.topLook, 위에서 보기를 하는 집 ctx.topLook): 그 종류 물건 첫 집기 바로 앞에 서버가 컵 안 보기 단계를 넣는다.
    // 모델이 쓰지 않는 단계라 빼먹을 수 없고, 미리 만든 계획·다시 내기도 같은 검사를 지나 같은 단계가 든다
    const discard = task.name === "컵 치우기" && this.ctx.discardLeftover === true;
    if (task.topLook && this.ctx.topLook && task.target && !discard) {
      const at = steps.findIndex((s) => s.kind === "pick" && !!s.object && this.clsOf(s.object) === task.target);
      if (at >= 0) {
        const o = steps[at]!.object!;
        const name = OBJECT_NAME[this.clsOf(o) as keyof typeof OBJECT_NAME] ?? this.clsOf(o);
        steps.splice(at, 0, {
          id: "", kind: "do", label: TOP_TEXT.label(name), target: o, object: null, command: PEEK_TEXT.above(name), prompt: null, text: null,
          device: null, hand: null, caution: null, until: null, timeoutMs: TOP_LOOK_MS, onTimeout: "fail", look: "top",
        });
        steps.forEach((s, i) => { s.id = `${id}:${i + 1}`; });
      }
    }
    if (decision.manualCup?.inspectOnly) {
      const look = steps.findIndex(s => s.look === "top");
      const go = steps.slice(0, look).reverse().find(s => s.kind === "go");
      if (look < 0 || !go) return { ok: false, error: "원래 컵으로 가서 안을 볼 수 없어요." };
      steps.splice(0, steps.length, go, steps[look]!);
      steps.forEach((s, i) => { s.id = `${id}:${i+1}`; });
    }
    // 미리 만든 컵 치우기 계획을 그 확인을 한 식탁에서 이어 쓴다: 앞부분(가기 → 위에서 보기)은 확인 계획이 했다
    if (decision.manualCup?.afterInspect) {
      const look = steps.findIndex(s => s.look === "top");
      if (look < 0) return { ok: false, error: "원래 컵 안을 본 다음 단계를 찾을 수 없어요." };
      steps.splice(0, look + 1);
      steps.forEach((s, i) => { s.id = `${id}:${i+1}`; });
    }
    const draft: DraftStep[] = steps.map((s, i) => ({ kind: VIEW_KIND[s.kind], label: s.label, ...this.viewTarget(s, steps[i + 1]) }));
    const head: PlanHead = { id, goal: decision.manualCup?.inspectOnly ? "컵 안 확인" : task.name, judgment: decision.prediction?.reasoning ?? "", source: "brain", dryRun: !steps.some((s) => s.kind === "device"), nowIso };
    this.done = { view: assemblePlan(walkable(floor), head, draft, this.ctx.way), steps, task: task.name };
    return { ok: true, plan: this.done };
  }

  /** 단계 대상의 부를 이름. 평면도 물건·[가전]은 src/layout/names.ts placeName(종류 짧은 이름 → 카탈로그 종류 이름 → 배치 이름 → 가전 종류 이름),
   *  World State 물건은 그 종류 이름. 부를 이름이 없으면 null(id를 폰 글에 쓰지 않는다). */
  private nameOf(id: string | null): string | null {
    if (!id) return null;
    const fp = this.ctx.floor.objects.get(id);
    const names: PlaceNames = { ...this.ctx.names, deviceKind: (x) => this.ctx.devices.find((d) => d.id === x)?.kind };
    if (fp) return placeName(id, fp.type, names);
    const o = worldObject(this.ctx.world, id);
    if (o) return OBJECT_NAME[o.cls] ?? null;
    return this.ctx.devices.some((d) => d.id === id) ? placeName(id, null, names) : null;
  }

  /** 손 조작 동작의 가전 종류: [가전]에 있으면 그 종류. [가전]에 없는 평면도 가전은 열기·닫기만 그 배치 종류의 가전 종류로 본다
   *  (켜기·끄기는 켜기 전 질문이 그 가전을 알아야 해서 [가전]에 있어야 한다). 없으면 undefined. */
  private handKindOf(id: string | null, to: "on" | "off" | "open" | "close"): string | undefined {
    if (!id) return undefined;
    const kind = this.ctx.devices.find((x) => x.id === id)?.kind;
    if (kind) return kind;
    const fp = this.ctx.floor.objects.get(id);
    return fp && (to === "open" || to === "close") ? findTypeRule(fp.type)?.kind : undefined;
  }

  /** World State 물건의 종류 이름(item 기본값). */
  private itemOf(id: string | null): string | null {
    const o = id ? worldObject(this.ctx.world, id) : undefined;
    return o ? OBJECT_NAME[o.cls] ?? null : null;
  }

  /** 손 조작 동작의 끝 조건: 그 가전이 이 단계 뒤에 그 상태가 됨. 문 상태가 없는 가전의 열기·닫기는 그 가전 설비(카메라)의 열림·닫힘 사실(지금 값, 그 가전 방).
   *  둘 다 없으면 null(사람이 「완료」로 넘긴다). */
  private handUntil(id: string, to: "on" | "off" | "open" | "close", kind: string): Condition | null {
    const d = this.ctx.devices.find((x) => x.id === id);
    const key = d ? HAND_STATES[to].find((k) => (d.twinAttrs[DEVICE_STATES[k].attr] ?? []).includes(DEVICE_STATES[k].value)) : undefined;
    if (key) return { device: id, became: key };
    if (to !== "open" && to !== "close") return null;
    const camera = kindEntry(kind)?.camera?.fixture;
    const fixture = camera && (CLASSES[camera].facets as readonly string[]).includes("open") ? camera : undefined;
    if (!fixture) return null;
    const room = this.ctx.floor.objects.get(id)?.room ?? d?.room;
    return { fixture, ...(room ? { room } : {}), facts: { open: to === "open" ? "open" : "closed" } };
  }

  private clsOf(id: string): string {
    return worldObject(this.ctx.world, id)?.cls ?? id.replace(/_\d+$/, "");
  }

  /** 평면도 물건이나 World State 물건의 평면 자리. */
  private placeAt(id: string): XZ | null {
    const fp = this.ctx.floor.objects.get(id);
    if (fp) return fp.position;
    const o = worldObject(this.ctx.world, id);
    return o?.position ? [o.position[0], o.position[2]] : null;
  }

  /** 화면 단계 대상과 이동 목적지. 다음 단계가 자리를 아는 물건 집기(또는 그 물건에 하는 일)면 그 물건 앞까지 간다. */
  private viewTarget(s: Omit<AgentStep, "id">, next: Omit<AgentStep, "id"> | undefined): { target?: PlanTarget; to?: XZ } {
    const fp = s.target ? this.ctx.floor.objects.get(s.target) : undefined;
    if (s.kind === "go" && fp) {
      const at = next?.kind === "pick" ? next.object : next?.kind === "do" ? next.target : null;
      const o = at ? worldObject(this.ctx.world, at) : undefined;
      return { target: { objectId: fp.id, ...(fp.room ? { room: fp.room } : {}) }, to: o?.position ? [o.position[0], o.position[2]] : fp.position };
    }
    const thing = s.kind === "pick" ? s.object : s.kind === "do" ? s.target : null;
    const seen = thing ? worldObject(this.ctx.world, thing) : undefined;
    if (thing && (s.kind === "pick" || seen)) {
      return { target: { objectId: thing, ...(seen?.position ? { position: [seen.position[0], seen.position[2]] as XZ } : {}) } };
    }
    if ((s.kind === "pick" || s.kind === "place" || s.kind === "do") && s.target) return { target: { objectId: s.target } };
    if (s.kind === "device" && s.device) return { target: { deviceId: s.device.deviceId } };
    return {};
  }

  /** 단계 칸이 종류에 맞고 대상·조건·글·시간이 맞는지. 맞으면 실행 단계, 아니면 까닭. */
  private check(a: StepArgs): Added | string {
    const errors: string[] = [];
    const { world, floor, devices } = this.ctx;
    const need = (field: keyof StepArgs, ok: boolean) => { if (!ok) errors.push(`${a.kind}에는 ${field}가 있어야 합니다`); };
    const none = (field: keyof StepArgs) => { if (a[field] !== undefined) errors.push(`${a.kind}에는 ${field}를 쓰지 않습니다`); };
    const human = HUMAN_KINDS.includes(a.kind);
    const allow = this.ctx.task.allow;
    if (!allow.kinds.includes(a.kind)) return `이 할 일(${this.ctx.task.name})에는 ${a.kind} 단계를 쓰지 않습니다. 쓸 수 있는 단계: ${allow.kinds.join(", ")}`;
    // 사람 단계(go·pick·place·do): 모델은 동작(act)·대상·물건(item)만 고른다. 단계 이름·폰 명령은 서버 글 틀(STEP_TEXT)로 만들고 모델이 쓴 문장은 받지 않는다
    if (human) {
      need("act", a.act !== undefined);
      if (a.act && !(STEP_ACTS[a.kind as keyof typeof STEP_ACTS] as readonly string[]).includes(a.act)) {
        errors.push(`${a.kind}에는 act ${a.act}를 쓰지 않습니다. 쓸 수 있는 act: ${STEP_ACTS[a.kind as keyof typeof STEP_ACTS].join(", ")}`);
      }
    } else {
      none("act");
      if (a.kind !== "say") none("item");
    }
    // 단계 이름은 가전 단계(device)만 모델이 쓴다(정책 승인 길이라 위험 가전 이름도 받는다). 알림·기다리기는 열쇠(notice), 질문의 답은 묶음 이름으로 고른다
    if (a.kind === "device") need("label", !!a.label);
    if (a.kind !== "say" && a.kind !== "wait") none("notice");
    // 모델이 쓰는 글은 질문 하나다: 위험 가전 이름이 나오면 버린다
    if (a.question !== undefined && riskyNames(a.question).length) errors.push(`question: ${RISKY_NAME_PROBLEM}`);
    if (a.kind !== "ask") { none("question"); none("choices"); }
    if (a.kind !== "device") { none("tool"); none("args"); }
    if (a.kind !== "pick" && a.kind !== "place") none("object");
    // 손으로 다루는 가전은 그 동작(켜기·끄기·열기·닫기)에만: 같은 대상, 같은 동작이어야 한다
    const handTo = a.act ? HAND_ACT[a.act] : undefined;
    const handKind = a.kind === "do" && handTo ? this.handKindOf(a.target ?? null, handTo) : undefined;
    if (a.kind === "do" && handTo) {
      const kind = handKind;
      if (!kind) errors.push(`손 조작 동작(${a.act})은 가전 대상에만 씁니다: ${a.target ?? "대상 없음"}`);
      else if (!DEVICE_ACTS[kind]?.includes(a.act!)) errors.push(`${KIND_LABELS[kind as keyof typeof KIND_LABELS] ?? kind}에는 ${a.act}를 하지 않습니다. 쓸 수 있는 동작: ${DEVICE_ACTS[kind]?.join(", ") || "없음"}`);
      if (!a.hand_device || a.hand_device.id !== a.target || a.hand_device.to !== handTo) errors.push(`${a.act}에는 hand_device {"id": target, "to": "${handTo}"}가 있어야 합니다(같은 대상, 같은 동작)`);
    } else none("hand_device");
    let target: string | null = a.target ?? null;
    let object: string | null = a.object ?? null;
    // 내려놓기 물건을 쓰지 않으면 같은 계획에서 앞에 집은 물건을 이어받는다(안내 글 물건과 추적 물건이 같은 물건이 되게)
    if (a.kind === "place" && !object) object = [...this.added].reverse().find((x) => x.step.kind === "pick")?.step.object ?? null;
    const live = (id: string) => { const o = worldObject(world, id); return o && o.status !== "gone" ? o : undefined; };
    // 실행 추적이 놓기를 끝낸 물건(입력 줄 「이미 치움」)은 다시 집거나 놓지 않는다(실행 전 검사가 막아 계획이 끝나 버린다)
    const putAway = (id: string | null) => { if (id && this.ctx.placed?.has(id)) errors.push(`이미 치운 물건입니다(앞 계획이 놓기를 끝냄): ${id}. 「이미 치움」이 없는 물건을 쓰세요`); };
    // 집는 물건 종류: 따로 정한 것(carry, 채워 주기의 병)이 없으면 그 할 일의 대상 종류다
    const carry = this.ctx.task.carry ?? this.ctx.task.target;
    // 더 집는 종류(carryAlso, 물 한 잔 가져다주기의 컵)도 집고 내려놓을 수 있다
    const carries: readonly string[] = carry ? [carry, ...(this.ctx.task.carryAlso ?? [])] : [];
    switch (a.kind) {
      case "go":
        need("target", !!target);
        if (target && !floor.objects.has(target)) {
          // 그 방 물건 목록 맨 앞에 World State 물건이 놓인 면을 둔다(2026-11-19 tall plan1: 앞 8개에 식탁이 없어 컵이 없는 탁자로 갔다)
          const laid = new Set(world.objects.flatMap((o) => (o.status !== "gone" && o.surface ? [o.surface] : [])));
          const inRoom = floor.rooms.some((r) => r.id === target)
            ? [...floor.objects.values()].filter((o) => o.room === target).map((o) => o.id).sort((x, y) => Number(laid.has(y)) - Number(laid.has(x))) : [];
          errors.push(`go target은 평면도 물건 id여야 합니다(방 id 아님): ${target}${inRoom.length ? `. 그 방 물건: ${inRoom.slice(0, 8).join(", ")}` : ""}`);
        }
        break;
      case "pick":
        need("target", !!target);
        // 내리기는 물건을 내릴 자리(선반·인덕션)가 target이다: 보이는 물건 자신이면 「컵을 컵에서 내려 주세요」가 된다(2026-11-20 wide-mug pfsm12)
        if (a.act === "내리기" && target && live(target)) errors.push(`pick 내리기 target은 물건을 내릴 자리(평면도 id)입니다. ${target}은 보이는 물건이니 그 자리에서 집으면 들기를 쓰세요`);
        if (target && live(target)) object ??= target;
        else if (target && !floor.objects.has(target)) errors.push(`pick target은 보이는 World State 물건 id나 평면도 id여야 합니다: ${target}`);
        if (object && !live(object)) errors.push(`보이는 World State 물건이 아닙니다: ${object}`);
        // 안 보이는 물건(냉장고 안 병)은 그 할 일이 받을 때만(carryUnseen) 평면도 자리로 집는다
        if (carry && (object ? !carries.includes(worldObject(world, object)?.cls ?? "") : !this.ctx.task.carryUnseen)) errors.push(`이 할 일은 ${carries.join("·")} 물건을 집습니다`);
        putAway(object);
        break;
      case "place":
        need("target", !!target);
        if (target && !floor.objects.has(target)) errors.push(`place target은 평면도 id여야 합니다: ${target}`);
        if (object && !worldObject(world, object)) errors.push(`World State 물건이 아닙니다: ${object}`);
        if (object && carry && !carries.includes(worldObject(world, object)?.cls ?? "")) errors.push(`이 할 일은 ${carries.join("·")} 물건을 내려놓습니다`);
        putAway(object);
        break;
      case "do":
        need("target", !!target);
        // 손 조작 동작(켜기·끄기·열기·닫기)은 [가전] id도 대상으로 받는다(평면도에 없는 가전)
        if (target && !live(target) && !floor.objects.has(target) && !(handKind && devices.some((x) => x.id === target))) errors.push(`do target은 보이는 World State 물건 id나 평면도 id여야 합니다: ${target}`);
        if (target && live(target) && this.ctx.task.target && live(target)!.cls !== this.ctx.task.target) errors.push(`이 할 일은 ${this.ctx.task.target} 물건에 합니다`);
        putAway(target);

        break;
      case "device": {
        need("target", !!target);
        need("tool", !!a.tool);
        const d = target ? devices.find((x) => x.id === target) : undefined;
        if (target && !d) errors.push(`이 집에 없는 가전입니다: ${target}`);
        if (a.args && Object.hasOwn(a.args, "device_id")) errors.push("args에 device_id를 쓰지 않습니다. 가전은 target 하나로 정합니다");
        const ok = allow.devices;
        if (d && ok && !ok.kinds.includes(d.kind)) errors.push(`이 할 일에는 ${d.kind} 가전을 쓰지 않습니다. 쓸 수 있는 가전: ${ok.kinds.join(", ")}`);
        if (a.tool && ok && !ok.tools.includes(a.tool)) errors.push(`이 할 일에는 ${a.tool} 도구를 쓰지 않습니다. 쓸 수 있는 도구: ${ok.tools.join(", ")}`);
        if (!ok) errors.push("이 할 일에는 가전 단계를 쓰지 않습니다");
        if (a.tool === PRESS_REMOTE && d) {
          const buttons = d.remote?.buttons;
          const button = a.args?.button;
          if (!buttons) errors.push(`${d.id}에는 등록한 리모컨이 없습니다`);
          else if (typeof button === "string" && !buttons.includes(button)) errors.push(`리모컨에 「${button}」 단추가 없습니다. 있는 단추: ${buttons.join(", ")}`);
        }
        const tool = a.tool ? TOOLS.find((t) => t.name === a.tool) : undefined;
        if (tool && d) {
          const parsed = tool.schema.safeParse({ ...(a.args ?? {}), device_id: d.id });
          if (!parsed.success) errors.push(`${a.tool} 인자: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
        }
        break;
      }
      case "ask": {
        none("target");
        need("question", !!a.question);
        need("choices", !!a.choices);
        if (a.question && !/\?$/.test(a.question.trim())) errors.push("question은 「?」로 끝나야 합니다");
        // 질문은 묻는 말이다: 사람에게 하는 부탁(「주세요」)을 섞지 않는다
        if (a.question && /주세요/.test(a.question)) errors.push("question에는 「주세요」를 쓰지 않습니다(묻는 말만)");
        break;
      }
      case "say":
        none("target");
        need("notice", !!a.notice);
        break;
      case "wait":
        need("until", a.until !== undefined);
        need("notice", !!a.notice);
        if (a.notice && !NOTICES[a.notice]?.wait) errors.push(`wait에 쓰지 않는 notice입니다: ${a.notice}. 쓸 수 있는 것: ${NOTICE_KEYS.filter((k) => NOTICES[k]!.wait).join(", ")}`);
        break;
    }
    let until: Condition | null = null;
    // 손 조작 동작(켜기·끄기·열기·닫기)의 끝 조건은 서버가 만든다: 모델 until은 보지도 쓰지도 않는다
    if (a.until !== undefined && !(a.kind === "do" && handTo)) {
      const c = ConditionSchema.safeParse(a.until);
      if (!c.success) errors.push(`until이 조건 낱말 모양이 아닙니다: ${conditionProblems(a.until).slice(0, 3).join("; ")}`);
      else {
        until = classWithoutFollow(c.data);
        const bad = checkCondition(until, this.home);
        errors.push(...bad.map((e) => `until: ${e}`));
        if (bad.some((e) => e.startsWith("물건 종류나 id가 아님"))) errors.push("World State 물건 종류에 없는 것(세탁물 등)은 until 없이 두면 사람이 「완료」로 넘깁니다");
        for (const name of objectNames(until)) if (isId(name) && !worldObject(world, name)) errors.push(`until: World State에 없는 물건 id: ${name}`);
      }
      // 기기 결과를 확인하는 조건은 그 가전의 상태 하나이고, 그 도구가 만드는 상태다(다른 가전·종류·시간으로 확인을 건너뛰지 않게)
      if (until && a.kind === "device") {
        const states = a.tool ? TOOL_STATES[a.tool] : undefined;
        if (!states) errors.push(`${a.tool} 결과는 상태 하나로 확인하지 못해 until을 쓰지 않습니다`);
        else if (!("device" in until && "state" in until && until.device === target && states.includes(until.state))) {
          errors.push(`device until은 {"device": target, "state": ${states.join("|")}} 하나입니다`);
        }
      }
    } else if (a.kind === "go" && target && floor.objects.has(target)) until = { phone_near: target };
    else if (a.kind === "say") until = { elapsed_s: SAY_HOLD_S };
    const [lo, hi] = PLAN_LIMITS.timeoutS[a.kind];
    if (a.timeout_s < lo || a.timeout_s > hi) errors.push(`${a.kind} timeout_s는 ${lo}~${hi}초입니다`);
    errors.push(...(a.kind === "device" ? copyProblem("label", a.label) : []), ...copyProblem("question", a.question));
    // 사람 단계 글은 서버가 만든다: 동작 틀에 대상·물건 이름을 넣는다
    let server: { label: string; command: string; caution: string | null } | null = null;
    if (human && a.act && !errors.length) {
      // 따르기는 끝 조건이 내용물을 보는 그릇에 따른다: 대상이 그 그릇이 놓인 자리(아직 안 보인 컵)여도 그릇 이름으로 부른다
      const vessel = a.kind === "do" && a.act === "따르기" && until ? contentsNames(until).find((n) => n !== target) : undefined;
      const name = vessel ? (isId(vessel) ? this.nameOf(vessel) : OBJECT_NAME[vessel as keyof typeof OBJECT_NAME] ?? null) ?? this.nameOf(target) : this.nameOf(target);
      // 집고 놓는 물건이 World State 물건이면 그 물건 이름으로 부른다. item이 그 물건과 다른 것을 가리키면 버린다(글은 병, 추적은 컵이 되지 않게)
      const own = a.kind === "pick" || a.kind === "place" ? this.itemOf(object) : null;
      if (own && a.item && a.item !== own && ITEM_CLASS[a.item] !== this.clsOf(object!)) {
        errors.push(`item(${a.item})이 물건 ${object}(${own})과 다릅니다. 그 물건 이름을 쓰거나 item을 빼세요`);
      }
      const item = own ? a.item ?? own : a.item ?? null;
      const made = name ? STEP_TEXT[`${a.kind}:${a.act}`]?.({ place: name, item }) ?? null : null;
      if (!name) errors.push(`대상 ${target ?? "없음"}에는 부를 이름이 없어 고를 수 없습니다`);
      else if (!made) errors.push(`${a.kind} ${a.act}에는 item(물건 이름)이 있어야 합니다`);
      else if (!errors.length) {
        // 컵 치우기의 마지막 놓기는 사용자 글 「컵을 놓아 주세요」(2026-11-27 사용자 목표 글, D7)
        const command = this.ctx.task.name === CLEAR_CUP && a.kind === "place" ? STEP_COMMAND.placeCup : made.command;
        server = { ...made, command, caution: handTo === "on" && handKind ? CAUTION_LINE[handKind] ?? null : null };
        // 손 조작 동작(켜기·끄기·열기·닫기)의 끝 조건은 서버가 그 가전의 바뀐 상태로 만든다(모델 until은 쓰지 않는다): 전부터 남아 있던 값으로 넘어가지 않는다
        if (handTo && handKind) until = this.handUntil(target!, handTo, handKind);
      }
    }
    if (errors.length) return errors.join("; ");
    // 단계 이름: 사람 단계는 동작 틀, 알림·기다리기는 열쇠, 질문은 고정 이름, 가전 단계만 모델 이름
    const notice = a.notice ? NOTICES[a.notice]! : null;
    const label = server?.label ?? (a.kind === "say" ? noticeLabel(a.notice!) : a.kind === "wait" ? notice!.wait! : a.kind === "ask" ? STEP_LABEL.askUser : a.label ?? "");
    const step: Omit<AgentStep, "id"> = {
      kind: a.kind, label, target, object, command: server?.command ?? null,
      prompt: a.kind === "ask" ? { text: a.question!.trim(), choices: ASK_CHOICES[a.choices!], ends: [] } : null,
      text: a.kind === "say" ? notice!.say(a.item ?? null) : null,
      device: a.kind === "device" ? { tool: a.tool!, deviceId: target!, args: a.args ?? {} } : null,
      hand: a.kind === "do" && handTo && a.hand_device ? { deviceId: a.hand_device.id, to: a.hand_device.to } : null, caution: server?.caution ?? null,
      until, timeoutMs: a.timeout_s * 1000, onTimeout: a.on_timeout ?? "fail",
    };
    return { step, at: a.kind === "go" && target ? this.placeAt(target) : null };
  }
}

/** World State 요약(read_world, 입력 글과 같은 내용). */


/** 사람이 걷는 평면도: 로봇 이동 가능 방(단차 있는 발코니·욕실 제외) 대신 모든 방. */
export const walkable = (fp: FloorPlan): FloorPlan => ({ ...fp, robot: { ...fp.robot, reachable: fp.rooms.map((r) => r.id) } });

/** submit_plan 인자: 계획 전체(단계 번호는 배열 순서). 모델에게 단계 칸 설명을 보이려고 STEP_ARGS 모양을 쓴다. */
export const SUBMIT_ARGS = z.object({
  steps: z.array(STEP_ARGS.omit({ step: true })).min(1).max(PLAN_LIMITS.hardMaxSteps).describe("계획 전체. 1번 단계부터 순서대로. 단계 수 한도는 할 일마다 다르다"),
});

/** 계획 모드 도구: 계획 전체를 한 번에 내는 submit_plan 하나(입력에 집 상태가 다 있어 읽기·길 도구는 없다). 기기를 바꾸는 도구도 없다. */
export function planTools(draft: PlanDraft): ToolDef[] {
  return [{
    name: SUBMIT_PLAN, title: "계획 내기",
    description: "계획 전체(단계 배열)를 한 번에 냅니다. 검사를 통과하면 그대로 끝나고, 틀리면 틀린 단계마다 번호와 까닭을 한 번에 돌려주니 모두 고친 계획 전체를 다시 내세요.",
    schema: draft.stepArgs === STEP_ARGS ? SUBMIT_ARGS : z.object({ steps: z.array(draft.stepArgs.omit({ step: true })).min(1).max(PLAN_LIMITS.hardMaxSteps).describe(SUBMIT_ARGS.shape.steps.description ?? "") }),
    run: async (_b, args) => {
      const r = draft.submit(args);
      return r.ok ? { ok: true, data: { steps: r.plan.steps.length } } : { ok: false, error: r.error };
    },
  }];
}
/** 미리 만든 계획을 지금 맥락(새 판단·World State·평면도·손 자리·치운 물건)으로 다시 검사해 그 판단의 계획으로 낸다. 모델을 부르지 않는다.
 *  계획을 새로 만들지 않는다: 모델이 낸 submit_plan 인자를 그대로 다시 내고, 그 안에서 World State 물건 id와 똑같은 글만 옮김 표시(followed_by) 끝 id로 바꾼다.
 *  계획 id·단계 id는 새 판단 id로, 경로는 지금 손 자리에서 다시 잇는다. 검사를 못 넘으면 까닭을 낸다(부르는 쪽이 계획 모드로 돌아간다). */
export function resubmit(plan: AgentPlan, ctx: PlanContext, rename?: Readonly<Record<string, string>>): PlanResult {
  if (plan.submitted === undefined) return { ok: false, error: "다시 낼 submit_plan 인자가 없음" };
  if (plan.task !== ctx.task.name) return { ok: false, error: `다른 할 일의 계획: ${plan.task}` };
  const ids = new Set(ctx.world.objects.map((o) => o.id));
  // rename: 미리 만든 계획의 물건 id → 지금 묶을 World State id(대신 물건 cup_0 → 확정된 컵, 같은 컵을 다른 id로 잡았을 때). 바꾼 뒤 옮김 표시를 따라간다
  const named = (v: string) => (rename && Object.hasOwn(rename, v) ? rename[v]! : v);
  const swap = (v: unknown): unknown =>
    typeof v === "string" ? (ids.has(named(v)) ? followedId(ctx.world, named(v)) : named(v))
      : Array.isArray(v) ? v.map(swap)
        : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)])) : v;
  const r = new PlanDraft(ctx).submit(swap(plan.submitted));
  return r.ok ? { ok: true, plan: r.plan } : { ok: false, error: r.error };
}
