// 장면 그래프 카드 자료: 지금 재생 시각까지 받은 가장 최근 VLM 장면 답의 관계와, 바로 앞 답에 없던 관계(바뀜).
// 답은 /perception/scene 노드 전달의 relations로 온다(받은 시각을 따른다: Agent Trace·현재 판단·Node Bus와 같다). 주어·대상은 종류 낱말이고 「종류_번호」 꼴도 읽는다. 낱말은 src/world/vocab.ts graphWord만 쓴다.
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { SceneRelation } from "../../../src/contract/observe";
import { ATTRIBUTE_VALUES, CLASSES, GRAPH_ACTOR, graphRelationWord, graphWord } from "../../../src/world/vocab";

/** 카드가 먼저 잡아 보는 줄 자리 수. 카드는 열의 남는 높이를 받고(크기 고정, 2026-12-01 사용자 결정), 들어가지 않는 줄 자리는 뺀다(SceneGraphCard). */
export const SCENE_MAX = 8;

/** rank: 넘칠 때 남기는 차례(작을수록 먼저). 바뀐 관계 → 사람 관계 → 물건 관계. */
export interface SceneRow { key: string; subject: string; relation: string; object: string; place: string; changed: boolean; rank: number }

/** 「cup_1」 → 「cup」. 낱말 표에 있는 낱말(dining_table 등)은 그대로. */
function kind(word: string) {
  if (Object.hasOwn(CLASSES, word)) return word;
  return /^([a-z_]+)_\d+$/.exec(word)?.[1] ?? word;
}
const label = (word: string) => graphWord(kind(word)) || "—";
/** 칩 글: 종류 이름 뒤에 그 물건 번호를 붙인다(「person_1」 → 「사람1」, 대시보드 오른쪽 열 시안 2026-12-03). 번호 없는 낱말(dining_table)은 이름만. none은 빈 글. */
const node = (word: string) => {
  const name = graphWord(kind(word));
  const n = /_(\d+)$/.exec(word)?.[1];
  return name && n ? name + n : name;
};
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
  if (!current?.relations) return null;
  const before = new Set((previous?.relations ?? []).map(keyOf));
  const rows: SceneRow[] = [];
  for (const r of current.relations) {
    if (isPlace(r.relation)) continue;
    const key = keyOf(r);
    if (rows.some(row => row.key === key)) continue;
    const changed = !before.has(key);
    rows.push({ key, subject: node(r.subject), relation: graphRelationWord(r.relation), object: node(r.object), place: label(r.place), changed,
      rank: (changed ? 0 : 2) + (isPerson(r.subject) || isPerson(r.object) ? 0 : 1) });
  }
  return keepRows(rows, limit);
}
