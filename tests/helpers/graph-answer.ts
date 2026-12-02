// 시험 대본의 「감지마다 낱말 표 상태」를 실제 장면 그래프 답 꼴(기획서 온톨로지의 관계·속성 묶음)로 쓴다. 가짜 모델이 이 답을 내면 실시간과 같은 읽기 층을 지난다.
// 물건 자리는 낱말 표 FURNITURE에서 그 자리 사실을 가진 첫 가구다. 마시는 중은 의자에 앉음 + 세 장에 한 번 컵 듦·입에 댐, 먹는 중은 앉음 + 세 장에 한 번 그릇을 입에 댐, TV 보는 중은 소파에 앉음과 TV 켜짐이다.
// 온톨로지에 없는 대본 상태(열림·몸통·하는 일 낱말)는 답에 싣지 않는다.
import type { SceneRelation } from "../../src/contract/observe.js";
import { ATTRIBUTE_VALUES, FURNITURE, GRAPH_ACTOR, VISION_FACT, type FurnitureKey } from "../../src/world/vocab.js";

type Det = { id: string; class: string };
const furnitureFor = (state: string): FurnitureKey | undefined =>
  (Object.keys(FURNITURE) as FurnitureKey[]).find(k => (FURNITURE[k] as { state?: string }).state === state);
const rel = (subject: string, relation: string, object = "none", place = "unknown"): SceneRelation => ({ subject, relation, object, place });
/** 설비 사실 → 비전 상태 값(TV 화면·싱크대 물·그 밖 쓰는 중). */
const visionFor = (state: string) => Object.values(VISION_FACT).flatMap(v => Object.entries(v)).find(([, s]) => s === state)?.[0];
/** 마시는 사람 답의 차례: 식탁 위 컵 → 컵을 들어 입에 댐 → 식탁 위 컵을 되풀이한다(실제 B 답처럼). 마시는 중 규칙은 최근 3장을 본다. */
let sips = 0;

/** dets: 그 요청의 감지 목록(Detections). stateOf: 감지마다 상태 낱말(없으면 그 감지는 말하지 않음). */
export function graphRelations(dets: readonly Det[], stateOf: (d: Det) => string | readonly string[] | null | undefined): SceneRelation[] {
  const person = dets.find(d => d.class === "person")?.id;
  const cup = dets.find(d => d.class === "cup")?.id ?? "cup_1";
  const tv = dets.find(d => d.class === "tv")?.id ?? "tv_1";
  const food = dets.find(d => d.class === "bowl")?.id ?? "bowl_1";
  const out: SceneRelation[] = [];
  for (const d of dets) {
    const raw = stateOf(d);
    for (const s of raw == null ? [] : typeof raw === "string" ? [raw] : raw) {
      if (d.class === "person") {
        if (s === "drinking") {
          out.push(rel(d.id, "sitting_on", "chair"));
          if (sips++ % 3 === 1) out.push(rel(d.id, "holding", cup), rel(d.id, "mouth_on", cup));
        }
        else if (s === "eating") {
          out.push(rel(d.id, "sitting_on", "chair"));
          if (sips++ % 3 === 1) out.push(rel(d.id, "mouth_on", food));
        }
        else if (s === "sitting") out.push(rel(d.id, "sitting_on", "chair"));
        else if (s === "standing" || s === "walking") out.push(rel(d.id, "standing_at", "floor"));
        else if (s === "lying") out.push(rel(d.id, "lying_on", "floor"));
        else if (s === "holding_object") out.push(rel(d.id, "holding", dets.find(x => x.class !== "person")?.id ?? "pot_1"));
        else if (s === "watching_tv") out.push(rel(d.id, "sitting_on", "couch"), rel(tv, "turned_on"));
        else if (s === "not_visible") out.push(rel(d.id, "not_visible"));
        continue;
      }
      if (s === "in_hand") out.push(rel(person ?? GRAPH_ACTOR.id, "holding", d.id));
      else if (furnitureFor(s)) out.push(rel(d.id, s === "in_sink" ? "inside" : "placed_on", furnitureFor(s)!));
      else if (Object.hasOwn(ATTRIBUTE_VALUES, s)) out.push(rel(d.id, s));
      else if (visionFor(s)) out.push(rel(d.id, visionFor(s)!));
    }
  }
  return out;
}

/** 요청 글에 실린 감지 목록(Detections: […]). */
export function requestDets(body: { messages?: { role: string; content: unknown }[] }): Det[] {
  const text = (body.messages ?? []).filter(m => m.role === "user").flatMap(m => (Array.isArray(m.content) ? m.content : [{ text: m.content }]))
    .map((p: { text?: unknown }) => (typeof p.text === "string" ? p.text : "")).join("\n");
  return JSON.parse(/Detections: (\[.*\])/.exec(text)?.[1] ?? "[]") as Det[];
}

/** 장면 그래프 요청인가. */
export const isSceneGraph = (body: { response_format?: { json_schema?: { name?: string } } } | null | undefined) =>
  body?.response_format?.json_schema?.name === "scene_graph";
