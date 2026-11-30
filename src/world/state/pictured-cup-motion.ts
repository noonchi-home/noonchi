import type { CupMotionClaim, PicturedCupEvent } from "../../contract/pictured-cup.js";

export interface PicturedCupFrame {
  stream: string;
  at: number;
  people: number;
  cups: number;
  singleCup: string | null;
  drinking: string | null;
  /** Receiving cup linked to a directly visible liquid stream in this original image. */
  pourInto?: string | null;
  supported: { cup: string; table: string; picturedSince?: number } | null;
}

/** Joins a model's cited movement to positive, independently tracked originals. */
export class PicturedCupMotion {
  private stream: string | null = null;
  private latest = -Infinity;
  private readonly photos = new Map<number, PicturedCupFrame>();
  private left: PicturedCupEvent | null = null;

  observe(photo: PicturedCupFrame, claim: CupMotionClaim | null): PicturedCupEvent | null {
    if (photo.stream !== this.stream) {
      this.stream = photo.stream;
      this.photos.clear();
      this.left = null;
      this.latest = -Infinity;
    }
    if (photo.at <= this.latest) return null;
    this.latest = photo.at;
    this.photos.set(photo.at, photo);
    for (const at of this.photos.keys()) {
      if (photo.at - at <= 300_000) break;
      this.photos.delete(at);
    }
    if(this.left && (!this.photos.has(this.left.drinking_ms) || (photo.drinking && photo.drinking !== this.left.cup))) this.left = null;
    if (!claim || claim.identity !== "same_person_and_cup" || claim.alternatives !== "none_visible") return null;
    const {cup} = claim;
    const sip = this.photos.get(claim.drinking_ms), before = this.photos.get(claim.before_ms), moving = this.photos.get(claim.motion_ms);
    if (!sip || !before || !moving || !(sip.at < before.at && before.at < moving.at && moving.at < photo.at)) return null;
    if (sip.people !== 1 || sip.drinking !== cup || sip.cups !== 1 || moving.people !== 1 || moving.cups !== 1 || moving.singleCup!==cup ||
      photo.cups !== 1) return null;
    for (const sample of this.photos.values()) {
      if (sample.at >= sip.at && (sample.people > 1 || sample.cups > 1 || (sample.singleCup && sample.singleCup!==cup))) return null;
    }
    // A later confirmation covers only the uninterrupted original images that explicitly showed this same cup on this table.
    const corroborated = claim.action === "leave" && before.cups === 1 && before.singleCup === cup &&
      moving.supported?.picturedSince !== undefined && moving.supported.picturedSince <= before.at &&
      photo.supported?.picturedSince === moving.supported.picturedSince;
    const support = before.supported ?? (corroborated ? moving.supported : null);
    if (support?.cup !== cup) return null;
    const table = support.table;
    if (claim.action === "leave") {
      if (this.left || claim.left_ms !== null || claim.motion !== "person_moves_away_without_cup" || before.people !== 1 ||
        photo.supported?.cup !== cup || photo.supported.table !== table) return null;
      this.left = {action:"cup_left", cup, at:photo.at, drinking_ms:sip.at, left_ms:null, table};
      return this.left;
    }
    const left = this.left;
    if (!left || left.cup !== cup || left.table !== table || left.drinking_ms !== sip.at || claim.left_ms !== left.at ||
      before.at < left.at || photo.people !== 1) return null;
    if (claim.action==="return_and_pour") {
      const stream=claim.pour_ms==null ? null : this.photos.get(claim.pour_ms);
      if (!stream || stream.at <= moving.at || stream.at >= photo.at || stream.people!==1 || stream.cups!==1 || stream.pourInto!==cup ||
        claim.motion!=="person_returns_with_pouring_vessel" || photo.supported?.cup!==cup || photo.supported.table!==table || photo.pourInto) return null;
    } else if(claim.motion!=="person_approaches_and_reaches_for_cup" || photo.drinking!==cup || claim.pour_ms!=null) return null;
    this.left = null;
    return {action:"cup_reused", cup, at:photo.at, drinking_ms:sip.at, left_ms:left.at, table};
  }
}
