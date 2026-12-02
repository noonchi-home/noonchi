// 시험 대본의 「감지마다 낱말 표 상태」를 실제 장면 그래프 답 꼴(관계 묶음)로 쓴다. 가짜 모델이 이 답을 내면 실시간과 같은 읽기 층을 지난다.
// 장소 낱말은 낱말 표 PLACES에서 그 자리 사실을 가진 첫 장소다. 마시는 중은 앉음 + 세 장에 한 번 컵 듦·입에 댐, TV 보는 중은 소파에 앉아 TV를 봄이다.
import type { SceneRelation } from "../../src/contract/observe.js";
import { GRAPH_ACTOR, GRAPH_STATES, PLACES, type PlaceKey } from "../../src/world/vocab.js";

type Det = { id: string; class: string };
const placeFor = (state: string): PlaceKey | undefined =>
  (Object.keys(PLACES) as PlaceKey[]).find(k => (PLACES[k] as { state?: string }).state === state && k !== "hand");
const rel = (subject: string, relation: string, object = "none", place = "unknown"): SceneRelation => ({ subject, relation, object, place });
/** 마시는 사람 답의 차례: 식탁 위 컵 → 컵을 들어 입에 댐 → 식탁 위 컵을 되풀이한다(실제 B 답처럼). 마시는 중 규칙은 최근 3장을 본다. */
let sips = 0;

/** dets: 그 요청의 감지 목록(Detections). stateOf: 감지마다 상태 낱말(없으면 그 감지는 말하지 않음). */
export function graphRelations(dets: readonly Det[], stateOf: (d: Det) => string | readonly string[] | null | undefined): SceneRelation[] {
  const person = dets.find(d => d.class === "person")?.id;
  const cup = dets.find(d => d.class === "cup")?.id ?? "cup_1";
  const tv = dets.find(d => d.class === "tv")?.id ?? "tv_1";
  const out: SceneRelation[] = [];
  for (const d of dets) {
    const raw = stateOf(d);
    for (const s of raw == null ? [] : typeof raw === "string" ? [raw] : raw) {
      if (d.class === "person") {
        if (s === "drinking") {
          out.push(rel(d.id, "sitting_on", "chair", "dining_table"));
          if (sips++ % 3 === 1) out.push(rel(d.id, "holding", cup, "hand"), rel(d.id, "mouth_on", cup, "dining_table"));
        }
        else if (s === "sitting") out.push(rel(d.id, "sitting_on", "chair"));
        else if (s === "standing") out.push(rel(d.id, "standing_at", "floor"));
        else if (s === "walking") out.push(rel(d.id, "walking_toward", "unknown"));
        else if (s === "holding_object") out.push(rel(d.id, "holding", dets.find(x => x.class !== "person")?.id ?? "pot_1", "hand"));
        else if (s === "watching_tv") out.push(rel(d.id, "sitting_on", "couch", "couch"), rel(d.id, "looking_at", tv, "couch"));
        else if ((GRAPH_STATES as readonly string[]).includes(s)) out.push(rel(d.id, s));
        continue;
      }
      if (s === "in_hand") out.push(rel(person ?? GRAPH_ACTOR.id, "holding", d.id, "hand"));
      else if (placeFor(s)) out.push(rel(d.id, s === "in_sink" ? "inside" : "placed_on", placeFor(s)!, placeFor(s)!));
      else if ((GRAPH_STATES as readonly string[]).includes(s)) out.push(rel(d.id, s));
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
