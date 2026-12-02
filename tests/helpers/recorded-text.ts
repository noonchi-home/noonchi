// 실제 녹화 답(production-graph 캐시: YOLO 감지 + B 장면 그래프 답)을 읽기 층 → World State → 판단 글(KeywordGraph)에 넣어 2초마다 판단 글을 만든다.
import { readFileSync } from "node:fs";
import type { SceneGraph } from "../../src/contract/observe.js";
import { graphLines, KeywordGraph } from "../../src/brain/keyword/text.js";
import { linkDets } from "../../src/observe/pipeline.js";
import { SceneGraphReader } from "../../src/world/index.js";
import { WorldState } from "../../src/world/state/world.js";
import { LOOK_VIEW, engineFrame } from "./camera.js";
import { det } from "./detectors.js";

type Packet = { frame: number; offsetMs: number; width: number; height: number; dets: { label: string; score: number; box: [number, number, number, number] }[]; graph?: SceneGraph };
export type RecordedText = { at: number; text: string; lines: Map<string, number> };

/** World State에 패킷 백여 개를 넣는다(07은 몇 초 걸린다). */
export const SLOW = 30_000;

/** 캐시 패킷(0.5초마다 YOLO, VLM 답이 있는 패킷은 장면 그래프)을 차례로 넣고 2초마다 판단 글을 만든다. 시각은 영상 위치(ms)다.
 *  perAnswer: 서버의 사용자 FSM 노드처럼 VLM 답마다 판단 글을 만든다(src/brain/userfsm/node.ts photo). */
export function replayRecorded(name: string, o: { perAnswer?: boolean } = {}): RecordedText[] {
  const { packets } = JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8")) as { packets: Packet[] };
  const w = new WorldState({ surfaces: () => [], floorAt: () => 0, roomAt: () => ({ id: "living", label: "거실" }), devices: () => [] });
  const reader = new SceneGraphReader();
  const g = new KeywordGraph({ offsetMinutes: 0 });
  const out: RecordedText[] = [];
  let next = 0;
  for (const p of packets) {
    const at = p.offsetMs;
    const { ids } = w.applyDetections({ ...engineFrame(`e${p.frame}`, at, { view: LOOK_VIEW }), width: p.width, height: p.height }, p.dets.map((d) => det(d.label as never, d.score, d.box)));
    if (p.graph) {
      const dets = p.dets.map((d, i) => ({ id: `d${i + 1}`, class: d.label, box: d.box, score: d.score }));
      const scene = linkDets(reader.read({ frameId: `e${p.frame}`, at, width: p.width, height: p.height, dets, graph: p.graph }), dets, p.width, p.height);
      w.applyScene(`e${p.frame}`, at, scene, ids, { view: LOOK_VIEW, width: p.width, height: p.height, eye: [0, 0] });
    }
    if (o.perAnswer ? !p.graph : at < next) continue;
    next = at + 2000;
    const view = w.view(at);
    out.push({ at, lines: graphLines(view, { nowMs: at }), text: g.text(view, [], at) });
  }
  return out;
}

/** after 뒤에 그 줄이 지금 줄로 처음 있는 판단 글(start·end 사건 줄은 창 10초 동안 남아 있어 지금 줄로 찾는다). */
export const firstWith = (texts: RecordedText[], line: string | RegExp, after = 0) =>
  texts.find((x) => x.at > after && [...x.lines.keys()].some((l) => (typeof line === "string" ? l === line : line.test(l))));
