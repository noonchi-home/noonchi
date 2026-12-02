// World State → 트리거 판단용 키워드 글(판단 글). 2026-12-02 사용자 결정: 사진 AI가 사진 한 장의 장면그래프를 바로 답하고(VLM_FACTS_ONLY=1, src/observe/scene.ts),
// 판단 글은 그 장면그래프를 세 가지 줄로 그대로 적는다. 낱말은 World State 낱말 표(src/world/vocab.ts)의 영어 키 그대로다(뒤에서 다른 말로 옮기지 않는다).
//   사람 줄 {person}{장소}: 사람 속성은 장소만이다. 예 {person}{kitchen}
//   물건·가전 줄 {물건}{상태}{장소}: 예 {cup_2}{has_contents}{kitchen}, {tv_living}{screen_on}{living}
//   관계 줄 {person}{관계}{대상}: 예 {person}{sitting_on}{chair}, {person}{holding}{cup_2}, {person}{drinking_from}{cup_2}. 관계가 없으면 줄이 없다
// 자세 관계(sitting_on.chair 같은 값)는 사진 AI가 목록 낱말 하나로 답한 것을 관계와 대상으로 나눠 적는다. 쓰러짐 의심(관절)은 {person}{fallen_on}{floor}.
// 장소는 사람·물건 모두 방(거실·주방)이고 트윈이 채운다(2026-12-02 사용자 「장소는 거실 주방 등등 방기준」「물체 장소도 사람이랑 똑같다」).
// 같은 줄을 2초마다 다시 쓰지 않는다: 바뀐 것만 시각과 start·end로 쓰고(최근 windowMs), 이어지는 것은 [ongoing] 줄 하나로 쓴다.
// 2장 확인: World State가 같은 값이 두 답 이어 나오면 확인됨(confirmed)으로 올린다. 확인된 값만 쓰고, 확정 값은 2번 이어 안 나올 때까지 들고 있는다(Held).
// 들은 말 줄(「사람이 말함: 「…」」)은 말 트리거 판단에 쓰려고 그대로 둔다(2026-12-01 사용자 「들은 말만 다시 넣어」).
import type { WorldChange, WorldFact, WorldView } from "../../contract/world.js";
import { FACT_FRESH_MS, NOW_FACETS, POSE_FALL, POSTURE_RELATIONS, type Facet, type Target } from "../../world/vocab.js";

/** ms → 그 시간대(분)의 시:분:초. */
const clock = (ms: number, offsetMinutes: number) => new Date(ms + offsetMinutes * 60_000).toISOString().slice(11, 19);

const PERSON = "person";
/** 사람이 있던 자리가 화면 안인데 사람이 안 보임(World State person.vacant): 「자리 떠남」의 근거. */
export const SEAT_VACANT = `{${PERSON}}{left_seat}`;
/** 사람이 있던 자리가 화면 밖(World State person.out_of_view): 「자리 안 보임」의 근거(fsm 타이머 일시정지). */
export const SEAT_OUT_OF_VIEW = `{${PERSON}}{seat_out_of_view}`;
/** 장소·상태를 모를 때 칸에 쓰는 말. */
export const UNKNOWN = "unknown";

/** 물건 상태 줄로 쓰는 면(순서대로). 몸통(속이 비침·불투명)은 판단에 쓰지 않아 뺀다. */
const OBJECT_STATE_FACETS: readonly Facet[] = ["contents", "open", "screen", "use"];
/** 안 내용을 늘 적는 그릇: 확인된 내용물이 없으면 contents_unknown(모름)이다. */
const VESSELS: ReadonlySet<string> = new Set(["cup", "bottle", "beer_can", "bowl", "pot"]);

const node = (x: string) => `{${x}}`;
const line = (a: string, b: string, c: string) => `${node(a)}${node(b)}${node(c)}`;
/** 자세 관계 값(sitting_on.chair) → [관계, 대상]. */
const postureRelation = (v: string): [string, string] | undefined => {
  const r = POSTURE_RELATIONS.find((x) => v.startsWith(`${x}.`));
  return r ? [r, v.slice(r.length + 1)] : undefined;
};

/** 확인된 값이고, 지금만 맞는 면이면 FACT_FRESH_MS 안에 본 값인가(src/world/text.ts current와 같은 규칙에 확인됨을 더함). */
function sure(target: Target, facet: Facet, f: WorldFact | undefined, nowMs: number): f is WorldFact {
  return !!f && f.certainty === "confirmed" && (!NOW_FACETS[target].includes(facet) || nowMs - f.at_ms <= FACT_FRESH_MS);
}

/** 확정된 값을 들고 있는 칸(「대상|면」 → 값·시작 시각·확정 안 된 연속 횟수). 정한 규칙: 사진 2장 연속이면 확정, 2장 연속 안 나와야 없어짐.
 *  그래서 확정된 값은 새 값이 확정되거나 2번 이어 확정 값이 안 나올 때까지 그대로 둔다(한 장만 다르게 본 값으로 줄이 끝나지 않게). */
export type Held = Map<string, { value: string; since: number; miss: number }>;
/** 확정 값이 이만큼 이어 안 나오면 없어진 것으로 본다(사진 2장). */
const MISS_LIMIT = 2;

/** 지금 장면그래프 줄과 그 줄이 시작된 시각(촬영 시각). held: 확정 값을 들고 있는 칸(KeywordGraph가 부를 때마다 넘긴다, 없으면 이번 확정 값만).
 *  lastPersonPlace: 사람이 안 보일 때 쓰는 마지막 사람 장소(방). */
export function graphLines(world: WorldView, o: { nowMs: number; lastPersonPlace?: string; held?: Held }): { lines: Map<string, number>; personPlace: string | null } {
  const out = new Map<string, number>();
  const held: Held = o.held ?? new Map();
  const add = (text: string, since: number) => out.set(text, Math.min(out.get(text) ?? since, since));
  /** 그 칸의 값: 이번에 확정이면 그 값, 아니면 들고 있던 확정 값(2번 이어 안 나오면 버림). */
  const value = (key: string, target: Target, facet: Facet, f: WorldFact | undefined): { value: string; since: number } | undefined => {
    const was = held.get(key);
    if (sure(target, facet, f, o.nowMs)) {
      const v = { value: f.value, since: was?.value === f.value ? was.since : f.since_ms, miss: 0 };
      held.set(key, v);
      return v;
    }
    if (!was) return undefined;
    if (++was.miss >= MISS_LIMIT) { held.delete(key); return undefined; }
    return was;
  };
  const p = world.person;
  let personPlace: string | null = null;
  if (p.visible) {
    personPlace = p.room ?? UNKNOWN;
    add(`${node(PERSON)}${node(personPlace)}`, p.since_ms ?? o.nowMs);
    const rel = value("person|posture_rel", "person", "posture_rel", p.facts.posture_rel);
    const pr = rel && postureRelation(rel.value);
    if (pr) add(line(PERSON, pr[0], pr[1]), rel.since);
    const fall = p.facts.posture?.value === POSE_FALL ? p.facts.posture : undefined;
    if (fall) add(line(PERSON, "fallen_on", "floor"), fall.since_ms);
  } else {
    // 사람이 안 보이면 사람 칸과 관계 칸을 비운다: 돌아오면 다시 확정해야 쓴다
    for (const k of [...held.keys()]) if (k.startsWith("person|") || k.includes("|contact") || k.includes("|gaze")) held.delete(k);
    const last = o.lastPersonPlace ?? UNKNOWN;
    if (p.out_of_view) add(`${SEAT_OUT_OF_VIEW}${node(last)}`, p.since_ms ?? o.nowMs);
    else if (p.vacant) add(`${SEAT_VACANT}${node(last)}`, p.vacant.since_ms);
    else add(line(PERSON, "not_visible", UNKNOWN), p.since_ms ?? o.nowMs);
  }
  for (const ob of world.objects) {
    if (ob.status === "gone") continue;
    const placeFact = value(`${ob.id}|place`, "object", "place", ob.facts.place);
    const inHand = placeFact?.value === "in_hand" || p.holding.includes(ob.id);
    const place = ob.room ?? UNKNOWN;
    const placeSince = ob.first_seen_ms;
    let stated = false;
    for (const facet of OBJECT_STATE_FACETS) {
      const f = value(`${ob.id}|${facet}`, "object", facet, ob.facts[facet]);
      if (f) {
        add(line(ob.id, f.value, place), Math.max(f.since, placeSince));
        stated = true;
      } else if (facet === "contents" && VESSELS.has(ob.cls)) {
        add(line(ob.id, "contents_unknown", place), placeSince);
        stated = true;
      }
    }
    if (!stated) add(line(ob.id, "visible", place), placeSince);
    if (!p.visible || ob.status !== "present") continue;
    if (inHand) add(line(PERSON, "holding", ob.id), placeFact?.value === "in_hand" ? placeFact.since : ob.last_seen_ms);
    relations(ob.facts, "object", ob.id, value, add);
  }
  for (const fx of world.fixtures) {
    for (const facet of OBJECT_STATE_FACETS) {
      const f = value(`${fx.id}|${facet}`, "fixture", facet, fx.facts[facet]);
      if (f) add(line(fx.id, f.value, fx.room ?? UNKNOWN), f.since);
    }
    if (p.visible) relations(fx.facts, "fixture", fx.id, value, add);
  }
  return { lines: out, personPlace };
}

type ValueOf = (key: string, target: Target, facet: Facet, f: WorldFact | undefined) => { value: string; since: number } | undefined;
/** 사람 → 물건 관계 줄(contact·gaze 면). */
function relations(facts: Partial<Record<Facet, WorldFact>>, target: Target, id: string, value: ValueOf, add: (text: string, since: number) => void): void {
  for (const facet of ["contact", "gaze"] as const) {
    const f = value(`${id}|${facet}`, target, facet, facts[facet]);
    if (f) add(line(PERSON, f.value, id), f.since);
  }
}

/** 판단 글을 2초마다 만든다. 앞 글과 견줘 생긴 줄(start)·없어진 줄(end)을 시각과 함께 windowMs 동안 남기고, 지금 줄은 [ongoing]으로 쓴다.
 *  start·end 줄은 「HH:MM:SS 」로 시작하고 남아 있는 동안 글이 같다: fsm 쪽이 직전 판단 뒤 처음 보인 줄에 「(새로)」를 붙인다(noonchi-fsm pick.ts marked). */
export class KeywordGraph {
  private prev = new Map<string, { since: number; at: number }>();
  private events: { at: number; text: string }[] = [];
  private lastPersonPlace: string | undefined;
  private held: Held = new Map();

  constructor(private readonly o: { offsetMinutes: number; windowMs?: number }) {}

  text(world: WorldView, recent: readonly WorldChange[], nowMs: number): string {
    const at = (ms: number) => clock(ms, this.o.offsetMinutes);
    const { lines, personPlace } = graphLines(world, { nowMs, lastPersonPlace: this.lastPersonPlace, held: this.held });
    if (personPlace !== null && personPlace !== UNKNOWN) this.lastPersonPlace = personPlace;
    for (const [text, since] of lines) if (!this.prev.has(text)) this.events.push({ at: since, text: `start ${text}` });
    for (const [text, was] of this.prev) if (!lines.has(text)) this.events.push({ at: was.at, text: `end ${text}` });
    this.prev = new Map([...lines].map(([text, since]) => [text, { since, at: world.at_ms }]));
    const from = nowMs - (this.o.windowMs ?? 10_000);
    this.events = this.events.filter((e) => e.at >= from);
    const heard = recent.filter((c) => c.kind === "heard" && c.at_ms >= from && c.at_ms <= nowMs).map((c) => ({ at: c.at_ms, text: c.text }));
    const changes = [...this.events, ...heard].sort((a, b) => a.at - b.at).map((e) => `${at(e.at)} ${e.text}`);
    const ongoing = [...lines].sort((a, b) => a[1] - b[1]).map(([text, since]) => `[ongoing] ${text} since ${at(since)} (${Math.max(0, Math.round((nowMs - since) / 1000))}s)`);
    return [...changes, ...ongoing].join("\n");
  }
}
