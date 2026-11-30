// 컵 사건 기록(시나리오 1 학습): 식탁 구역에서 마시던 한 사람이 컵을 식탁에 두거나 든 채 떠나면 cup_left, 그 뒤 300초 안의 첫 결과 하나.
// 모델을 부르지 않는다. 한 사람 · 한 컵일 때만 낸다(맥주 관측 src/goal/beer.ts와 같은 꼴).
// 떠남은 미리 세운 목표(src/goal/watch.ts watchMeal)와 같은 기준이다: 안 보임, 구역 밖(outsideZones), 식탁 구역이 아닌 구역.
// 구역을 모르는(zone null, outsideZones 없음) 보이는 사진은 떠남도 돌아옴도 아니라 아무것도 바꾸지 않는다.
import { followedId } from "../act/tasks.js";
import type { CupEvent } from "../contract/cup.js";
import type { WorldObject, WorldView } from "../contract/world.js";
import type { MealEvidence } from "./triggers.js";

export const CUP_WINDOW_MS = 300_000;
/** 떠남이 이만큼 이어지거나 다른 집 사진 두 장에서 보이면 cup_left: 사진 하나의 구역 흔들림으로 내지 않는다. */
export const CUP_LEAVE_MS = 1000;
const FRESH_MS = 10_000;
const USE = new Set(["drinking", "eating"]);
const confirmed = (o: WorldObject, place: string) => o.facts.place?.certainty === "confirmed" && o.facts.place.value === place;

interface Use { cup: string; surface: string; zone: string | null }
interface Open extends Use { at: number; returnedAt: number | null; assisted: boolean; cleared: boolean }

export class CupObservation {
  private using: Use | null = null;
  private leaving: { since: number; photo: number | null } | null = null;
  private open: Open | null = null;
  private sourceStart = -Infinity;
  private lastPicturedAt = -Infinity;
  constructor(private readonly home: string, private readonly publish: (e: CupEvent) => void) {}

  reset(at: number): void {
    this.using = null;
    this.leaving = null;
    this.open = null;
    this.sourceStart = at;
    this.lastPicturedAt = -Infinity;
  }

  observe(world: WorldView, meal: MealEvidence | null | undefined, assisting: boolean, now: number): void {
    if (!meal) return;
    const p = world.person;
    const open = this.open;
    if (open) open.assisted ||= assisting;
    // 사람이 둘이면 버린다. 도움 계획이 돈 사건은 시연자 손이 보여도 남긴다(World State 실행 중 규칙과 같다)
    if (p.count > 1 || (meal.count ?? 0) > 1) {
      this.using = null;
      this.leaving = null;
      if (!open?.assisted) { this.open = null; return; }
    }
    const atTable = p.visible && p.count === 1 && meal.zone !== null && meal.dining.includes(meal.zone);
    const left = !p.visible || !!meal.outsideZones || (meal.zone !== null && !meal.dining.includes(meal.zone));
    const act = p.facts.activity;
    const drinking = atTable && act?.certainty === "confirmed" && USE.has(act.value) && act.at_ms >= this.sourceStart && now - act.at_ms <= FRESH_MS;
    const cups = world.objects.filter((o) => o.cls === "cup" && o.status === "present" && o.last_seen_ms >= this.sourceStart);
    const inHand = (o: WorldObject) => confirmed(o, "in_hand") || p.holding.includes(o.id);
    const onTable = (o: WorldObject) => !!o.surface && meal.surfaces.includes(o.surface) && confirmed(o, "on_table");
    const tableCups = cups.filter((o) => onTable(o) || inHand(o));
    const send = (kind: "cup_left" | "reused" | "missed" | "stayed", o: Open, atMs = now) =>
      this.publish({ home: this.home, cup: o.cup, surface: o.surface, atMs, originId: `${kind}:${o.cup}:${atMs}`, kind });
    const pictured=world.household_photo?.image_cup_motion;
    if (pictured && pictured.at===world.household_photo?.at_ms && pictured.at>this.lastPicturedAt &&
        pictured.drinking_ms>=this.sourceStart && now>=pictured.at && now-pictured.at<=FRESH_MS && meal.surfaces.includes(pictured.table)) {
      this.lastPicturedAt=pictured.at;
      const target=cups.find(o=>o.id===pictured.cup && o.last_seen_ms===pictured.at);
      if (pictured.action==="cup_left" && !open && target && onTable(target) && !inHand(target) && target.surface===pictured.table) {
        const next:Open={cup:target.id,surface:pictured.table,zone:meal.zone,at:pictured.at,returnedAt:null,assisted:assisting,cleared:false};
        this.open=next;
        this.using=this.leaving=null;
        send("cup_left",next,pictured.at);
        return;
      }
      if (pictured.action==="cup_reused" && open && !open.cleared && pictured.left_ms===open.at && now-open.at<=CUP_WINDOW_MS &&
          target && target.id===followedId(world,open.cup) && pictured.table===open.surface) {
        send("reused",open,pictured.at);
        this.open=null;
        return;
      }
    }
    if (open) {
      const id = followedId(world, open.cup);
      if (now - open.at > CUP_WINDOW_MS) {
        // 창 끝 시각으로 낸다: 창이 지난 뒤 첫 사진 시각이면 밤 셈(떠난 초 + 300까지)에 들기도 빠지기도 한다
        if (!open.cleared && cups.some((o) => o.id === id && onTable(o))) send("stayed", open, open.at + CUP_WINDOW_MS);
        this.open = null;
      } else if (open.cleared) {
        if (atTable) { send("missed", open); this.open = null; }
        return;
      } else {
        const target = cups.find(o => o.id === id);
        const place = target?.facts.place;
        if (place?.value === "in_sink" && place.certainty === "confirmed" && place.at_ms > open.at) {
          const by = open.assisted ? "assistance" : "resident";
          this.publish({ home: this.home, cup: open.cup, surface: open.surface, atMs: place.at_ms, originId: `put_away:${open.cup}:${place.at_ms}`, kind: "put_away", by });
          if (open.assisted) open.cleared = true; else this.open = null;
          return;
        }
        if (!atTable || p.last_seen_ms === null || p.last_seen_ms <= open.at) {
          open.returnedAt = null;
          return;
        }
        open.returnedAt ??= p.last_seen_ms;
        if (!target) return;
        const originalTable = onTable(target) && target.surface === open.surface;
        if (!originalTable && !(inHand(target) && meal.zone === open.zone)) return;
        const use = target.last_use;
        const vesselUsed = use && use.from_ms >= open.returnedAt && use.at_ms <= now && now - use.at_ms <= FRESH_MS;
        const residentDrank = drinking && act.value === "drinking" && act.at_ms >= open.returnedAt && tableCups.length === 1;
        const reuseAt = vesselUsed ? use.at_ms : residentDrank ? act.at_ms : null;
        if (reuseAt !== null) { send("reused", open, reuseAt); this.open = null; }
        return;
      }
    }
    if (atTable) this.leaving = null;
    if (drinking && tableCups.length === 1) {
      const c = tableCups[0]!;
      this.using = { cup: c.id, surface: c.surface ?? meal.surfaces[0]!, zone: meal.zone! };
      return;
    }
    const u = this.using;
    if (!u || !left) return;
    const id = followedId(world, u.cup);
    const cup = tableCups.find(o => o.id === id);
    if (!cup) return;
    const photo = world.household_photo?.at_ms ?? null;
    const l = this.leaving ??= { since: now, photo };
    if (now - l.since < CUP_LEAVE_MS && (photo === null || l.photo === null || photo === l.photo)) return;
    const next: Open = { ...u, at: l.since, returnedAt: null, assisted: assisting, cleared: false };
    this.open = next;
    this.using = null;
    this.leaving = null;
    send("cup_left", next, next.at);
  }
}
