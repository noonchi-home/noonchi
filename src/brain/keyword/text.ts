// World State → 트리거 판단용 키워드 글(판단 글). 줄 하나가 B 장면그래프 온톨로지(src/world/vocab.ts) 요소 하나다(2026-12-03 슬라이드 v7):
//   사람 줄 {person}{장소}: 사람 장소 속성. 방, 또는 안 보이면 not_visible(자리 떠남 = 사람.장소 → 안 보임). 예 {person}{kitchen}, {person}{not_visible}
//   물건·가전 줄 {물건}{값}{방}: 내용물 속성(has_contents·empty·contents_unknown)이나 비전 상태 속성(turned_on·turned_off)과 그것이 있는 방. 값이 없으면 {물건}{방}
//   관계 줄 {주어}{관계}{대상}: 관계 일곱 가운데 판단 글에 오는 것. 사람 → 물건 holding·mouth_on(시연자가 들고 가는 컵은 {camera_holder}{holding}), 사람 → 가구 sitting_on·lying_on·standing_at,
//     물건 → 가구 placed_on·inside. 예 {person}{sitting_on}{chair}, {person}{mouth_on}{cup_2}, {cup_2}{inside}{sink}. 관계가 없으면 줄이 없다
// 가구 낱말은 World State 자리 사실의 가구 부분이다(on_table → table, in_sink → sink, src/brain/keyword/triggers.ts FURNITURE_WORDS).
// 장소는 사람·물건 모두 방(거실·주방)이고 트윈이 채운다(2026-12-02 사용자 「장소는 거실 주방 등등 방기준」「물체 장소도 사람이랑 똑같다」).
// 같은 줄을 2초마다 다시 쓰지 않는다: 바뀐 것만 시각과 start·end로 쓰고(최근 windowMs), 이어지는 것은 [ongoing] 줄 하나로 쓴다.
// 2장 확인: World State가 같은 값이 두 답 이어 나오면 확인됨(confirmed)으로 올린다. 확인된 값만 쓰고, 확정 값은 2번 이어 안 나올 때까지 들고 있는다(Held).
// 들은 말 줄(「사람이 말함: 「…」」)은 말 트리거 판단에 쓰려고 그대로 둔다(2026-12-01 사용자 「들은 말만 다시 넣어」).
import type { WorldChange, WorldFact, WorldView } from "../../contract/world.js";
import { FACT_FRESH_MS, GRAPH_ACTOR, NOW_FACETS, POSTURE_RELATIONS, RELATIONS, VISION_FACT, type Facet, type Target } from "../../world/vocab.js";

/** ms → 그 시간대(분)의 시:분:초. */
const clock = (ms: number, offsetMinutes: number) => new Date(ms + offsetMinutes * 60_000).toISOString().slice(11, 19);

const PERSON = "person";
/** 사람 장소 값: 안 보임. */
export const NOT_VISIBLE = "not_visible";
/** 방을 모를 때 칸에 쓰는 말. */
export const UNKNOWN = "unknown";

/** 물건 상태 줄로 쓰는 면: 내용물과 비전 상태(화면·작동). 열림·몸통은 온톨로지 속성이 아니라 쓰지 않는다. */
const OBJECT_STATE_FACETS: readonly Facet[] = ["contents", "screen", "use"];
/** World State 화면·작동 사실 → 비전 상태 값(src/world/vocab.ts VISION_FACT의 반대: screen_on → turned_on). */
const VISION_VALUE: ReadonlyMap<string, string> = new Map(Object.values(VISION_FACT).flatMap((m) => Object.entries(m).map(([vision, state]) => [state, vision] as const)));
/** 안 내용을 늘 적는 그릇: 확인된 내용물이 없으면 contents_unknown(모름)이다. */
const VESSELS: ReadonlySet<string> = new Set(["cup", "bottle", "beer_can", "bowl", "pot"]);

const node = (x: string) => `{${x}}`;
const line = (a: string, b: string, c: string) => `${node(a)}${node(b)}${node(c)}`;
/** 자세 관계 값(sitting_on.chair) → [관계, 대상]. */
const postureRelation = (v: string): [string, string] | undefined => {
  const r = POSTURE_RELATIONS.find((x) => v.startsWith(`${x}.`));
  return r ? [r, v.slice(r.length + 1)] : undefined;
};
/** 물건 자리 사실(on_table, in_sink) → [관계, 가구]. 손에 있음은 사람의 holding 관계로 따로 쓴다. */
const placement = (v: string): [string, string] | undefined => {
  const m = /^(on|in)_(.+)$/.exec(v);
  return m && v !== "in_hand" ? [m[1] === "in" ? "inside" : "placed_on", m[2]!] : undefined;
};

/** 지금만 맞는 면이면 FACT_FRESH_MS 안에 본 값인가(src/world/text.ts current와 같은 규칙). */
const fresh = (target: Target, facet: Facet, f: WorldFact, nowMs: number) => !NOW_FACETS[target].includes(facet) || nowMs - f.at_ms <= FACT_FRESH_MS;
/** 확인된 값이고 fresh인가. */
function sure(target: Target, facet: Facet, f: WorldFact | undefined, nowMs: number): f is WorldFact {
  return !!f && f.certainty === "confirmed" && fresh(target, facet, f, nowMs);
}
/** 앉아 있음 관계 값(sitting_on.sofa)인가. */
const sitting = (v: string) => v.startsWith("sitting_on.");

/** 확정된 값을 들고 있는 칸(「대상|면」 → 값·시작 시각·확정 안 된 연속 횟수). 정한 규칙: 사진 2장 연속이면 확정, 2장 연속 안 나와야 없어짐.
 *  그래서 확정된 값은 새 값이 확정되거나 2번 이어 확정 값이 안 나올 때까지 그대로 둔다(한 장만 다르게 본 값으로 줄이 끝나지 않게). */
export type Held = Map<string, { value: string; since: number; miss: number }>;
/** 확정 값이 이만큼 이어 안 나오면 없어진 것으로 본다(사진 2장). */
const MISS_LIMIT = 2;

/** 지금 장면그래프 줄과 그 줄이 시작된 시각(촬영 시각). held: 확정 값을 들고 있는 칸(KeywordGraph가 부를 때마다 넘긴다, 없으면 이번 확정 값만). */
export function graphLines(world: WorldView, o: { nowMs: number; held?: Held }): Map<string, number> {
  const out = new Map<string, number>();
  const held: Held = o.held ?? new Map();
  const add = (text: string, since: number) => out.set(text, Math.min(out.get(text) ?? since, since));
  // 앉아 있음은 그 자리가 이 사진 답에 나왔는데 사람이 없거나, 일어나 떠나는 것(다른 자세 값)을 볼 때만 끝난다: 시연자 카메라가 움직여 자리가
  // 화면 밖이 된 사진(답에 그 자리가 없음)은 놓친 것으로 세지 않는다(2026-12-03 control 결정, 09 50~87초). 답이 자리를 싣지 않으면(seats_seen 없음) 옛 규칙이다
  const seats = world.household_photo?.seats_seen;
  const away = (v: string) => sitting(v) && seats !== undefined && !seats.includes(v.slice(v.indexOf(".") + 1));
  /** 그 칸의 값: 이번에 확정이면 그 값, 아니면 들고 있던 확정 값(2번 이어 안 나오면 버림). */
  const value = (key: string, target: Target, facet: Facet, f: WorldFact | undefined): { value: string; since: number } | undefined => {
    const was = held.get(key);
    // 앉아 있음이 사진 사이에 끊기지 않고 이어지는 동안은 VLM이 자리 이름을 바꿔 불러도 같은 자리다: 처음 이름을 지킨다(2026-12-03 control 결정,
    // 01은 소파를 사진마다 couch · chair로 번갈아 불렀다). 끊김은 다른 자세 값이 확정되거나, 앉음 값이 2번 이어 안 나오거나, 사람이 안 보일 때다
    if (facet === "posture_rel" && was && f && sitting(was.value) && sitting(f.value) && fresh(target, facet, f, o.nowMs)) {
      was.miss = 0;
      return was;
    }
    if (sure(target, facet, f, o.nowMs)) {
      const v = { value: f.value, since: was?.value === f.value ? was.since : f.since_ms, miss: 0 };
      held.set(key, v);
      return v;
    }
    if (!was) return undefined;
    if (facet === "posture_rel" && away(was.value)) return was;
    if (++was.miss >= MISS_LIMIT) { held.delete(key); return undefined; }
    return was;
  };
  const p = world.person;
  if (p.visible) {
    // 트윈 방을 모르면(영상 촬영은 사람 바닥 위치가 없다) 장면 그래프 답이 사람 장소로 말한 방을 쓰고, 보이는 동안 답이 방을 빠뜨려도 지킨다(06)
    const said = world.household_photo?.person_room;
    if (said) held.set("person|room", { value: said, since: p.since_ms ?? o.nowMs, miss: 0 });
    add(`${node(PERSON)}${node(p.room ?? held.get("person|room")?.value ?? UNKNOWN)}`, p.since_ms ?? o.nowMs);
    const rel = value("person|posture_rel", "person", "posture_rel", p.facts.posture_rel);
    const pr = rel && postureRelation(rel.value);
    if (pr) add(line(PERSON, pr[0], pr[1]), rel.since);
  } else {
    // 사람이 안 보이면 사람 칸과 관계 칸을 비운다: 돌아오면 다시 확정해야 쓴다. 시각은 사람이 없는 첫 사진(못 본 구간의 시작)이다.
    // 앉은 자리가 이 사진 답에 없으면(카메라가 자리를 벗어남, 위 away) 앉아 있음은 들고 있다. 이 사진 답이 앉아 있음을 말하면(사람 보임이 YOLO 프레임을
    // 기다리는 중, 실제 09 89초) 자리에 사람이 없는 것이 아니다
    const sat = held.get("person|posture_rel");
    const said = p.facts.posture_rel;
    const keep = !!sat && (away(sat.value) || (sitting(sat.value) && !!said && sitting(said.value) && fresh("person", "posture_rel", said, o.nowMs)));
    for (const k of [...held.keys()]) if ((k.startsWith("person|") && !(keep && k === "person|posture_rel")) || k.includes("|contact")) held.delete(k);
    add(`${node(PERSON)}${node(NOT_VISIBLE)}`, Math.min(p.vacant?.since_ms ?? Infinity, p.since_ms ?? o.nowMs));
    const pr = keep && postureRelation(sat.value);
    if (pr) add(line(PERSON, pr[0], pr[1]), sat.since);
  }
  for (const ob of world.objects) {
    if (ob.status === "gone") continue;
    const placeFact = value(`${ob.id}|place`, "object", "place", ob.facts.place);
    const inHand = placeFact?.value === "in_hand" || p.holding.includes(ob.id);
    const room = ob.room ?? UNKNOWN;
    const placeSince = ob.first_seen_ms;
    let stated = false;
    for (const facet of OBJECT_STATE_FACETS) {
      const f = value(`${ob.id}|${facet}`, "object", facet, ob.facts[facet]);
      const v = f && (facet === "contents" ? f.value : VISION_VALUE.get(f.value));
      if (f && v) {
        add(line(ob.id, v, room), Math.max(f.since, placeSince));
        stated = true;
      } else if (facet === "contents" && VESSELS.has(ob.cls)) {
        add(line(ob.id, "contents_unknown", room), placeSince);
        stated = true;
      }
    }
    if (!stated) add(`${node(ob.id)}${node(room)}`, placeSince);
    const put = !inHand && placeFact ? placement(placeFact.value) : undefined;
    if (put) add(line(ob.id, put[0], put[1]), placeFact!.since);
    const heldSince = placeFact?.value === "in_hand" ? placeFact.since : ob.last_seen_ms;
    // 시연자(폰을 든 사람, 로봇 실행을 대신한다)가 들고 가는 컵은 사람이 든 것이 아니다: 실행 중 취소((사람, 들고 있다, 그 컵) 시작)를 부르지 않는다
    if (inHand && ob.status === "present" && ob.handling?.actor === "performer" && ob.handling.action === "carry") {
      add(line(GRAPH_ACTOR.id, "holding", ob.id), heldSince);
      continue;
    }
    if (!p.visible || ob.status !== "present") continue;
    if (inHand) add(line(PERSON, "holding", ob.id), heldSince);
    const contact = value(`${ob.id}|contact`, "object", "contact", ob.facts.contact);
    if (contact && Object.hasOwn(RELATIONS, contact.value)) add(line(PERSON, contact.value, ob.id), contact.since);
  }
  for (const fx of world.fixtures) {
    for (const facet of OBJECT_STATE_FACETS) {
      const f = value(`${fx.id}|${facet}`, "fixture", facet, fx.facts[facet]);
      const v = f && VISION_VALUE.get(f.value);
      if (f && v) add(line(fx.id, v, fx.room ?? UNKNOWN), f.since);
    }
  }
  return out;
}

/** 판단 글을 2초마다 만든다. 앞 글과 견줘 생긴 줄(start)·없어진 줄(end)을 시각과 함께 windowMs 동안 남기고, 지금 줄은 [ongoing]으로 쓴다.
 *  start·end 줄은 「HH:MM:SS 」로 시작하고 남아 있는 동안 글이 같다: fsm 쪽이 직전 판단 뒤 처음 보인 줄에 「(새로)」를 붙인다(noonchi-fsm pick.ts marked). */
export class KeywordGraph {
  private prev = new Map<string, { since: number; at: number }>();
  private events: { at: number; text: string }[] = [];
  private held: Held = new Map();

  constructor(private readonly o: { offsetMinutes: number; windowMs?: number }) {}

  text(world: WorldView, recent: readonly WorldChange[], nowMs: number): string {
    const at = (ms: number) => clock(ms, this.o.offsetMinutes);
    const lines = graphLines(world, { nowMs, held: this.held });
    for (const [text, since] of lines) if (!this.prev.has(text)) this.events.push({ at: since, text: `start ${text}` });
    for (const [text, was] of this.prev) if (!lines.has(text)) this.events.push({ at: was.at, text: `end ${text}` });
    // 끝 줄 시각: 그 줄이 있던 마지막 글의 사진 촬영 시각(nowMs, 다른 값이 처음 보인 사진 또는 처음 안 나온 사진). 집 상태를 낸 시각(VLM 답 뒤)이 아니다
    this.prev = new Map([...lines].map(([text, since]) => [text, { since, at: nowMs }]));
    const from = nowMs - (this.o.windowMs ?? 10_000);
    this.events = this.events.filter((e) => e.at >= from);
    const heard = recent.filter((c) => c.kind === "heard" && c.at_ms >= from && c.at_ms <= nowMs).map((c) => ({ at: c.at_ms, text: c.text }));
    const changes = [...this.events, ...heard].sort((a, b) => a.at - b.at).map((e) => `${at(e.at)} ${e.text}`);
    const ongoing = [...lines].sort((a, b) => a[1] - b[1]).map(([text, since]) => `[ongoing] ${text} since ${at(since)} (${Math.max(0, Math.round((nowMs - since) / 1000))}s)`);
    return [...changes, ...ongoing].join("\n");
  }
}
