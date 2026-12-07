// 장면 그래프 카드 자료: 지금 재생 시각까지 받은 가장 최근 VLM 장면 답의 관계와, 바로 앞 답에 없던 관계(바뀜).
// 답은 /perception/scene 노드 전달의 relations로 온다(받은 차례를 따른다: Agent Trace·현재 판단과 같다). 주어·대상·관계·장소는 받은 키 그대로 보인다.
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { SceneRelation } from "../../../src/contract/observe";
import { ATTRIBUTE_VALUES, CLASSES, GRAPH_ACTOR, GRAPH_NONE, type AttributeValue, type RoomKey } from "../../../src/world/vocab";

export const SCENE_MAX = 5;

/** rank: 넘칠 때 남기는 차례(작을수록 먼저). 바뀐 관계 → 사람 관계 → 물건 관계.
 *  attribute: 속성 줄(관계가 아니라 노드 속성 값)의 노드 · 속성 · 값(슬라이드 표기 「tv_1.vision = turned_on」의 세 칸). 관계 줄이면 null이고, 속성 줄이면 관계·대상은 빈 글이다. */
export interface SceneRow { key: string; subject: string; relation: string; object: string; attribute: SceneAttribute | null; place: string; changed: boolean; rank: number }
export interface SceneAttribute { node: string; name: string; value: string }

/** 「cup_1」 → 「cup」. 낱말 표에 있는 낱말(dining_table 등)은 그대로. */
function kind(word: string) {
  if (Object.hasOwn(CLASSES, word)) return word;
  return /^([a-z_]+)_\d+$/.exec(word)?.[1] ?? word;
}
/** 장면 그래프는 본 것만 보인다: 값이 「안 보임」인 속성(내용물·비전 상태)은 줄로 내지 않고, 모르는 장소는 장소 칸을 비운다. */
const UNSEEN: ReadonlySet<string> = new Set<AttributeValue>(["contents_unknown", "vision_unknown"]);
const UNKNOWN_PLACE: RoomKey = "unknown";
const placeWord = (place: string) => place === UNKNOWN_PLACE ? "" : place;
/** 칩 글: 받은 노드 키 그대로(person_1 · cup_1). none은 빈 글. */
const node = (word: string) => word === GRAPH_NONE.id ? "" : word;
/** 장소 값(방·안 보임)은 관계가 아니라 노드 속성이다(슬라이드 #14): 카드 줄로 내지 않고 줄 오른쪽 장소 칸에만 둔다. */
const isPlace = (relation: string) => Object.hasOwn(ATTRIBUTE_VALUES, relation) && ATTRIBUTE_VALUES[relation as keyof typeof ATTRIBUTE_VALUES].attribute === "place";
const isPerson = (word: string) => kind(word) === "person" || word === GRAPH_ACTOR.id;
const keyOf = (r: SceneRelation) => [kind(r.subject), r.relation, kind(r.object), r.place].join(" ");

/** 같은 사진의 답이 여러 노드에 전달돼도 한 답이다. */
const sameAnswer = (a: StoredNodeDelivery, b: StoredNodeDelivery) => a.frame_id === b.frame_id && a.observed_ms === b.observed_ms;

/** through(지금까지 받은 전달)에서 가장 최근 장면 답과 그 바로 앞 답. */
function latestAnswers(through: readonly StoredNodeDelivery[]) {
  let current: StoredNodeDelivery | undefined;
  for (let i = through.length - 1; i >= 0; i--) {
    const e = through[i]!;
    if (e.topic !== "/perception/scene" || !e.relations) continue;
    if (!current) current = e;
    else if (!sameAnswer(e, current)) return { current, previous: e };
  }
  return { current, previous: undefined };
}

/** limit 줄만 남긴다: 바뀐 관계 → 사람 관계 → 물건 관계 차례로 고르고, 남긴 줄은 답의 차례대로 둔다. */
export function keepRows(rows: readonly SceneRow[], limit: number): SceneRow[] {
  const kept = new Set([...rows].sort((a, b) => a.rank - b.rank).slice(0, limit));
  return rows.filter(row => kept.has(row));
}

/** 카드 줄: 받은 답이 없으면 null. 줄은 답의 차례대로이고, limit을 넘치면 keepRows 차례로 남긴다. */
export function sceneGraphRows(through: readonly StoredNodeDelivery[], limit = Infinity): SceneRow[] | null {
  const { current, previous } = latestAnswers(through);
  return rowsFromRelations(current?.relations, previous?.relations, limit);
}

export function rowsFromRelations(current?: readonly SceneRelation[], previous?: readonly SceneRelation[], limit = Infinity): SceneRow[] | null {
  if (!current) return null;
  const before = new Set((previous ?? []).map(keyOf));
  const hasDetails = current.some(r => !isPlace(r.relation) && !UNSEEN.has(r.relation));
  const rows: SceneRow[] = [];
  for (const r of current) {
    const location = isPlace(r.relation);
    if ((location && (hasDetails || !placeWord(r.place) || r.relation !== r.place)) || UNSEEN.has(r.relation)) continue;
    const key = keyOf(r);
    if (rows.some(row => row.key === key)) continue;
    const changed = !before.has(key);
    // 속성 값(비전 상태·내용물)은 관계가 아니라 노드 · 속성 · 값이다(받은 키 그대로, tv_1 · vision · turned_off)
    const value = Object.hasOwn(ATTRIBUTE_VALUES, r.relation) ? ATTRIBUTE_VALUES[r.relation as keyof typeof ATTRIBUTE_VALUES] : undefined;
    const attribute = value ? { node: node(r.subject), name: value.attribute, value: r.relation } : null;
    rows.push({ key, subject: node(r.subject), relation: value ? "" : r.relation, object: value ? "" : node(r.object), attribute, place: location ? "" : placeWord(r.place), changed,
      rank: (changed ? 0 : 2) + (isPerson(r.subject) || isPerson(r.object) ? 0 : 1) });
  }
  return keepRows(rows, limit);
}
