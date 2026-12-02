// 실제 녹화 답으로 본 판단 글: 09·07 production-graph 캐시(YOLO 감지 + gpt-5.5 B 장면 그래프 답)를 읽기 층 → World State → 판단 글(KeywordGraph)에 넣는다.
// 사람 사라짐 = 사람.장소 → 안 보임(슬라이드 v7)이라 판단 글은 사람이 없는 첫 사진 시각에 {person}{not_visible}을 쓰고,
// 판단 AI가 낸 근거(정의 + 그 줄)를 받는다. 소파에 앉음은 사라짐이 아니다. 시연자(폰을 든 사람)가 든 컵은 사람이 든 것이 아니다.
import { describe, expect, it } from "vitest";
import type { PamMessage } from "../src/brain/pam/prompt.js";
import { STATES, TRIGGERS } from "../src/brain/keyword/lists.js";
import type { Evidence } from "../src/brain/keyword/triggers.js";
import { TriggerPicker } from "../src/brain/userfsm/pick.js";
import { firstWith, replayRecorded as replay, SLOW } from "./helpers/recorded-text.js";

const picker = (answers: { trigger: string; evidence: Evidence }[]) => new TriggerPicker({
  complete: async (_m: PamMessage[]) => JSON.stringify({ state: "unknown", ...answers.shift()! }),
}, { states: [...STATES], triggers: TRIGGERS.map((name) => ({ name, rule: "" })) });

describe("녹화 답 → 판단 글 (B 장면 그래프)", () => {
  it("09: 사람이 없는 첫 사진(50.373초)에 {person}{not_visible}이 생기고, 그 근거의 사람 사라짐을 받는다. 소파에 앉음은 사라짐이 아니다", async () => {
    const texts = replay("scene-09-leave");
    const left = firstWith(texts, "{person}{not_visible}", 45_000)!;
    expect(left.lines.get("{person}{not_visible}")).toBe(50_373);
    expect(left.text).toContain("00:00:50 start {person}{not_visible}");
    expect(left.text).toContain("end {person}{living}");
    // 그 앞(소파·의자에 앉아 있던 동안)에는 안 보임 줄이 생기지 않는다
    const sat = firstWith(texts, "{person}{sitting_on}{sofa}")!;
    expect(sat.at).toBeLessThan(left.at);
    expect(texts.filter((x) => x.at >= sat.at && x.at < left.at).some((x) => x.lines.has("{person}{not_visible}"))).toBe(false);
    const evidence: Evidence = { class: "person", attribute: "place", from: "living", to: "not_visible" };
    expect(await picker([{ trigger: "person disappeared", evidence }]).pick(left.text, left.at, "idle")).toMatchObject({ result: { trigger: "person disappeared", evidence }, rejected: [] });
  }, SLOW);

  it("09: 사용자가 떠난 뒤 시연자(폰을 든 사람)가 집은 컵은 {camera_holder}{holding}{cup_1}이고 사람이 든 줄이 아니다", () => {
    const texts = replay("scene-09-leave");
    const grip = firstWith(texts, /^\{camera_holder\}\{holding\}\{cup_\d+\}$/, 56_000)!;
    expect(grip.text).toMatch(/^\d{2}:\d{2}:\d{2} start \{camera_holder\}\{holding\}\{cup_1\}$/m);
    expect(texts.filter((x) => x.at > 50_000).some((x) => /\{person\}\{holding\}/.test(x.text))).toBe(false);
  }, SLOW);

  it("07: 마신 컵을 두고 떠났다 돌아와 같은 컵에 다시 입을 댄다. 판단 글이 그 컵 번호를 그대로 쓰고, 돌아옴·다시 마심 근거를 받는다", async () => {
    const texts = replay("scene-07-return");
    const sip = firstWith(texts, /^\{person\}\{mouth_on\}/)!;
    const cup = /^\{person\}\{mouth_on\}\{([^}]+)\}$/.exec([...sip.lines.keys()].find((l) => l.startsWith("{person}{mouth_on}"))!)![1]!;
    expect(sip.text).toContain(`start {person}{mouth_on}{${cup}}`);
    const left = firstWith(texts, "{person}{not_visible}", sip.at)!;
    const back = firstWith(texts, "{person}{living}", left.at)!;
    const again = firstWith(texts, `{person}{mouth_on}{${cup}}`, back.at)!;
    expect([sip.at < left.at, left.at < back.at, back.at < again.at]).toEqual([true, true, true]);
    expect(again.text).toContain(`start {person}{mouth_on}{${cup}}`);
    const p = picker([
      { trigger: "person appeared", evidence: { class: "person", attribute: "place", from: "not_visible", to: "living" } },
      { trigger: "drinking started", evidence: { subject: "person", relation: "mouth_on", object: cup, change: "start" } },
    ]);
    expect(await p.pick(back.text, back.at, "drinking ongoing")).toMatchObject({ result: { trigger: "person appeared" }, rejected: [] });
    expect(await p.pick(again.text, again.at, "drinking ongoing")).toMatchObject({ result: { trigger: "drinking started" }, rejected: [] });
  }, SLOW);
});
