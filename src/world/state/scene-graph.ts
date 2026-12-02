// 읽기 층: VLM 장면 그래프(사진마다 관계 묶음)를 World State가 받는 사실(물건·상태·사람·household 신호)로 바꾼다.
// 사진 하나로 정하는 것(자리·자세·화면·내용물·따름)과 최근 사진 흐름으로 정하는 것(마시는 중·떠남·돌아옴·싱크대에 놓음·리모컨 끔)이 있다.
// 실시간 관찰과 녹화 재생이 같은 읽기 층을 쓴다(src/observe/pipeline.ts). 낱말은 src/world/vocab.ts에서만 나온다.
import type { HouseholdObservation, SceneGraph, SceneObject, SceneObservation, SceneRelation } from "../../contract/observe.js";
import type { CupMotionClaim } from "../../contract/pictured-cup.js";
import { FOOD, INSIDE_VISIBLE, GRAPH_ACTOR, GRAPH_NONE, GRAPH_STATES, PLACES, STATES, VLM_FIND, graphWord, type PlaceEntry, type PlaceKey, type SCENE_STATES } from "../vocab.js";

type SceneState = (typeof SCENE_STATES)[number];

/** 읽기 층에 넣는 사진 하나: 촬영 시각, 그 사진 크기와 YOLO 감지(엔진 프레임 픽셀), VLM 관계 답, 치운 컵 기억이 있는가. */
export interface GraphPhoto {
  frameId: string;
  at: number;
  width: number;
  height: number;
  dets: readonly { id: string; class: string; box: readonly [number, number, number, number] }[];
  graph: SceneGraph;
  memory?: boolean;
}

/** 「마시는 중」을 정하는 최근 사진 수(지금 사진 포함). */
export const DRINK_PHOTOS = 3;
/** 흐름 규칙이 돌아보는 길이(ms). 떠남도 이보다 오래되면 끝난다. */
const HISTORY_MS = 300_000;
/** 리모컨을 향한 사진과 화면이 꺼진 사진 사이(ms): 사진 간격 약 2초의 이어진 두 장. */
const REMOTE_MS = 3500;

const placeOf = (word: string): PlaceKey | undefined => (Object.hasOwn(PLACES, word) ? (word as PlaceKey) : undefined);
const isGraphState = (r: string) => (GRAPH_STATES as readonly string[]).includes(r);

/** 한 사진의 관계를 사람·물건별 사실로 푼 것. */
interface Read {
  at: number;
  frameId: string;
  cls: (entity: string) => string | undefined;
  people: string[];
  cups: string[];
  /** 물건 → 든 주체(사람·camera_holder, 손만 말한 답은 "hand"). */
  holder: Map<string, string>;
  /** 들지 않은 물건 → 놓인 장소. */
  rest: Map<string, PlaceKey>;
  sitting: Map<string, PlaceKey | undefined>;
  standing: Set<string>;
  walking: Set<string>;
  away: Set<string>;
  /** 사람 → 입에 댄 그릇. */
  mouth: Map<string, string>;
  /** 받는 컵 → 따르는 사람. */
  pour: Map<string, string>;
  /** 내려 넣는 물건 → [주체, 장소]. */
  lowering: Map<string, [string, PlaceKey | undefined]>;
  looking: Map<string, string[]>;
  pointing: Map<string, string>;
  unary: Map<string, string[]>;
  fully: Set<string>;
  relations: readonly SceneRelation[];
  /** 그 사진 감지 번호(종류별). */
  detsOf: (cls: string) => string[];
  /** 아래는 읽기 층이 정한 값. */
  drinking: Set<string>;
  sip: { cup: string; by: string } | null;
  tableCup: string | null;
  carry: { cup: string; by: string } | null;
}

function parse(p: GraphPhoto): Read {
  const detClass = new Map(p.dets.map(d => [d.id, d.class]));
  const cls = (e: string) => detClass.get(e) ?? (e === GRAPH_ACTOR.id ? e : placeOf(e) ? e : /^([a-z_]+)_\d+$/.exec(e)?.[1]);
  const rels = p.graph.relations;
  const holder = new Map<string, string>();
  const lowering = new Map<string, [string, PlaceKey | undefined]>();
  for (const r of rels) {
    if (r.relation === "holding") holder.set(r.object, r.subject);
    if (r.relation === "lowering_into") { holder.set(r.object, r.subject); lowering.set(r.object, [r.subject, placeOf(r.place)]); }
  }
  // 손에 든 채 싱크대 안(또는 위)에 있다고도 답한 물건은 싱크대에 내려 넣는 중이다
  for (const r of rels) {
    const by = holder.get(r.subject);
    if (!by || lowering.has(r.subject) || (r.relation !== "inside" && r.relation !== "placed_on")) continue;
    if (r.place === "sink" || r.object === "sink" || detClass.get(r.object) === "sink") lowering.set(r.subject, [by, "sink"]);
  }
  // 「손 위에 놓임」만 말한 답도 든 물건이다(든 사람은 모름)
  for (const r of rels) if ((r.relation === "placed_on" || r.relation === "inside") && (r.object === "hand" || r.place === "hand") && !holder.has(r.subject)) holder.set(r.subject, "hand");
  const rest = new Map<string, PlaceKey>();
  for (const r of rels) {
    if ((r.relation !== "placed_on" && r.relation !== "inside") || holder.has(r.subject)) continue;
    const where = [placeOf(r.object), placeOf(r.place)].find(w => w && "state" in PLACES[w] && w !== "hand");
    if (where && !rest.has(r.subject)) rest.set(r.subject, where);
  }
  const each = <T>(rel: string, f: (r: SceneRelation) => T | undefined) => rels.filter(r => r.relation === rel).map(f).filter((x): x is T => x !== undefined);
  const sitting = new Map(each("sitting_on", r => [r.subject, placeOf(r.object) ?? placeOf(r.place)] as [string, PlaceKey | undefined]));
  const looking = new Map<string, string[]>();
  for (const r of rels) if (r.relation === "looking_at") looking.set(r.subject, [...(looking.get(r.subject) ?? []), r.object]);
  const unary = new Map<string, string[]>();
  for (const r of rels) if (isGraphState(r.relation)) unary.set(r.subject, [...(unary.get(r.subject) ?? []), r.relation]);
  const pour = new Map<string, string>();
  for (const r of rels) {
    if (r.relation !== "pouring_into") continue;
    const by = cls(r.subject) === "person" ? r.subject : holder.get(r.subject);
    if (by) pour.set(r.object, by);
  }
  const mentioned = new Set(rels.flatMap(r => [r.subject, r.object]));
  const people = [...mentioned].filter(e => cls(e) === "person");
  const cups = [...mentioned].filter(e => cls(e) === "cup");
  return {
    at: p.at, frameId: p.frameId, cls, detsOf: c => p.dets.filter(d => d.class === c).map(d => d.id), people, cups, holder, rest, sitting, looking, unary, pour, lowering, relations: rels,
    standing: new Set(each("standing_at", r => r.subject)),
    walking: new Set([...each("walking_toward", r => r.subject), ...each("walking_away_from", r => r.subject)]),
    away: new Set(each("walking_away_from", r => r.subject)),
    mouth: new Map(each("mouth_on", r => [r.subject, r.object] as [string, string])),
    pointing: new Map(each("pointing_remote_at", r => [r.subject, r.object] as [string, string])),
    fully: new Set(each("fully_visible", r => r.subject)),
    drinking: new Set(), sip: null, tableCup: null, carry: null,
  };
}

/** 식탁에 놓인 컵이 하나뿐이면 그 컵. */
const tableCupOf = (r: Read) => {
  const cups = [...r.rest].filter(([e, at]) => r.cls(e) === "cup" && "dining" in PLACES[at]).map(([e]) => e);
  return cups.length === 1 ? cups[0]! : null;
};
const atDiningTable = (r: Read, person: string) => r.relations.some(x => x.subject === person &&
  (x.relation === "walking_toward" || x.relation === "standing_at" || x.relation === "sitting_on") &&
  [x.object, x.place].some(w => { const k = placeOf(w); return !!k && "dining" in PLACES[k]; }));
const diningSeen = (r: Read) => [...r.fully].some(w => { const k = placeOf(w); return !!k && "dining" in PLACES[k]; });
const looksAtTable = (r: Read, person: string) => (r.looking.get(person) ?? []).some(w => { const k = placeOf(w); return !!k && "dining" in PLACES[k]; });
const sees = (r: Read) => ({ one: r.people.length === 1, cups: r.cups.length });

export class SceneGraphReader {
  private reads: Read[] = [];
  /** 지금 이어지는 떠남(식탁에 컵을 두고 간 때와 그 전 마신 사진). 돌아옴 주장을 내면 끝난다. */
  private departure: { at: number; sip: Read } | null = null;

  read(photo: GraphPhoto): SceneObservation {
    const r = parse(photo);
    while (this.reads.length && r.at - this.reads[0]!.at > HISTORY_MS) this.reads.shift();
    const before = this.reads.filter(x => x.at < r.at);
    const previous = before.at(-1) ?? null;
    // 마시는 중: 최근 사진(지금 포함 DRINK_PHOTOS장) 안에 앉음과 같은 컵 듦·입에 댐이 있다. 한 사람만 보이는 사진들은 같은 사람이다
    const recent = [...before.slice(-(DRINK_PHOTOS - 1)), r];
    const solo = recent.every(x => x.people.length <= 1);
    const same = (x: Read, person: string) => solo ? x.people : x.people.filter(p => p === person);
    for (const person of r.people) {
      const sat = recent.some(x => same(x, person).some(p => x.sitting.has(p)));
      const sipped = recent.some(x => same(x, person).some(p => { const cup = x.mouth.get(p); return !!cup && x.holder.get(cup) === p; }));
      if (sat && sipped) r.drinking.add(person);
    }
    // 마신 컵은 컵 종류만: 입에 댄 것이 컵이 아니면(병) 컵 마심이 아니다
    const drinker = r.people.find(p => r.drinking.has(p));
    const mouthed = drinker ? r.mouth.get(drinker) : undefined;
    const held = drinker ? [...r.holder].find(([e, h]) => h === drinker && r.cls(e) === "cup")?.[0] : undefined;
    r.sip = !drinker ? null : mouthed ? (r.cls(mouthed) === "cup" && r.holder.get(mouthed) === drinker ? { cup: mouthed, by: drinker } : null)
      : held ? { cup: held, by: drinker } : null;
    r.tableCup = tableCupOf(r);
    r.carry = this.carryOf(r);
    const household = this.household(r, previous, photo.memory === true);
    this.reads = [...before, r, ...this.reads.filter(x => x.at > r.at)];
    return { observations: this.observations(r), objects: objectsOf(r, photo), household, relations: named(r) };
  }

  /** 들고 감: 폰을 든 사람이 든 컵, 또는 걷는 사람이 든 컵(마시려고 든 것은 아니다). */
  private carryOf(r: Read): { cup: string; by: string } | null {
    for (const [cup, by] of r.holder) {
      if (r.cls(cup) !== "cup" || r.drinking.has(by) || r.sitting.has(by)) continue;
      if (by === GRAPH_ACTOR.id || (r.cls(by) === "person" && r.walking.has(by))) return { cup, by };
    }
    return null;
  }

  private household(r: Read, previous: Read | null, memory: boolean): HouseholdObservation {
    const tvs = (x: Read) => [...new Set(x.relations.flatMap(y => [y.subject, y.object]))].filter(e => x.cls(e) === "tv");
    const people = r.people.map(p => {
      const looked = r.looking.get(p) ?? [];
      const attention = looked.some(e => r.cls(e) === "tv") ? "toward_tv" as const : looked.length ? "elsewhere" as const : "unknown" as const;
      return { id: r.cls(p) === "person" && !/_\d+$/.test(p) ? p : null, attention };
    });
    const seatWords = (Object.keys(PLACES) as PlaceKey[]).filter(k => "seat" in PLACES[k]);
    const seats = seatWords.some(k => r.fully.has(k)) ? "clear" as const
      : r.relations.some(x => seatWords.some(k => x.object === k || x.place === k)) ? "obscured" as const : "unknown" as const;
    const food = [...r.rest].some(([e, at]) => (FOOD as readonly string[]).includes(r.cls(e) ?? "") && "dining" in PLACES[at]);
    const tableSeen = (Object.keys(PLACES) as PlaceKey[]).some(k => "dining" in PLACES[k] && r.fully.has(k));
    const dining_food = food ? "yes" as const : tableSeen ? "no" as const : "unknown" as const;
    // 컵 없는 식탁에 다가와 그 위를 보는 사람(식탁 전부 보임)
    const arrival = r.people.length === 1 && tableSeen && !r.tableCup && ![...r.holder.values()].includes(r.people[0]!) &&
      atDiningTable(r, r.people[0]!) && looksAtTable(r, r.people[0]!) ? r.people[0]! : null;
    const pourEntry = r.people.length === 1 ? [...r.pour].find(([cup, by]) => by === r.people[0] && r.cls(cup) === "cup") : undefined;
    // 리모컨 끔: 지금 TV 하나가 꺼졌고, 이 사진이나 REMOTE_MS 안 앞 사진에서 한 사람이 TV에 리모컨을 향했으며, 그 안의 앞 사진에 TV가 켜져 있었다
    const near = this.reads.filter(x => x.at < r.at && r.at - x.at <= REMOTE_MS);
    const pointed = (x: Read) => x.people.length === 1 && [...x.pointing.values()].some(t => x.cls(t) === "tv");
    const lit = (x: Read) => tvs(x).length === 1 && (x.unary.get(tvs(x)[0]!) ?? []).includes("screen_on");
    const off = r.people.length === 1 && tvs(r).length === 1 && (r.unary.get(tvs(r)[0]!) ?? []).includes("screen_off");
    const remote = off && (pointed(r) || near.some(pointed)) && near.some(lit) ? tvs(r)[0]! : null;
    return {
      people, seats, dining_food, remote_off_tv: remote,
      cup_drinking: r.sip, cup_on_dining_table: r.tableCup,
      cup_handling: this.handling(r, previous),
      cup_free_table_arrival: arrival, cup_missing_on_return: memory ? arrival : null,
      cup_pouring: pourEntry ? { cup: pourEntry[0], by: pourEntry[1] } : null,
      cup_motion: this.motion(r),
      held_cup_over_basin: this.basin(r),
    };
  }

  /** 들고 감, 또는 앞 사진에서 싱크대에 내려 넣던 컵을 이 사진에서 놓음. */
  private handling(r: Read, previous: Read | null): HouseholdObservation["cup_handling"] {
    const lowered = previous && [...previous.lowering].find(([cup, [, at]]) => previous.cls(cup) === "cup" && at === "sink");
    if (lowered) {
      const [cup, [by]] = lowered;
      if (![...r.holder.values()].includes(by)) {
        const inSink = [...r.rest].filter(([e, at]) => r.cls(e) === "cup" && at === "sink").map(([e]) => e);
        return { cup: inSink.length === 1 ? inSink[0]! : cup, by: by === GRAPH_ACTOR.id || r.people.includes(by) ? by : "previous_carrier", action: "place_in_sink" };
      }
    }
    // 싱크대 앞에서 컵을 들던 사람이 이 사진에서 손을 비웠고 컵 하나가 싱크대 안에 보인다
    const inSink = [...r.rest].filter(([e, at]) => r.cls(e) === "cup" && at === "sink").map(([e]) => e);
    const atSink = (x: Read, actor: string) => x.relations.some(y => y.subject === actor && (y.place === "sink" || y.object === "sink" || x.cls(y.object) === "sink"));
    const carrier = previous && [...previous.holder].find(([cup, by]) => previous.cls(cup) === "cup" && by !== "hand" && atSink(previous, by))?.[1];
    if (carrier && inSink.length === 1 && ![...r.holder.values()].includes(carrier))
      return { cup: inSink[0]!, by: carrier === GRAPH_ACTOR.id || r.people.includes(carrier) ? carrier : "previous_carrier", action: "place_in_sink" };
    return r.carry ? { ...r.carry, action: "carry" } : null;
  }

  /** 싱크대 쥠: 폰을 든 사람이 컵을 싱크대에 내려 넣는 중이고, 그 전 사진에서 컵을 들고 왔다. */
  private basin(r: Read): HouseholdObservation["held_cup_over_basin"] {
    const entry = [...r.lowering].find(([cup, [by, at]]) => r.cls(cup) === "cup" && by === GRAPH_ACTOR.id && at === "sink");
    const sinks = r.detsOf("sink");
    if (!entry || sinks.length !== 1) return null;
    const carried = this.reads.filter(x => x.at < r.at && x.carry?.by === GRAPH_ACTOR.id).at(-1);
    if (!carried) return null;
    const grip: NonNullable<HouseholdObservation["held_cup_over_basin"]> = { cup: entry[0], sink: sinks[0]!, carry_ms: carried.at,
      identity: "same_camera_holder_and_cup", contact: "gripped_at_open_kitchen_basin_rim" };
    return grip;
  }

  /** 떠남·돌아옴 주장(사진 시각은 이 읽기 층이 본 사진들). */
  private motion(r: Read): CupMotionClaim | null {
    const history = this.reads.filter(x => x.at < r.at);
    // 떠남이 끝남: 5분이 지남, 컵을 들고 감, 컵이 싱크대에 감, 사람 없는 다 보이는 식탁에 컵이 없음
    if (this.departure && (r.at - this.departure.at > HISTORY_MS || !!r.carry || [...r.lowering.values()].some(([, at]) => at === "sink") ||
        [...r.rest].some(([e, at]) => r.cls(e) === "cup" && at === "sink") || (r.people.length === 0 && diningSeen(r) && !r.tableCup))) this.departure = null;
    const plain = (from: number) => [...history.filter(x => x.at >= from), r].every(x => x.people.length <= 1 && x.cups.length <= 1);
    if (!this.departure) {
      const sip = history.filter(x => x.sip).at(-1);
      if (!sip || !r.tableCup || !(r.people.length === 0 || r.people.some(p => r.away.has(p)))) return null;
      const after = history.filter(x => x.at > sip.at);
      const moving = after.filter(x => x.tableCup && x.people.length === 1 && x.away.has(x.people[0]!)).at(-1);
      const beside = moving && after.filter(x => x.at < moving.at && x.tableCup && x.people.length === 1 && !x.sip &&
        ![...x.holder].some(([e]) => x.cls(e) === "cup")).at(-1);
      if (!moving || !beside || !plain(sip.at)) return null;
      this.departure = { at: r.at, sip };
      return { action: "leave", cup: r.tableCup, drinking_ms: sip.at, left_ms: null, before_ms: beside.at, motion_ms: moving.at, pour_ms: null,
        identity: "same_person_and_cup", alternatives: "none_visible", motion: "person_moves_away_without_cup" };
    }
    const { sip } = this.departure;
    const since = history.filter(x => x.at >= this.departure!.at);
    const approach = since.find(x => x.people.length === 1 && atDiningTable(x, x.people[0]!) &&
      since.some(y => y.at < x.at && y.people.length === 0 && y.tableCup));
    const left = approach && since.filter(x => x.at < approach.at && x.people.length === 0 && x.tableCup).at(-1);
    if (!approach || !left || r.people.length !== 1 || !plain(sip.at)) return null;
    const base = { drinking_ms: sip.at, left_ms: left.at, before_ms: left.at, motion_ms: approach.at, identity: "same_person_and_cup" as const, alternatives: "none_visible" as const };
    if (r.sip) {
      this.departure = null;
      return { action: "return_and_drink", cup: r.sip.cup, ...base, pour_ms: null, motion: "person_approaches_and_reaches_for_cup" };
    }
    // 따름 끝: 따름 없는 사진이 두 장 이어진다(한 장 빠진 따름은 아직 따르는 중이다)
    const previous = history.at(-1);
    const poured = r.tableCup && !r.pour.size && previous && !previous.pour.size &&
      since.filter(x => x.at > approach.at && x.pour.has(x.tableCup ?? "")).at(-1);
    if (poured && r.tableCup) {
      this.departure = null;
      return { action: "return_and_pour", cup: r.tableCup, ...base, pour_ms: poured.at, motion: "person_returns_with_pouring_vessel" };
    }
    // 돌아와 듦: 같은 사람이 돌아와 식탁에 남은 컵을 든다
    const lifted = [...r.holder].find(([e, h]) => h === r.people[0] && r.cls(e) === "cup")?.[0];
    if (lifted) {
      this.departure = null;
      return { action: "return_and_hold", cup: lifted, ...base, pour_ms: null, motion: "person_approaches_and_reaches_for_cup" };
    }
    return null;
  }

  private observations(r: Read): SceneObservation["observations"] {
    const out: SceneObservation["observations"] = [];
    const add = (id: string, state: SceneState) => { if (!out.some(o => o.object_id === id && o.state === state)) out.push({ object_id: id, state }); };
    for (const person of r.people) {
      if (r.sitting.has(person)) {
        add(person, "sitting");
        const on = r.sitting.get(person);
        const where = on && (PLACES[on] as { person?: SceneState }).person;
        if (where) add(person, where);
      } else if ((r.unary.get(person) ?? []).includes("lying")) add(person, "lying");
      else if (r.standing.has(person) || r.walking.has(person)) add(person, "standing");
      if ([...r.holder.values()].includes(person)) add(person, "holding_object");
      // 꺼진 TV를 보는 것은 TV 보는 중이 아니다
      const tv = (r.looking.get(person) ?? []).some(e => r.cls(e) === "tv" && !(r.unary.get(e) ?? []).includes("screen_off"));
      const said = (r.unary.get(person) ?? []).find(x => Object.hasOwn(STATES, x) && STATES[x as keyof typeof STATES].facet === "activity") as SceneState | undefined;
      // 규칙이 정하는 하는 일(마시는 중, 켜진 TV를 봄)이 모델의 하는 일 낱말보다 앞선다(TV를 보며 가만히 앉은 사람을 쉬는 중이라고도 답한다)
      const activity = r.drinking.has(person) ? "drinking" : tv ? "watching_tv" : said ?? (r.walking.has(person) ? "walking" : null);
      if (activity) add(person, activity);
    }
    for (const [thing] of r.holder) if (r.cls(thing) !== "person") add(thing, "in_hand");
    for (const [thing, at] of r.rest) { const state = (PLACES[at] as PlaceEntry).state; if (state && r.cls(thing) !== "person") add(thing, state); }
    for (const [thing, states] of r.unary) for (const s of states) {
      if (r.cls(thing) === "person" || !Object.hasOwn(STATES, s)) continue;
      add(thing, s as SceneState);
      // The question allows contents only when the inside is actually visible.
      if (s === "empty" || s === "has_contents") add(thing, INSIDE_VISIBLE);
    }
    for (const [person, cup] of r.mouth) if (r.holder.get(cup) === person) add(cup, "drank");
    for (const x of r.relations) if (x.relation === "pouring_into") add(x.object, "poured");
    return out;
  }
}

/** World State 물건 목록: 감지와 이어진 VLM 물건 종류는 그 감지 상자, 감지에 없는 든 물건은 든 사람 상자(없으면 폰 아래쪽), 감지에 없고 놓인 물건은 사진 전체 상자다. */
function objectsOf(r: Read, p: GraphPhoto): SceneObject[] {
  const find = new Set<string>(VLM_FIND);
  const box = (b: readonly [number, number, number, number]) => ({ x: b[0] / p.width, y: b[1] / p.height, w: b[2] / p.width, h: b[3] / p.height });
  const entities = [...new Set(r.relations.flatMap(x => [x.subject, x.object]))];
  const out: SceneObject[] = [];
  for (const e of entities) {
    const cls = r.cls(e);
    if (!cls || !find.has(cls)) continue;
    const det = p.dets.find(d => d.id === e);
    if (det) { out.push({ id: "v_" + e, cls, box: box(det.box), det: e }); continue; }
    const by = r.holder.get(e);
    const hand = by ? p.dets.find(d => d.id === by) : undefined;
    // 감지에 없고 놓인 물건은 자리를 모른다: 사진 전체 상자(끝에 닿아 새 물건·자리를 만들지 않고 시야 안 같은 종류 하나에만 잇는다)
    out.push({ id: e, cls, box: hand ? box(hand.box) : by ? { x: 0.35, y: 0.55, w: 0.3, h: 0.45 } : { x: 0, y: 0, w: 1, h: 1 }, det: null });
  }
  return out;
}

/** 관계의 주어·대상을 종류 낱말로 바꾼 것(사진마다 바뀌는 감지 번호 없이 견준다). */
function named(r: Read): SceneRelation[] {
  const word = (e: string) => e === GRAPH_NONE.id ? e : r.cls(e) ?? e;
  const out: SceneRelation[] = [];
  for (const x of r.relations) {
    const y = { subject: word(x.subject), relation: x.relation, object: word(x.object), place: x.place };
    if (!out.some(o => o.subject === y.subject && o.relation === y.relation && o.object === y.object && o.place === y.place)) out.push(y);
  }
  return out;
}

/** Agent Trace 한 줄: 「주어 → 대상: 관계」(대상이 없으면 「주어: 사실」), 낱말장 한국어 이름(graphWord). */
export function relationText(x: SceneRelation): string {
  const rel = graphWord(x.relation);
  return x.object === GRAPH_NONE.id ? `${graphWord(x.subject)}: ${rel}` : `${graphWord(x.subject)} → ${graphWord(x.object)}: ${rel}`;
}
