// Trigger = 온톨로지 요소 하나의 변화(슬라이드 v7, src/brain/keyword/triggers.ts): 관계의 시작·끝, 속성 값의 바뀜.
// 자리 Trigger(앉음·자리 떠남)는 대상 가구·가전 클래스마다 값이 하나다: 「sat down(chair)」(2026-12-03 사용자 결정).
// 근거(evidence)는 그 변화를 적은 판단 글 줄이 있어야 받는다. 표본 시각은 12-02 기록(kw-water·kw-reenter)과 09(사람 사라짐 50.4초)의 실제 사건이다.
import { describe, expect, it } from "vitest";
import { CAMERA_TRIGGERS, SPEECH_TRIGGERS, TRIGGERS } from "../src/brain/keyword/lists.js";
import { applianceEvidence, cameraChanges, evidenceProblem, NEW_WORD_CANDIDATES, TRIGGER_DEFS, type Evidence } from "../src/brain/keyword/triggers.js";

const def = (name: string) => TRIGGER_DEFS.find((d) => d.name === name)!;

/** 정의마다 실제 판단 글 꼴 하나: 그 변화가 적힌 글과 LLM이 낼 근거. */
const SEATS = ["chair", "sofa", "bed", "floor"];
const SAMPLES: Record<string, { text: string; evidence: Evidence }> = {
  ...Object.fromEntries(SEATS.flatMap((x) => [
    [`sat down(${x})`, { text: `03:03:20 start {person}{sitting_on}{${x}}`, evidence: { subject: "person", relation: "sitting_on", object: x, change: "start" } }],
    [`left seat(${x})`, { text: `03:03:26 end {person}{sitting_on}{${x}}`, evidence: { subject: "person", relation: "sitting_on", object: x, change: "end" } }],
  ])),
  "person disappeared": {
    text: "21:00:50 end {person}{living}\n21:00:50 start {person}{not_visible}\n[ongoing] {person}{not_visible} since 21:00:50 (1s)",
    evidence: { class: "person", attribute: "place", from: "living", to: "not_visible" },
  },
  "person appeared": {
    text: "03:03:43 start {person}{not_visible}\n03:03:44 end {person}{not_visible}\n03:03:44 start {person}{kitchen}",
    evidence: { class: "person", attribute: "place", from: "not_visible", to: "kitchen" },
  },
  "picked up cup": { text: "03:03:30 start {person}{holding}{cup_2}", evidence: { subject: "person", relation: "holding", object: "cup_2", change: "start" } },
  "drinking started": { text: "03:03:32 start {person}{mouth_on}{cup_2}", evidence: { subject: "person", relation: "mouth_on", object: "cup_2", change: "start" } },
  "put cup in sink": {
    text: "03:03:46 end {cup_2}{placed_on}{table}\n03:03:46 start {cup_2}{inside}{sink}",
    evidence: { subject: "cup_2", relation: "inside", object: "sink", change: "start" },
  },
  "drinking stopped": { text: "03:03:36 end {person}{mouth_on}{bottle_2}", evidence: { subject: "person", relation: "mouth_on", object: "bottle_2", change: "end" } },
  "eating started": { text: "12:10:02 start {person}{mouth_on}{sandwich_1}", evidence: { subject: "person", relation: "mouth_on", object: "sandwich_1", change: "start" } },
  "eating stopped": { text: "12:10:08 end {person}{mouth_on}{bowl_4}", evidence: { subject: "person", relation: "mouth_on", object: "bowl_4", change: "end" } },
  "lay down on sofa": { text: "22:01:04 start {person}{lying_on}{sofa}", evidence: { subject: "person", relation: "lying_on", object: "sofa", change: "start" } },
  "lay down on bed": { text: "23:30:00 start {person}{lying_on}{bed}", evidence: { subject: "person", relation: "lying_on", object: "bed", change: "start" } },
  "put down cup": { text: "03:03:40 end {person}{holding}{cup_2}", evidence: { subject: "person", relation: "holding", object: "cup_2", change: "end" } },
  "cup became empty": {
    text: "03:03:38 end {cup_2}{has_contents}{living}\n03:03:38 start {cup_2}{empty}{living}",
    evidence: { class: "cup_2", attribute: "contents", from: "has_contents", to: "empty" },
  },
  "stood at fridge": { text: "03:03:10 start {person}{standing_at}{fridge}", evidence: { subject: "person", relation: "standing_at", object: "fridge", change: "start" } },
};

describe("Trigger 정의(온톨로지 변화)", () => {
  it("슬라이드 표를 그대로 넣고, 자리 Trigger는 앉는 가구·가전 클래스마다 하나다", () => {
    for (const [x, ko] of [["chair", "의자"], ["sofa", "소파"], ["bed", "침대"], ["floor", "바닥"]] as const) {
      expect(def(`sat down(${x})`)).toMatchObject({ label: `앉음(${ko})`, kind: "relation", subject: "person", relation: "sitting_on", object: x, change: "start" });
      expect(def(`left seat(${x})`)).toMatchObject({ label: `자리 떠남(${ko})`, kind: "relation", subject: "person", relation: "sitting_on", object: x, change: "end" });
    }
    expect(TRIGGER_DEFS.filter((d) => d.kind === "relation" && d.relation === "sitting_on")).toHaveLength(SEATS.length * 2);
    expect(def("person disappeared")).toMatchObject({ label: "사람 사라짐", kind: "attribute", cls: "person", attribute: "place", to: "not_visible" });
    expect(def("person disappeared")).not.toHaveProperty("from");
    expect(def("person appeared")).toMatchObject({ label: "사람 나타남", kind: "attribute", cls: "person", attribute: "place", from: "not_visible", to: "room" });
    expect(def("picked up cup")).toMatchObject({ label: "컵을 듦", kind: "relation", subject: "person", relation: "holding", object: "vessel", change: "start" });
    expect(def("drinking started")).toMatchObject({ label: "마시기 시작", kind: "relation", subject: "person", relation: "mouth_on", object: "vessel", change: "start" });
    expect(def("put cup in sink")).toMatchObject({ label: "컵을 싱크대에 넣음", kind: "relation", subject: "vessel", relation: "inside", object: "sink", change: "start" });
  });

  it("카메라 Trigger는 모두 정의에서 나오고, 온톨로지로 못 적는 것은 목록에서 빠져 새 단어 후보로 남는다", () => {
    expect(Object.keys(CAMERA_TRIGGERS).sort()).toEqual(TRIGGER_DEFS.map((d) => d.name).sort());
    for (const name of ["left seat", "sat down", "poured into cup", "cooking started", "watching_tv started", "resting stopped"]) {
      expect(TRIGGERS, name).not.toContain(name);
      if (!["left seat", "sat down"].includes(name)) expect(NEW_WORD_CANDIDATES, name).toHaveProperty([name]);
    }
    for (const name of Object.keys(NEW_WORD_CANDIDATES)) expect(TRIGGER_DEFS.map((d) => d.name), name).not.toContain(name);
    // 낙상 감지는 지운 기능이라 새 단어 후보에도 없다
    expect(NEW_WORD_CANDIDATES).not.toHaveProperty(["fall suspected"]);
    // 말 Trigger는 따로 둔다
    for (const name of Object.keys(SPEECH_TRIGGERS)) expect(TRIGGERS).toContain(name);
  });

  it("정의마다 판단 글의 실제 줄 꼴 하나로 맞는다", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(TRIGGER_DEFS.map((d) => d.name).sort());
    for (const d of TRIGGER_DEFS) {
      const s = SAMPLES[d.name]!;
      expect(evidenceProblem(d, s.evidence, s.text), d.name).toBeNull();
    }
  });

  it("정의와 다른 근거, 판단 글에 없는 줄은 받지 않는다", () => {
    const sat = SAMPLES["sat down(chair)"]!;
    const chair = def("sat down(chair)");
    // 관계가 다름(누움), 대상이 다른 클래스(소파·컵), 시작이 아니라 끝
    expect(evidenceProblem(chair, { ...sat.evidence, relation: "lying_on" }, "03:03:20 start {person}{lying_on}{chair}")).not.toBeNull();
    expect(evidenceProblem(chair, { ...sat.evidence, object: "sofa" }, "03:03:20 start {person}{sitting_on}{sofa}")).not.toBeNull();
    expect(evidenceProblem(chair, { ...sat.evidence, object: "cup_2" }, "03:03:20 start {person}{sitting_on}{cup_2}")).not.toBeNull();
    expect(evidenceProblem(chair, { ...sat.evidence, change: "end" }, "03:03:20 end {person}{sitting_on}{chair}")).not.toBeNull();
    // 근거는 맞는데 그 줄이 글에 없다([ongoing] 줄만으로는 변화가 아니다)
    expect(evidenceProblem(chair, sat.evidence, "[ongoing] {person}{sitting_on}{chair} since 03:03:20 (4s)")).not.toBeNull();
    // 사람 사라짐: 안 보임으로 바뀌어야 하고, 적은 앞 값의 끝 줄도 있어야 한다
    const gone = SAMPLES["person disappeared"]!;
    expect(evidenceProblem(def("person disappeared"), { ...gone.evidence, to: "kitchen" }, "21:00:50 start {person}{kitchen}")).not.toBeNull();
    expect(evidenceProblem(def("person disappeared"), gone.evidence, "21:00:50 start {person}{not_visible}")).not.toBeNull();
    expect(evidenceProblem(def("person disappeared"), { class: "person", attribute: "place", to: "not_visible" }, "21:00:50 start {person}{not_visible}")).toBeNull();
    // 사람 나타남은 안 보임에서 와야 한다. 같은 값으로의 바뀜은 변화가 아니다
    expect(evidenceProblem(def("person appeared"), { class: "person", attribute: "place", from: "kitchen", to: "living" }, "03:03:44 end {person}{kitchen}\n03:03:44 start {person}{living}")).not.toBeNull();
    expect(evidenceProblem(def("cup became empty"), { class: "cup_2", attribute: "contents", from: "empty", to: "empty" }, "03:03:38 end {cup_2}{empty}{living}\n03:03:38 start {cup_2}{empty}{kitchen}")).not.toBeNull();
    // 근거 꼴이 아님
    expect(evidenceProblem(chair, null, sat.text)).not.toBeNull();
    expect(evidenceProblem(chair, { class: "person", attribute: "place", to: "not_visible" }, sat.text)).not.toBeNull();
  });

  it("코드는 새 줄에서 정의와 딱 맞는 변화를 찾는다: 이른 시각부터, 같은 시각이면 정의 차례", () => {
    const text = [
      "21:00:26 end {person}{sitting_on}{chair}",
      "21:00:26 start {person}{standing_at}{table}",
      "21:00:30 end {person}{living}",
      "21:00:30 start {person}{not_visible}",
      "21:00:31 start {cup_2}{empty}{living}",
      "[ongoing] {person}{not_visible} since 21:00:30 (1s)",
    ].join("\n");
    const found = cameraChanges(text.split("\n"), text);
    expect(found.map((c) => [c.def.name, c.evidence])).toEqual([
      ["left seat(chair)", { subject: "person", relation: "sitting_on", object: "chair", change: "end" }],
      ["person disappeared", { class: "person", attribute: "place", from: "living", to: "not_visible" }],
      ["cup became empty", { class: "cup_2", attribute: "contents", to: "empty" }],
    ]);
    // 고른 줄만 본다: 앞 값의 end 줄은 글 전체에서 찾는다
    expect(cameraChanges(["21:00:30 start {person}{not_visible}"], text).map((c) => c.evidence)).toEqual([{ class: "person", attribute: "place", from: "living", to: "not_visible" }]);
    // 사람 나타남은 안 보임의 end 줄이 있어야 한다(처음 보인 사람은 아니다)
    expect(cameraChanges(["21:00:40 start {person}{living}"], "21:00:40 start {person}{living}")).toEqual([]);
    expect(cameraChanges(["21:00:40 start {person}{living}"], "21:00:40 end {person}{not_visible}\n21:00:40 start {person}{living}").map((c) => c.def.name)).toEqual(["person appeared"]);
    // 방 칸이 붙은 물건 줄은 관계 줄이 아니다. [ongoing] 줄은 변화가 아니다
    expect(cameraChanges(["21:00:31 start {cup_2}{living}{kitchen}", "[ongoing] {person}{sitting_on}{chair} since 21:00:20 (11s)"], text)).toEqual([]);
  });

  it("가전 Trigger의 근거는 신호 상태의 바뀜이다", () => {
    expect(applianceEvidence("tv on")).toEqual({ class: "tv", attribute: "signal", to: "on" });
    expect(applianceEvidence("fridge opened")).toEqual({ class: "fridge", attribute: "signal", to: "opened" });
    expect(applianceEvidence("asked for water")).toBeNull();
  });
});
