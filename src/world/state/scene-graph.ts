// 읽기 층: VLM 장면 그래프(기획서 온톨로지: 관계 일곱·속성 셋)를 World State가 받는 사실(물건·상태·사람·household 신호)로 바꾼다.
// 사진 하나로 정하는 것(자리·자세·화면·내용물)과 최근 사진 흐름으로 정하는 것(마시는 중·떠남·같은 컵 다시 씀·싱크대에 넣음·리모컨 끔)이 있다.
// 답에 없는 것은 모름이다(아니다가 아님). 실시간 관찰과 녹화 재생이 같은 읽기 층을 쓴다(src/observe/pipeline.ts). 낱말은 src/world/vocab.ts에서만 나온다.
import type { HouseholdObservation, SceneGraph, SceneObject, SceneObservation, SceneRelation } from "../../contract/observe.js";
import type { CupMotionClaim } from "../../contract/pictured-cup.js";
import {
  ATTRIBUTE_VALUES, FOOD, FURNITURE, GRAPH_ACTOR, GRAPH_NONE, INSIDE_VISIBLE, STATES, VISION_FACT, VLM_FIND, graphClassOf, graphRelationWord, graphWord,
  type AttributeValue, type FurnitureEntry, type FurnitureKey, type RoomKey, type SCENE_STATES,
} from "../vocab.js";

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
/** 리모컨을 든 사진과 화면이 꺼진 사진 사이(ms): 사진 간격 약 2초의 이어진 두 장. */
const REMOTE_MS = 3500;

const attributeOf = (word: string) => (Object.hasOwn(ATTRIBUTE_VALUES, word) ? ATTRIBUTE_VALUES[word as AttributeValue].attribute : undefined);
const furniture = (k: FurnitureKey): FurnitureEntry => FURNITURE[k];
/** 입에 대면 먹는 중인 물건: 먹을 것과 그릇. */
const EATEN: readonly string[] = [...FOOD, "bowl"];

/** 한 사진의 관계를 사람·물건별 사실로 푼 것. */
interface Read {
  at: number;
  frameId: string;
  cls: (entity: string) => string | undefined;
  /** 보이는 사람(안 보임이라고만 답한 사람은 빼고). */
  people: string[];
  cups: string[];
  /** 물건 → 든 주체(사람·폰을 든 사람). */
  holder: Map<string, string>;
  /** 들지 않은 물건 → 그 위·안의 가구. */
  rest: Map<string, FurnitureKey>;
  /** 든 채 싱크대 안에 있는 물건(아직 넣는 중) → 든 주체. */
  lowering: Map<string, string>;
  /** 사람 → 앉은·누운·선 가구(가구 낱말이 아닌 대상이면 undefined). */
  sitting: Map<string, FurnitureKey | undefined>;
  lying: Map<string, FurnitureKey | undefined>;
  standing: Map<string, FurnitureKey | undefined>;
  /** 사람 → 입에 댄 물건. */
  mouth: Map<string, string>;
  /** 주어 → 방(장소 속성, 없으면 장소 칸). */
  room: Map<string, RoomKey>;
  /** 장소가 안 보임이라고 답한 사람·물건. */
  hidden: Set<string>;
  /** 주어 → 내용물·비전 상태 값. */
  attrs: Map<string, AttributeValue[]>;
  /** 이 사진 답에 나온 가구 낱말. */
  seen: Set<FurnitureKey>;
  relations: readonly SceneRelation[];
  /** 그 사진 감지 번호(종류별). */
  detsOf: (cls: string) => string[];
  /** 아래는 읽기 층이 정한 값. */
  drinking: Set<string>;
  eating: Set<string>;
  sip: { cup: string; by: string } | null;
  tableCup: string | null;
  carry: { cup: string; by: string } | null;
}

function parse(p: GraphPhoto): Read {
  const detClass = new Map(p.dets.map(d => [d.id, d.class]));
  const cls = (e: string) => graphClassOf(e, detClass);
  const furnitureOf = (e: string): FurnitureKey | undefined => { const c = cls(e); return c && Object.hasOwn(FURNITURE, c) ? (c as FurnitureKey) : undefined; };
  const rels = p.graph.relations;
  const holder = new Map<string, string>();
  for (const r of rels) if (r.relation === "holding") holder.set(r.object, r.subject);
  const rest = new Map<string, FurnitureKey>();
  const lowering = new Map<string, string>();
  for (const r of rels) {
    if (r.relation !== "placed_on" && r.relation !== "inside") continue;
    const at = furnitureOf(r.object);
    if (!at) continue;
    const by = holder.get(r.subject);
    // 컵 → 싱크대 안에 있다와 들고 있다가 함께 있으면 아직 넣는 중이다
    if (by) { if (at === "sink") lowering.set(r.subject, by); continue; }
    if (!rest.has(r.subject)) rest.set(r.subject, at);
  }
  const on = (rel: string) => new Map(rels.filter(r => r.relation === rel).map(r => [r.subject, furnitureOf(r.object)] as const));
  const room = new Map<string, RoomKey>();
  const hidden = new Set<string>();
  const attrs = new Map<string, AttributeValue[]>();
  for (const r of rels) {
    const attribute = attributeOf(r.relation);
    if (attribute === "place") {
      if (r.relation === "not_visible") hidden.add(r.subject);
      else room.set(r.subject, r.relation as RoomKey);
    } else if (attribute) attrs.set(r.subject, [...(attrs.get(r.subject) ?? []), r.relation as AttributeValue]);
    if (!attribute && r.place !== "unknown" && !room.has(r.subject)) room.set(r.subject, r.place as RoomKey);
  }
  const shown = rels.filter(r => r.relation !== "not_visible").flatMap(r => [r.subject, r.object]);
  const people = [...new Set(shown)].filter(e => cls(e) === "person" && !hidden.has(e));
  const cups = [...new Set(shown)].filter(e => cls(e) === "cup");
  const seen = new Set(rels.flatMap(r => [r.subject, r.object]).map(furnitureOf).filter((k): k is FurnitureKey => !!k));
  return {
    at: p.at, frameId: p.frameId, cls, detsOf: c => p.dets.filter(d => d.class === c).map(d => d.id), people, cups, holder, rest, lowering,
    sitting: on("sitting_on"), lying: on("lying_on"), standing: on("standing_at"),
    mouth: new Map(rels.filter(r => r.relation === "mouth_on").map(r => [r.subject, r.object] as const)),
    room, hidden, attrs, seen, relations: rels,
    drinking: new Set(), eating: new Set(), sip: null, tableCup: null, carry: null,
  };
}

const dining = (k: FurnitureKey | undefined) => !!k && "dining" in furniture(k);
/** 식탁에 놓인 컵이 하나뿐이면 그 컵. */
const tableCupOf = (r: Read) => {
  const cups = [...r.rest].filter(([e, at]) => r.cls(e) === "cup" && dining(at)).map(([e]) => e);
  return cups.length === 1 ? cups[0]! : null;
};
/** 식탁 곁: 식탁에 서 있다, 또는 의자·식탁에 앉아 있다. */
const atTable = (r: Read, person: string) => {
  const sat = r.sitting.get(person), stood = r.standing.get(person);
  return dining(stood) || stood === "chair" || dining(sat) || sat === "chair";
};
const tableSeen = (r: Read) => [...r.seen].some(dining);
const holdsCup = (r: Read, person: string) => [...r.holder].some(([e, h]) => h === person && r.cls(e) === "cup");
const vision = (r: Read, e: string) => (r.attrs.get(e) ?? []).filter(v => attributeOf(v) === "vision");

export class SceneGraphReader {
  private reads: Read[] = [];
  /** 지금 이어지는 떠남(식탁에 컵을 두고 간 때와 그 전 마신 사진). 다시 씀 주장을 내면 끝난다. */
  private departure: { at: number; sip: Read } | null = null;

  /** from: 마시는 중 근거로 셀 가장 이른 촬영 시각(지금 사람 등장 또는 안 보임이 시작된 때, World State 사람 since_ms). 그 앞 사진은 다른 등장이다. */
  read(photo: GraphPhoto, from = Number.NEGATIVE_INFINITY): SceneObservation {
    const r = parse(photo);
    while (this.reads.length && r.at - this.reads[0]!.at > HISTORY_MS) this.reads.shift();
    const before = this.reads.filter(x => x.at < r.at);
    const previous = before.at(-1) ?? null;
    // 마시기 시작: 최근 사진(지금 포함 DRINK_PHOTOS장) 안에 사람 → 의자 앉아 있다와 사람 → 컵 입에 대고 있다가 있다. 한 사람만 보이는 사진들은 같은 사람이다
    const recent = [...before.slice(-(DRINK_PHOTOS - 1)), r];
    const solo = recent.every(x => x.people.length <= 1);
    const same = (x: Read, person: string) => x.at < from ? [] : solo ? x.people : x.people.filter(p => p === person);
    for (const person of r.people) {
      const sat = recent.some(x => same(x, person).some(p => x.sitting.get(p) === "chair"));
      const sipped = recent.some(x => same(x, person).some(p => { const cup = x.mouth.get(p); return !!cup && x.cls(cup) === "cup"; }));
      if (sat && sipped) r.drinking.add(person);
      // 먹는 중도 같은 원리다: 의자에 앉아 있다 + 음식·그릇을 입에 대고 있다
      const ate = recent.some(x => same(x, person).some(p => { const food = x.mouth.get(p); return !!food && EATEN.includes(x.cls(food) ?? ""); }));
      if (sat && ate && !r.drinking.has(person)) r.eating.add(person);
    }
    // 마신 컵은 컵 종류만: 입에 댄 것이 컵이 아니면(병) 컵 마심이 아니다
    const drinker = r.people.find(p => r.drinking.has(p));
    const mouthed = drinker ? r.mouth.get(drinker) : undefined;
    const held = drinker ? [...r.holder].find(([e, h]) => h === drinker && r.cls(e) === "cup")?.[0] : undefined;
    r.sip = !drinker ? null : mouthed ? (r.cls(mouthed) === "cup" ? { cup: mouthed, by: drinker } : null) : held ? { cup: held, by: drinker } : null;
    r.tableCup = tableCupOf(r);
    r.carry = this.carryOf(r);
    const household = this.household(r, previous, photo.memory === true);
    // 싱크대에 놓은 컵을 이 사진이 다른 이름으로 적었으면(실제 03 48.5초 「그릇」) 놓은 컵을 이 사진의 싱크대 안 물건으로 낸다.
    // World는 놓음을 같은 사진의 그 컵 자리 사실로만 받는다. 앞 사진의 감지 번호는 이 사진에서 다른 물건일 수 있어 VLM 이름(종류_번호)만.
    const put = household.cup_handling;
    if (put?.action === "place_in_sink" && r.cls(put.cup) === "cup" && !r.cups.includes(put.cup)) { r.rest.set(put.cup, "sink"); r.cups.push(put.cup); }
    this.reads = [...before, r, ...this.reads.filter(x => x.at > r.at)];
    return { observations: this.observations(r), objects: objectsOf(r, photo), household, relations: named(r) };
  }

  /** 들고 감: 폰을 든 사람이 든 컵, 또는 식탁 곁이 아닌 곳에 서서(앉거나 눕지 않음) 입에 대지 않고 든 컵. 어디 서 있는지 답이 없으면 아니다. */
  private carryOf(r: Read): { cup: string; by: string } | null {
    for (const [cup, by] of r.holder) {
      if (r.cls(cup) !== "cup" || r.drinking.has(by) || r.mouth.get(by) === cup) continue;
      if (by === GRAPH_ACTOR.id || (r.cls(by) === "person" && r.standing.has(by) && !r.sitting.has(by) && !r.lying.has(by) && !atTable(r, by))) return { cup, by };
    }
    return null;
  }

  private household(r: Read, previous: Read | null, memory: boolean): HouseholdObservation {
    const tvs = (x: Read) => [...new Set(x.relations.flatMap(y => [y.subject, y.object]))].filter(e => x.cls(e) === "tv");
    const onTv = (x: Read) => tvs(x).some(tv => vision(x, tv).includes("turned_on"));
    const tvKnown = tvs(r).some(tv => vision(r, tv).some(v => v !== "vision_unknown"));
    const seated = (x: Read, p: string) => { const k = x.sitting.get(p); return !!k && "seat" in furniture(k); };
    // TV 보는 중: 시청 자리(소파)에 앉아 있고 같은 사진의 TV가 켜짐. TV 비전 상태를 모르면 모름이다
    const people = r.people.map(p => ({
      id: r.cls(p) === "person" && !/_\d+$/.test(p) ? p : null,
      attention: !tvKnown ? "unknown" as const : seated(r, p) && onTv(r) ? "toward_tv" as const : "elsewhere" as const,
    }));
    // 시청 자리가 보이는가: 답에 소파가 나오면 보임(clear), 없으면 모름. 비었는지는 목표 쪽이 보이는 사람 수와 함께 본다(src/goal/triggers.ts)
    const seatWords = (Object.keys(FURNITURE) as FurnitureKey[]).filter(k => "seat" in furniture(k));
    const seats = seatWords.some(k => r.seen.has(k)) ? "clear" as const : "unknown" as const;
    // 식탁 위 먹을 것은 보일 때만 있음이다. 없다는 답은 없다(모름)
    const dining_food = [...r.rest].some(([e, at]) => (FOOD as readonly string[]).includes(r.cls(e) ?? "") && dining(at)) ? "yes" as const : "unknown" as const;
    // 컵 없는 식탁 곁에 선 사람(식탁이 답에 나옴, 손은 빔)
    const arrival = r.people.length === 1 && tableSeen(r) && !r.tableCup && ![...r.holder.values()].includes(r.people[0]!) &&
      atTable(r, r.people[0]!) ? r.people[0]! : null;
    // 사용자가 TV를 끔: 지금 TV 하나가 꺼짐이고, 이 사진이나 REMOTE_MS 안 앞 사진에서 한 사람이 리모컨을 들고 있었으며, 그 안의 앞 사진에 TV가 켜짐이었다
    const near = this.reads.filter(x => x.at < r.at && r.at - x.at <= REMOTE_MS);
    const remoteHeld = (x: Read) => x.people.length === 1 && [...x.holder].some(([e, h]) => h === x.people[0] && x.cls(e) === "remote");
    const lit = (x: Read) => tvs(x).length === 1 && vision(x, tvs(x)[0]!).includes("turned_on");
    const off = r.people.length === 1 && tvs(r).length === 1 && vision(r, tvs(r)[0]!).includes("turned_off");
    const remote = off && (remoteHeld(r) || near.some(remoteHeld)) && near.some(lit) ? tvs(r)[0]! : null;
    return {
      people, seats, dining_food, remote_off_tv: remote,
      cup_drinking: r.sip, cup_on_dining_table: r.tableCup,
      cup_handling: this.handling(r, previous),
      cup_free_table_arrival: arrival, cup_missing_on_return: memory ? arrival : null,
      cup_pouring: null,
      cup_motion: this.motion(r),
      held_cup_over_basin: this.basin(r),
    };
  }

  /** 들고 감, 또는 앞 사진에서 싱크대에 넣던 컵을 이 사진에서 놓음(들고 있다가 없어짐). */
  private handling(r: Read, previous: Read | null): HouseholdObservation["cup_handling"] {
    const inSink = [...r.rest].filter(([e, at]) => r.cls(e) === "cup" && at === "sink").map(([e]) => e);
    const by = (actor: string) => actor === GRAPH_ACTOR.id || r.people.includes(actor) ? actor : "previous_carrier";
    const lowered = previous && [...previous.lowering].find(([cup]) => previous.cls(cup) === "cup");
    if (lowered && ![...r.holder.values()].includes(lowered[1]))
      return { cup: inSink.length === 1 ? inSink[0]! : lowered[0], by: by(lowered[1]), action: "place_in_sink" };
    // 싱크대에 서서 컵을 들던 사람이 이 사진에서 손을 비웠고 컵 하나가 싱크대 안에 있다
    const carrier = previous && [...previous.holder].find(([cup, h]) => previous.cls(cup) === "cup" && previous.standing.get(h) === "sink")?.[1];
    if (carrier && inSink.length === 1 && ![...r.holder.values()].includes(carrier)) return { cup: inSink[0]!, by: by(carrier), action: "place_in_sink" };
    return r.carry ? { ...r.carry, action: "carry" } : null;
  }

  /** 싱크대 쥠: 폰을 든 사람이 든 컵이 싱크대 안에 있고(넣는 중), 그 전 사진에서 컵을 들고 왔다. */
  private basin(r: Read): HouseholdObservation["held_cup_over_basin"] {
    const entry = [...r.lowering].find(([cup, by]) => r.cls(cup) === "cup" && by === GRAPH_ACTOR.id);
    const sinks = r.detsOf("sink");
    if (!entry || sinks.length !== 1) return null;
    const carried = this.reads.filter(x => x.at < r.at && x.carry?.by === GRAPH_ACTOR.id).at(-1);
    if (!carried) return null;
    const grip: NonNullable<HouseholdObservation["held_cup_over_basin"]> = { cup: entry[0], sink: sinks[0]!, carry_ms: carried.at,
      identity: "same_camera_holder_and_cup", contact: "gripped_at_open_kitchen_basin_rim" };
    return grip;
  }

  /** 떠남·같은 컵 다시 씀 주장(사진 시각은 이 읽기 층이 본 사진들). */
  private motion(r: Read): CupMotionClaim | null {
    const history = this.reads.filter(x => x.at < r.at);
    // 떠남이 끝남: 5분이 지남, 컵을 들고 감, 컵이 싱크대에 감, 사람 없는 식탁에 컵이 없음
    if (this.departure && (r.at - this.departure.at > HISTORY_MS || !!r.carry || r.lowering.size > 0 ||
        [...r.rest].some(([e, at]) => r.cls(e) === "cup" && at === "sink") || (r.people.length === 0 && tableSeen(r) && !r.tableCup))) this.departure = null;
    // 마신 뒤 사진마다 사람 하나 이하이고, 손 밖의 컵은 식탁에 남은 그 컵 하나뿐이다. 손에 든 다른 컵은 주장이 가리키는 사진(마심·곁에 둠·다가옴·지금)에서만 막는다
    // (08 e105: 돌아오는 사람 손의 리모컨을 상자 없는 컵으로 한 장 답했고, 떠난 컵은 식탁에 그대로였다)
    const plain = (from: number) => [...history.filter(x => x.at >= from), r].every(x => x.people.length <= 1 &&
      (x.cups.length <= 1 || (!!x.tableCup && x.cups.every(c => c === x.tableCup || x.holder.has(c)))));
    const one = (x: Read) => x.cups.length <= 1;
    if (!this.departure) {
      const sip = history.filter(x => x.sip).at(-1);
      if (!sip || !r.tableCup || !this.gone(r, sip)) return null;
      // 마신 뒤 컵을 식탁에 두고 혼자 있는 사진 둘: 곁에 둠(before)과 떠나기 전 마지막 모습(motion)
      const after = history.filter(x => x.at > sip.at && x.tableCup && x.people.length === 1 && !x.sip && !holdsCup(x, x.people[0]!));
      const moving = after.at(-1);
      const beside = moving && after.filter(x => x.at < moving.at).at(-1);
      if (!moving || !beside || !plain(sip.at) || ![sip, beside, moving, r].every(one)) return null;
      this.departure = { at: r.at, sip };
      return { action: "leave", cup: r.tableCup, drinking_ms: sip.at, left_ms: null, before_ms: beside.at, motion_ms: moving.at, pour_ms: null,
        identity: "same_person_and_cup", alternatives: "none_visible", motion: "person_moves_away_without_cup" };
    }
    const { sip } = this.departure;
    const since = history.filter(x => x.at >= this.departure!.at);
    const approach = since.find(x => one(x) && x.people.length === 1 && atTable(x, x.people[0]!) && since.some(y => y.at < x.at && y.people.length === 0 && y.tableCup));
    const left = approach && since.filter(x => x.at < approach.at && x.people.length === 0 && x.tableCup).at(-1);
    if (!approach || !left || r.people.length !== 1 || !plain(sip.at) || ![sip, left, r].every(one)) return null;
    const base = { drinking_ms: sip.at, left_ms: left.at, before_ms: left.at, motion_ms: approach.at, pour_ms: null,
      identity: "same_person_and_cup" as const, alternatives: "none_visible" as const, motion: "person_approaches_and_reaches_for_cup" as const };
    if (r.sip) { this.departure = null; return { action: "return_and_drink", cup: r.sip.cup, ...base }; }
    // 같은 사람이 돌아와 식탁에 남은 컵을 들고 있다
    const lifted = [...r.holder].find(([e, h]) => h === r.people[0] && r.cls(e) === "cup")?.[0];
    if (lifted) { this.departure = null; return { action: "return_and_hold", cup: lifted, ...base }; }
    return null;
  }

  /** 마신 사람이 사라짐: 보이는 사람이 없거나(안 보임), 하나뿐인 사람이 앉았던 방과 다른 방에 있다. */
  private gone(r: Read, sip: Read): boolean {
    if (r.people.length === 0) return true;
    // 식탁 곁(의자에 앉음·식탁이나 의자에 섬)이면 아직 그 자리다(PPT #16 떠남 = 사람 → 의자 관계가 사라짐). VLM이 같은 자리의 방 이름을 다르게 답해도 그렇다
    if (r.people.length === 1 && atTable(r, r.people[0]!)) return false;
    const sat = sip.room.get(sip.sip!.by), now = r.room.get(r.people[0]!);
    return r.people.length === 1 && !!sat && !!now && sat !== "unknown" && now !== "unknown" && now !== sat;
  }

  private observations(r: Read): SceneObservation["observations"] {
    const out: SceneObservation["observations"] = [];
    const add = (id: string, state: SceneState) => { if (!out.some(o => o.object_id === id && o.state === state)) out.push({ object_id: id, state }); };
    const tvOn = [...new Set(r.relations.flatMap(y => [y.subject, y.object]))].some(e => r.cls(e) === "tv" && vision(r, e).includes("turned_on"));
    for (const person of r.people) {
      const where = (k: FurnitureKey | undefined) => (k ? (furniture(k).person as SceneState | undefined) : undefined);
      // 자세 관계 사실(판단 글 관계 줄 {person}{sitting_on}{chair}): 가구 낱말은 그 가구의 물건 자리 사실의 가구 부분이다(couch → on_sofa → sofa)
      const posture = (rel: "sitting_on" | "lying_on" | "standing_at", k: FurnitureKey | undefined) => {
        const v = k && `${rel}.${furniture(k).state.replace(/^(on|in)_/, "")}`;
        if (v && Object.hasOwn(STATES, v)) add(person, v as SceneState);
      };
      if (r.sitting.has(person)) { add(person, "sitting"); const w = where(r.sitting.get(person)); if (w) add(person, w); posture("sitting_on", r.sitting.get(person)); }
      else if (r.lying.has(person)) { add(person, "lying"); const w = where(r.lying.get(person)); if (w) add(person, w); posture("lying_on", r.lying.get(person)); }
      else if (r.standing.has(person)) { add(person, "standing"); posture("standing_at", r.standing.get(person)); }
      if ([...r.holder.values()].includes(person)) add(person, "holding_object");
      const sofa = r.sitting.get(person);
      // 하는 일은 관계에서 정한다: 의자에 앉아 컵을 입에 댐 → 마시는 중, 음식·그릇을 입에 댐 → 먹는 중, 소파에 앉아 있고 TV가 켜짐 → TV 보는 중
      if (r.drinking.has(person)) add(person, "drinking");
      else if (r.eating.has(person)) add(person, "eating");
      else if (sofa && "seat" in furniture(sofa) && tvOn) add(person, "watching_tv");
    }
    // 장소가 안 보임이라고 답한 사람·물건은 이 사진에서 보이지 않는다(그 물건을 이 사진으로 만들거나 자리를 정하지 않는다)
    for (const thing of r.hidden) add(thing, "not_visible");
    for (const [thing] of r.holder) if (r.cls(thing) !== "person") add(thing, "in_hand");
    for (const [thing, at] of r.rest) if (r.cls(thing) !== "person") add(thing, furniture(at).state);
    for (const [thing, values] of r.attrs) for (const v of values) {
      if (attributeOf(v) === "contents") {
        add(thing, v as SceneState);
        // 내용물은 안이 실제로 보일 때만 비어 있음·있음이다
        if (v === "empty" || v === "has_contents") add(thing, INSIDE_VISIBLE);
      } else if (v === "turned_on" || v === "turned_off") {
        const kind = r.cls(thing) === "tv" ? "tv" : r.cls(thing) === "sink" ? "sink" : "other";
        add(thing, VISION_FACT[kind][v] as SceneState);
      }
    }
    // 입에 댄 물건: 사람 → 물건 관계 사실(판단 글 {person}{mouth_on}{cup_2})과 그 그릇의 마심 순간 값
    for (const [, cup] of r.mouth) { add(cup, "mouth_on"); add(cup, "drank"); }
    return out;
  }
}

/** World State 물건 목록: 감지와 이어진 VLM 물건 종류는 그 감지 상자, 감지에 없는 든 물건은 든 사람 상자(없으면 폰 아래쪽), 감지에 없고 놓인 물건은 사진 전체 상자다. */
function objectsOf(r: Read, p: GraphPhoto): SceneObject[] {
  const find = new Set<string>(VLM_FIND);
  const box = (b: readonly [number, number, number, number]) => ({ x: b[0] / p.width, y: b[1] / p.height, w: b[2] / p.width, h: b[3] / p.height });
  const entities = [...new Set([...r.relations.flatMap(x => [x.subject, x.object]), ...r.rest.keys()])];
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

/** Agent Trace 한 줄(기획서 낱말): 관계는 「주어 → 대상: 관계」, 속성은 「주어 속성: 값」. */
export function relationText(x: SceneRelation): string {
  return attributeOf(x.relation) ? `${graphWord(x.subject)} ${graphRelationWord(x.relation)}`
    : `${graphWord(x.subject)} → ${graphWord(x.object)}: ${graphWord(x.relation)}`;
}
