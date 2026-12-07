// 장면 그래프 카드 자료: 지금 재생 시각까지 받은 가장 최근 VLM 장면 답의 관계와, 바로 앞 답에 없던 관계(바뀜).
// 답은 /perception/scene 노드 전달의 relations로 온다(받은 차례를 따른다: Agent Trace·현재 판단과 같다). 주어·대상·관계·장소는 받은 키 그대로 보인다.
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { SceneRelation } from "../../../src/contract/observe";
import { ATTRIBUTE_VALUES, CLASSES, GRAPH_ACTOR, GRAPH_NONE, POSTURE_RELATIONS, type AttributeValue, type RoomKey } from "../../../src/world/vocab";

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

function graphRow(r: SceneRelation, key: string, changed: boolean): SceneRow {
  const value = Object.hasOwn(ATTRIBUTE_VALUES, r.relation) ? ATTRIBUTE_VALUES[r.relation as keyof typeof ATTRIBUTE_VALUES] : undefined;
  const attribute = value ? { node: node(r.subject), name: value.attribute, value: r.relation } : null;
  return { key, subject: node(r.subject), relation: value ? "" : r.relation, object: value ? "" : node(r.object), attribute,
    place: isPlace(r.relation) ? "" : placeWord(r.place), changed,
    rank: (changed ? 0 : 2) + (isPerson(r.subject) || isPerson(r.object) ? 0 : 1) };
}

export const SCENE_CHANGE_DWELL_MS = 6500;
export type SceneChange = { row: SceneRow; since: number; expiresAt: number };
type SceneChangesAt = { at: number; present: ReadonlyMap<string, SceneChange> };
export type SceneChangeHistory = Partial<Record<"scene" | "closer", SceneChangesAt>>;

const residentRelations: ReadonlySet<string> = new Set([...POSTURE_RELATIONS, "walking"]);
export const isResidentSpatial = (row: SceneRow) => kind(row.subject) === "person" && residentRelations.has(row.relation);

export function updateSceneChanges(previous: SceneChangesAt | undefined, at: number, relations: readonly SceneRelation[]): SceneChangesAt {
  if (previous && at < previous.at) return previous;
  const present = new Map<string, SceneChange>();
  for (const relation of relations) {
    if (UNSEEN.has(relation.relation) || relation.relation === "not_visible") continue;
    const key = [relation.subject, relation.relation, relation.object, relation.place].join(" ");
    const row = graphRow(relation, key, true);
    const since = previous?.present.get(key)?.since ?? at;
    present.set(key, {row, since, expiresAt:(isResidentSpatial(row) ? at : since) + SCENE_CHANGE_DWELL_MS});
  }
  return {at, present};
}

const INTERACTIONS = new Set(["holding","mouth_on","placed_on","inside","stirring"]);
const changePriority = (row: SceneRow) => row.attribute?.name === "vision" || INTERACTIONS.has(row.relation) ? 0
  : row.attribute?.name === "place" ? 2 : 1;

export function sceneChanges(samples: readonly (SceneChangesAt | undefined)[], now: number): SceneChange[] {
  const [wide, ...closer] = samples;
  const changes = new Map<string, SceneChange>();
  let spatial = wide && wide.at <= now ? wide : undefined;
  for (const sample of closer) {
    if (sample && sample.at <= now && (!spatial || sample.at > spatial.at) &&
        [...sample.present.values()].some(change => isResidentSpatial(change.row))) spatial = sample;
  }
  for (const sample of samples) {
    if (!sample || sample.at > now) continue;
    for (const [key, change] of sample.present) {
      if (isResidentSpatial(change.row)) continue;
      if ((changes.get(key)?.since ?? Infinity) > change.since) changes.set(key, change);
    }
  }
  const posture = new Map<string, SceneChange>();
  for (const change of spatial?.present.values() ?? []) {
    if (!isResidentSpatial(change.row)) continue;
    const id = change.row.subject === "person_1" ? "person" : change.row.subject;
    if (!posture.has(id) || change.row.relation === "walking") posture.set(id, change);
  }
  return [...changes.values(), ...posture.values()].filter(change => now < change.expiresAt)
    .sort((a,b) => changePriority(a.row) - changePriority(b.row) || b.since - a.since);
}

export function recordedSceneChanges(through: readonly StoredNodeDelivery[], sha: string, ms: number) {
  const seen = new Set<string>();
  const samples = through.filter(row => row.topic === "/perception/scene" && row.relations && row.recording &&
    row.recording.ref.replace(/^sha256:/, "") === sha && row.recording.offsetMs <= ms)
    .sort((a,b) => (a.recording?.offsetMs ?? 0) - (b.recording?.offsetMs ?? 0));
  const history: SceneChangeHistory = {};
  for (const {recording, frame_id, observed_ms, scene_kind, relations} of samples) {
    if (!relations || !recording) continue;
    const kind = scene_kind === "closer_scene" ? "closer" : "scene";
    const key = [kind, frame_id, observed_ms, recording.offsetMs].join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    history[kind] = updateSceneChanges(history[kind], recording.offsetMs, relations);
  }
  return sceneChanges([history.scene, history.closer], ms);
}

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
    rows.push(graphRow(r, key, changed));
  }
  return keepRows(rows, limit);
}
