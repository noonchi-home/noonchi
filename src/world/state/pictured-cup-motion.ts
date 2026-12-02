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
  /** The cup the one visible person holds in this original image. */
  held?: string | null;
  /** The one tracked cup outside a hand when this image shows more cups, all others in a hand. */
  unheld?: string | null;
  /** picturedSince: position-less cup, first of the continuous original images on this table. placedSince: measured cup, when its confirmed table place began. */
  supported: { cup: string; table: string; picturedSince?: number; placedSince?: number } | null;
}

/** Joins a model's cited movement to positive, independently tracked originals. */
export class PicturedCupMotion {
  private stream: string | null = null;
  private latest = -Infinity;
  private readonly photos = new Map<number, PicturedCupFrame>();
  private left: PicturedCupEvent | null = null;
  /** Photo times whose answers confirmed the current departure (the first one and later repeats). */
  private departures = new Set<number>();

  observe(photo: PicturedCupFrame, claim: CupMotionClaim | null): PicturedCupEvent | null {
    if (photo.stream !== this.stream) {
      this.stream = photo.stream;
      this.photos.clear();
      this.left = null;
      this.departures.clear();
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
    if (sip.people !== 1 || sip.drinking !== cup || sip.cups !== 1 || before.cups !== 1 || moving.people !== 1 || moving.cups !== 1 || moving.singleCup!==cup ||
      photo.cups !== 1) return null;
    // Every photo since the sip: one person at most, and no cup but this one outside a hand. A held extra cup is refused only in the photos the claim cites
    // (08 e105: a returning resident's remote answered as a held cup while the left cup stayed on the table).
    for (const sample of this.photos.values()) {
      if (sample.at >= sip.at && (sample.people > 1 || (sample.cups > 1 ? sample.unheld !== cup : !!sample.singleCup && sample.singleCup!==cup))) return null;
    }
    // A later answer confirming the established departure of this cup and sip: the cup is on that table now; a return may cite this photo.
    if (claim.action === "leave" && this.left) {
      if (claim.left_ms === null && claim.motion === "person_moves_away_without_cup" && this.left.cup === cup && this.left.drinking_ms === sip.at &&
          photo.supported?.cup === cup && photo.supported.table === this.left.table) this.departures.add(photo.at);
      return null;
    }
    // A later confirmation covers only the uninterrupted original images that explicitly showed this same cup on this table.
    const corroborated = claim.action === "leave" && before.cups === 1 && before.singleCup === cup &&
      // The current photo's uninterrupted table observation began at or before the before photo, so it covers the moving photo too.
      ((photo.supported?.picturedSince ?? photo.supported?.placedSince) ?? Infinity) <= before.at &&
      (!moving.supported || (moving.supported.table === photo.supported?.table &&
        [moving.supported.picturedSince ?? moving.supported.placedSince].every(since => since === undefined || since === (photo.supported?.picturedSince ?? photo.supported?.placedSince))));
    const support = before.supported ?? (corroborated ? photo.supported : null);
    if (support?.cup !== cup) return null;
    const table = support.table;
    if (claim.action === "leave") {
      if (claim.left_ms !== null || claim.motion !== "person_moves_away_without_cup" || before.people !== 1 ||
        photo.supported?.cup !== cup || photo.supported.table !== table) return null;
      this.left = {action:"cup_left", cup, at:photo.at, drinking_ms:sip.at, left_ms:null, table};
      this.departures = new Set([photo.at]);
      return this.left;
    }
    const left = this.left;
    // left_ms names the departure or a later photo of the same cup left alone on that table (the scene prompt's meaning).
    const cited = claim.left_ms === null ? undefined : this.photos.get(claim.left_ms);
    const departed = claim.left_ms !== null && (this.departures.has(claim.left_ms) || (!!left && !!cited && cited.at >= left.at &&
      cited.people === 0 && cited.cups === 1 && cited.supported?.cup === cup && cited.supported.table === left.table));
    if (!left || left.cup !== cup || left.table !== table || left.drinking_ms !== sip.at || !departed ||
      before.at < left.at || photo.people !== 1) return null;
    if (claim.action==="return_and_pour") {
      const stream=claim.pour_ms==null ? null : this.photos.get(claim.pour_ms);
      if (!stream || stream.at <= moving.at || stream.at >= photo.at || stream.people!==1 || stream.cups!==1 || stream.pourInto!==cup ||
        claim.motion!=="person_returns_with_pouring_vessel" || photo.supported?.cup!==cup || photo.supported.table!==table || photo.pourInto) return null;
    } else if(claim.motion!=="person_approaches_and_reaches_for_cup" || claim.pour_ms!=null ||
      (claim.action==="return_and_hold" ? photo.held!==cup : photo.drinking!==cup)) return null;
    this.left = null;
    return {action:"cup_reused", cup, at:photo.at, drinking_ms:sip.at, left_ms:left.at, table};
  }
}
