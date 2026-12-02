// 실제 녹화 답으로 본 판단 글: 09·07 production-graph 캐시(YOLO 감지 + gpt-5.5 B 장면 그래프 답)를 읽기 층 → World State → 판단 글(KeywordGraph)에 넣는다.
// 자리 떠남 = 사람.장소 → 안 보임(슬라이드 v7)이라 판단 글은 사람이 없는 첫 사진 시각에 {person}{not_visible}을 쓰고,
// 판단 AI가 낸 근거(정의 + 그 줄)를 받는다. 소파에 앉음은 떠남이 아니다.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { SceneGraph } from "../src/contract/observe.js";
import type { PamMessage } from "../src/brain/pam/prompt.js";
import { STATES, TRIGGERS } from "../src/brain/keyword/lists.js";
import { graphLines, KeywordGraph } from "../src/brain/keyword/text.js";
import type { Evidence } from "../src/brain/keyword/triggers.js";
import { TriggerPicker } from "../src/brain/userfsm/pick.js";
import { linkDets } from "../src/observe/pipeline.js";
import { SceneGraphReader } from "../src/world/index.js";
import { WorldState } from "../src/world/state/world.js";
import { LOOK_VIEW, engineFrame } from "./helpers/camera.js";
import { det } from "./helpers/detectors.js";

type Packet = { frame: number; offsetMs: number; width: number; height: number; dets: { label: string; score: number; box: [number, number, number, number] }[]; graph?: SceneGraph };

/** 캐시 패킷(0.5초마다 YOLO, VLM 답이 있는 패킷은 장면 그래프)을 차례로 넣고 2초마다 판단 글을 만든다. 시각은 영상 위치(ms)다. */
function replay(name: string): { at: number; text: string; lines: Map<string, number> }[] {
  const { packets } = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8")) as { packets: Packet[] };
  const w = new WorldState({ surfaces: () => [], floorAt: () => 0, roomAt: () => ({ id: "living", label: "거실" }), devices: () => [] });
  const reader = new SceneGraphReader();
  const g = new KeywordGraph({ offsetMinutes: 0 });
  const out: { at: number; text: string; lines: Map<string, number> }[] = [];
  let next = 0;
  for (const p of packets) {
    const at = p.offsetMs;
    const { ids } = w.applyDetections({ ...engineFrame(`e${p.frame}`, at, { view: LOOK_VIEW }), width: p.width, height: p.height }, p.dets.map((d) => det(d.label as never, d.score, d.box)));
    if (p.graph) {
      const dets = p.dets.map((d, i) => ({ id: `d${i + 1}`, class: d.label, box: d.box, score: d.score }));
      const scene = linkDets(reader.read({ frameId: `e${p.frame}`, at, width: p.width, height: p.height, dets, graph: p.graph }), dets, p.width, p.height);
      w.applyScene(`e${p.frame}`, at, scene, ids, { view: LOOK_VIEW, width: p.width, height: p.height, eye: [0, 0] });
    }
    if (at < next) continue;
    next = at + 2000;
    const view = w.view(at);
    out.push({ at, lines: graphLines(view, { nowMs: at }), text: g.text(view, [], at) });
  }
  return out;
}
/** after 뒤에 그 줄이 지금 줄로 처음 있는 판단 글(start·end 사건 줄은 창 10초 동안 남아 있어 지금 줄로 찾는다). */
const firstWith = (texts: ReturnType<typeof replay>, line: string | RegExp, after = 0) =>
  texts.find((x) => x.at > after && [...x.lines.keys()].some((l) => (typeof line === "string" ? l === line : line.test(l))));
const picker = (answers: { trigger: string; evidence: Evidence }[]) => new TriggerPicker({
  complete: async (_m: PamMessage[]) => JSON.stringify({ state: "unknown", ...answers.shift()! }),
}, { states: [...STATES], triggers: TRIGGERS.map((name) => ({ name, rule: "" })) });

/** World State에 패킷 백여 개를 넣는다(07은 몇 초 걸린다). */
const SLOW = 30_000;

describe("녹화 답 → 판단 글 (B 장면 그래프)", () => {
  it("09: 사람이 없는 첫 사진(50.373초)에 {person}{not_visible}이 생기고, 그 근거의 자리 떠남을 받는다. 소파에 앉음은 떠남이 아니다", async () => {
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
    expect(await picker([{ trigger: "left seat", evidence }]).pick(left.text, left.at, "idle")).toMatchObject({ result: { trigger: "left seat", evidence }, rejected: [] });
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
