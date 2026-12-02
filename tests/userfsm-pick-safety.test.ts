// Trigger 안전망(plans/2026-12-03-demo-expectations.md 2절): 판단 글의 새 start·end 줄이 Trigger 정의(src/brain/keyword/triggers.ts)와 딱 맞으면
// 코드가 그 Trigger를 낸다. LLM은 근거를 쓰고, 한 판단에 맞는 변화가 둘 이상일 때만 고른다. 고르지 않은 변화는 다음 판단에서 낸다.
// 자리 Trigger는 대상 가구·가전 클래스를 붙인 값이다(「left seat(chair)」, 2026-12-03 사용자 결정).
// 실제 판단 글 꼴: 09·04·08·07 녹화 답(읽기 층 → World State → 판단 글)과 12-02 기록의 줄 꼴.
import { describe, expect, it } from "vitest";
import type { PamMessage } from "../src/brain/pam/prompt.js";
import { STATES, TRIGGERS } from "../src/brain/keyword/lists.js";
import type { Evidence } from "../src/brain/keyword/triggers.js";
import { TriggerPicker } from "../src/brain/userfsm/pick.js";
import { firstWith, replayRecorded, SLOW, type RecordedText } from "./helpers/recorded-text.js";

const LISTS = { states: [...STATES], triggers: TRIGGERS.map((name) => ({ name, rule: "" })) };
type Llm = (m: PamMessage[]) => Promise<string>;
const picker = (llm: Llm) => new TriggerPicker({ complete: llm }, LISTS);
const say = (x: { trigger: string; evidence?: Evidence | null }) => async () => JSON.stringify({ observation: "", reasoning: "", state: "unknown", evidence: null, ...x });

/** LLM이 빈 답, 틀린 답(정의와 다른 근거), 실패일 때. */
/** 녹화 답에서 잰 판단 시각(영상 위치 ms, 2초마다 판단). 사건 줄 시각은 이보다 1~3초 앞이다(progress에 적음).
 *  09 일어섬 27초·소파 37초·사라짐 50초, 04 일어섬 36초·사라짐 40초, 08 일어섬 27초·사라짐 32초·나타남 45초·앉음 52초,
 *  07 마심 22초·일어섬 31초·사라짐 35초·나타남 51초·다시 마심 68초. */
const SEEN: Record<string, number[]> = {
  "09": [29_372, 39_605, 51_875],
  "04": [38_772, 42_773],
  "08": [29_572, 34_405, 46_607, 54_808],
  "07": [24_770, 33_205, 37_472, 52_242, 69_610],
};

const BAD: Record<string, Llm> = {
  empty: async () => "",
  wrong: say({ trigger: "sat down(chair)", evidence: { subject: "person", relation: "sitting_on", object: "cup_1", change: "start" } }),
  failed: async () => { throw new Error("timeout"); },
};

/** 2초마다 판단 글을 넣고, 나온 Trigger만 모은다. */
async function emitted(texts: RecordedText[], llm: Llm) {
  const p = picker(llm);
  const out: { at: number; trigger: string; evidence?: Evidence }[] = [];
  for (const x of texts) {
    const { result } = await p.pick(x.text, x.at, "idle");
    if (result.trigger !== "none") out.push({ at: x.at, trigger: result.trigger, ...(result.evidence ? { evidence: result.evidence } : {}) });
  }
  return out;
}
const at = (out: Awaited<ReturnType<typeof emitted>>, trigger: string, after = -1) => out.find((x) => x.trigger === trigger && x.at > after);
/** 그 사건 줄(「HH:MM:SS start|end <줄>」)이 판단 글에 처음 나온 판단. */
const firstEvent = (texts: RecordedText[], change: "start" | "end", line: string, after = -1) =>
  texts.find((x) => x.at > after && x.text.split("\n").some((l) => l.endsWith(` ${change} ${line}`)))!;
/** 그 판단이나 바로 다음 판단(같은 판단에 맞는 변화가 여럿이고 LLM이 못 고르면 이른 줄부터 하나씩 낸다). */
const soon = (texts: RecordedText[], judged: number) => [judged, texts[texts.findIndex((x) => x.at === judged) + 1]?.at];
const CHAIR_END: Evidence = { subject: "person", relation: "sitting_on", object: "chair", change: "end" };
const GONE: Evidence = { class: "person", attribute: "place", from: "living", to: "not_visible" };

describe("Trigger 안전망: 실제 판단 글에서 LLM이 빈 답·틀린 답이어도 코드가 낸다", () => {
  it("09: 의자에서 일어서면(27초) 자리 떠남(의자), 소파에 앉음(37초)은 앉음(소파)이고, 사람이 없는 첫 사진(50.373초)에 사람 사라짐", async () => {
    const texts = replayRecorded("scene-09-leave");
    const stood = firstEvent(texts, "end", "{person}{sitting_on}{chair}");
    const sofa = firstEvent(texts, "start", "{person}{sitting_on}{sofa}", stood.at);
    const gone = firstWith(texts, "{person}{not_visible}", 45_000)!;
    expect([stood.at, sofa.at, gone.at]).toEqual(SEEN["09"]);
    for (const [kind, llm] of Object.entries(BAD)) {
      const out = await emitted(texts, llm);
      expect(out.filter((x) => x.trigger === "left seat(chair)"), kind).toEqual([{ at: stood.at, trigger: "left seat(chair)", evidence: CHAIR_END }]);
      expect(at(out, "sat down(sofa)", stood.at), kind).toMatchObject({ at: sofa.at });
      // 소파에 앉음은 식탁(의자)에 앉음이 아니다
      expect(out.filter((x) => x.trigger === "sat down(chair)" && x.at > stood.at), kind).toEqual([]);
      // 고정 자료 첫 사진 전에는 사람을 본 적이 없어 안 보임으로 시작한다. 그 뒤로는 사라짐이 한 번이다
      const gones = out.filter((x) => x.trigger === "person disappeared" && x.at > stood.at);
      expect(gones.map((x) => x.evidence), kind).toEqual([GONE]);
      expect(soon(texts, gone.at), kind).toContain(gones[0]!.at);
    }
  }, SLOW);

  // 04·08의 마시기 시작은 여기서 보지 않는다: 배치(식탁 면) 없는 재생 World에서는 컵 감지가 World 물건에 이어지지 않아 mouth_on 사실이 붙지 않는다
  it("04: 의자에서 일어서면(36초) 자리 떠남(의자), 그 뒤(40초) 사람 사라짐", async () => {
    const texts = replayRecorded("scene-04-leave");
    const stood = firstEvent(texts, "end", "{person}{sitting_on}{chair}");
    const gone = firstWith(texts, "{person}{not_visible}", stood.at)!;
    expect([stood.at, gone.at]).toEqual(SEEN["04"]);
    for (const [kind, llm] of Object.entries(BAD)) {
      const out = await emitted(texts, llm);
      expect(at(out, "left seat(chair)", 30_000), kind).toEqual({ at: stood.at, trigger: "left seat(chair)", evidence: CHAIR_END });
      expect(at(out, "person disappeared", stood.at), kind).toMatchObject({ at: gone.at, evidence: GONE });
    }
  }, SLOW);

  it("08: 자리 떠남(의자, 27초) → 사람 사라짐(32초) → 사람 나타남(45초) → 앉음(의자, 52초)", async () => {
    const texts = replayRecorded("scene-08-wait");
    const stood = firstEvent(texts, "end", "{person}{sitting_on}{chair}");
    const gone = firstWith(texts, "{person}{not_visible}", stood.at)!;
    const back = firstWith(texts, "{person}{living}", gone.at)!;
    const sat = firstEvent(texts, "start", "{person}{sitting_on}{chair}", back.at);
    expect([stood.at, gone.at, back.at, sat.at]).toEqual(SEEN["08"]);
    for (const [kind, llm] of Object.entries(BAD)) {
      const out = await emitted(texts, llm);
      expect(at(out, "left seat(chair)"), kind).toEqual({ at: stood.at, trigger: "left seat(chair)", evidence: CHAIR_END });
      expect(at(out, "person disappeared", stood.at), kind).toMatchObject({ at: gone.at });
      expect(at(out, "person appeared", gone.at), kind).toMatchObject({ at: back.at, evidence: { class: "person", from: "not_visible", to: "living" } });
      expect(at(out, "sat down(chair)", back.at), kind).toMatchObject({ at: sat.at, evidence: { ...CHAIR_END, change: "start" } });
    }
  }, SLOW);

  it("07: 마시기 시작(22초) → 자리 떠남(의자, 31초) → 사람 사라짐(35초) → 사람 나타남(51초) → 같은 컵 마시기 시작(68초)이 차례로 나온다", async () => {
    const texts = replayRecorded("scene-07-return");
    const sip = firstWith(texts, /^\{person\}\{mouth_on\}/)!;
    const cup = [...sip.lines.keys()].find((l) => l.startsWith("{person}{mouth_on}"))!.slice("{person}{mouth_on}{".length, -1);
    const stood = firstEvent(texts, "end", "{person}{sitting_on}{chair}", sip.at);
    const left = firstWith(texts, "{person}{not_visible}", sip.at)!;
    const back = firstWith(texts, "{person}{living}", left.at)!;
    const again = firstWith(texts, `{person}{mouth_on}{${cup}}`, back.at)!;
    expect([sip.at, stood.at, left.at, back.at, again.at]).toEqual(SEEN["07"]);
    const drink: Evidence = { subject: "person", relation: "mouth_on", object: cup, change: "start" };
    for (const [kind, llm] of Object.entries(BAD)) {
      const out = await emitted(texts, llm);
      // 같은 판단에 컵을 듦도 맞으면 한 판단 늦게 나올 수 있다(LLM이 못 고르면 이른 줄부터)
      const first = at(out, "drinking started")!;
      expect(first, kind).toMatchObject({ evidence: drink });
      expect(soon(texts, sip.at), kind).toContain(first.at);
      expect(at(out, "left seat(chair)", first.at), kind).toEqual({ at: stood.at, trigger: "left seat(chair)", evidence: CHAIR_END });
      expect(at(out, "person disappeared", first.at), kind).toMatchObject({ at: left.at, evidence: { class: "person", to: "not_visible" } });
      expect(at(out, "person appeared", left.at), kind).toMatchObject({ at: back.at, evidence: { class: "person", from: "not_visible", to: "living" } });
      const second = at(out, "drinking started", back.at)!;
      expect(second, kind).toMatchObject({ evidence: drink });
      expect(soon(texts, again.at), kind).toContain(second.at);
      // 같은 변화는 한 번만 낸다
      const keys = out.map((x) => `${x.trigger} ${JSON.stringify(x.evidence)}`);
      expect(out.filter((x, i) => keys.indexOf(keys[i]!) !== i && x.at - out[keys.indexOf(keys[i]!)]!.at < 10_000), kind).toEqual([]);
    }
  }, SLOW);
});

describe("Trigger 안전망: 맞는 변화가 둘 이상이면 LLM이 고른다", () => {
  // 12-02 kw-water 꼴: 같은 사진에서 컵을 들고 입에 댐
  const TWO = "21:00:30 start {person}{holding}{cup_2}\n21:00:30 start {person}{mouth_on}{cup_2}\n[ongoing] {person}{living} since 21:00:00 (30s)";
  const HOLD: Evidence = { subject: "person", relation: "holding", object: "cup_2", change: "start" };
  const SIP: Evidence = { subject: "person", relation: "mouth_on", object: "cup_2", change: "start" };

  it("LLM이 고른 변화를 먼저 내고, 고르지 않은 변화는 다음 판단에서 낸다", async () => {
    const answers = [say({ trigger: "drinking started", evidence: SIP }), say({ trigger: "none" }), say({ trigger: "none" })];
    const p = picker(async () => answers.shift()!());
    expect((await p.pick(TWO, 30_000, "idle")).result).toMatchObject({ trigger: "drinking started", evidence: SIP });
    // 남은 변화는 다음 판단에서도 「(새로)」다
    expect(p.marked(TWO)).toContain("(새로) 21:00:30 start {person}{holding}{cup_2}");
    expect(p.marked(TWO)).not.toContain("(새로) 21:00:30 start {person}{mouth_on}{cup_2}");
    expect((await p.pick(TWO, 32_000, "drinking ongoing")).result).toMatchObject({ trigger: "picked up cup", evidence: HOLD });
    expect((await p.pick(TWO, 34_000, "drinking ongoing")).result.trigger).toBe("none");
  });

  it("LLM이 빈 답이면 이른 줄(같은 시각이면 정의 차례)부터 하나씩 낸다", async () => {
    const p = picker(BAD.empty!);
    expect((await p.pick(TWO, 30_000, "idle")).result).toMatchObject({ trigger: "picked up cup", evidence: HOLD });
    expect((await p.pick(TWO, 32_000, "idle")).result).toMatchObject({ trigger: "drinking started", evidence: SIP });
    expect((await p.pick(TWO, 34_000, "idle")).result.trigger).toBe("none");
  });

  it("이미 낸 변화로 고른 Trigger는 버린다", async () => {
    const p = picker(say({ trigger: "drinking started", evidence: SIP }));
    await p.pick(TWO, 30_000, "idle");
    await p.pick(TWO, 32_000, "idle");
    const third = await p.pick(TWO, 34_000, "idle");
    expect(third.result.trigger).toBe("none");
    expect(third.rejected.join()).toContain("drinking started");
  });

  it("LLM이 실패해도 하나 맞는 변화는 내고, 다음 판단에서 다시 내지 않는다", async () => {
    const p = picker(BAD.failed!);
    const text = "21:04:04 end {person}{living}\n21:04:04 start {person}{not_visible}\n[ongoing] {person}{not_visible} since 21:04:04 (0s)";
    expect((await p.pick(text, 14_000, "drinking ongoing")).result).toMatchObject({ trigger: "person disappeared", evidence: GONE });
    expect((await p.pick(text, 16_000, "drinking ongoing")).result.trigger).toBe("none");
  });

  it("들은 말과 카메라 변화가 함께 오면 LLM이 고른 말을 먼저 내고 카메라 변화는 다음 판단에서 낸다", async () => {
    const text = "21:00:30 start {person}{sitting_on}{chair}\n21:00:31 사람이 말함: 「물 좀 줘」";
    const answers = [say({ trigger: "asked for water", evidence: null }), say({ trigger: "none" })];
    const p = picker(async () => answers.shift()!());
    expect((await p.pick(text, 32_000, "idle")).result.trigger).toBe("asked for water");
    expect((await p.pick(text, 34_000, "idle")).result).toMatchObject({ trigger: "sat down(chair)", evidence: { ...CHAIR_END, change: "start" } });
  });
});
