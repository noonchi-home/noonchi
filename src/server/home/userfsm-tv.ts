import type { PowerStamp } from "../../contract/devices.js";
import type { Body } from "../../bus/index.js";
import type { FsmSelectionCause, TvVacancyObservation } from "../../contract/userfsm.js";
import { TV_OFF_DEPARTURE_WINDOW_MS, TV_VACANCY_SECONDS } from "../../shared/userfsm.js";
import type { HouseholdPhoto, WorldView } from "../../contract/world.js";
import { NO_VIEWER_MS, PicturedViewingPosition, type TriggerFacts } from "../../goal/index.js";

const REQUEST_MS = 12_000;

type Watching = { device: string; source: string; at: number; generation: number };
type Candidate = {
  id: string;
  signal: FsmSelectionCause;
  observedMs: number;
  watching: Watching;
  issuedUntil: number | null;
};
type Job = { id: string; target_id: string; until_ms: number };
type VacancySpan = { identity: string; at: number; since: number; offset?: number; sinceOffset?: number; frameId?: string; firstFrameId?: string };
type TimerStart = { span: VacancySpan; at: number; offset?: number };
type Interruption = Extract<TvVacancyObservation, { kind: "stop" }>["reason"];
type Departure = {
  watching: Watching;
  at: number;
  after: number;
  timer?: TimerStart;
  expiredAt?: number;
  job?: Job;
};

export class UserFsmTv {
  private readonly watching = new Map<string, Watching>();
  private readonly consumed = new Map<string, number>();
  private readonly dark = new Map<string, number>();
  private readonly lastPicture = new Map<string, number>();
  private readonly pictured = new PicturedViewingPosition("viewing_area_empty");
  private candidate: Candidate | undefined;
  private departure: Departure | undefined;
  private view: WorldView | undefined;
  private facts: TriggerFacts | undefined;

  constructor(private readonly port: {
    now(): number;
    source(at: number): string | undefined;
    power(device: string): PowerStamp | undefined;
    current(): WorldView | null;
    offer(job: Job, signal: FsmSelectionCause, observedAt: number): boolean;
    withdraw(id: string): void;
    vacancy(observation: TvVacancyObservation): boolean;
  }) {}

  observe(view: WorldView, facts: TriggerFacts): void {
    this.view = view;
    this.facts = facts;
    const photo = view.household_photo;
    if (photo) this.photo(photo);
    const device = this.departure?.watching.device ?? this.candidate?.watching.device;
    if (device) {
      const occupied = view.person.count > 0 ? view.frame_ms : null;
      if (occupied !== null) this.pictured.occupied(device, occupied, this.port.source(occupied));
      if (photo?.proof && photo.proof.person_count > 0) this.pictured.occupied(device, photo.at_ms, this.port.source(photo.at_ms));
    }
    this.evaluate();
    this.evaluateVacancy();
  }

  photo(photo: Pick<HouseholdPhoto, "at_ms" | "sofa_viewing" | "proof">): void {
    const { sofa_viewing: observation, at_ms: at } = photo;
    if (observation?.kind === "screen_off") {
      this.dark.set(observation.device_id, Math.max(at, this.dark.get(observation.device_id) ?? -Infinity));
      this.evaluateVacancy();
      return;
    }
    const device = observation?.kind === "watching" ? observation.device_id : photo.proof?.watching_tv;
    if (device) this.watch(device, at);
  }

  watch(device: string, at: number): void {
    const source = this.port.source(at);
    const power = this.port.power(device);
    if (!source || power?.power !== "on" || at > this.port.now() ||
        at <= (this.dark.get(device) ?? -Infinity) || at <= (this.watching.get(device)?.at ?? -Infinity)) return;
    this.pictured.watching(device, at, source);
    this.watching.set(device, { device, source, at, generation: power.generation });
    if (this.departure?.watching.device === device && at > this.departure.at) this.dropDeparture("viewer", at);
  }

  picture(photo: Body<"/world/viewing_position">): void {
    if (photo.reading === "same_position_empty" || photo.reading === "uncertain") return;
    const at = photo.observed_ms;
    const source = this.port.source(at);
    if (!source || at > this.port.now() || at <= (this.lastPicture.get(photo.device) ?? -Infinity)) return;
    this.lastPicture.set(photo.device, at);
    this.pictured.sample(photo, source);
    const departure = this.departure;
    if (photo.reading !== "viewing_area_empty" && departure?.watching.device === photo.device &&
        departure.watching.source === source && at >= departure.after) {
      if (photo.reading === "watching" || departure.expiredAt !== undefined) this.dropDeparture("viewer", at);
      else {
        departure.after = at + 1;
        this.stopVacancy(departure, "viewer", at);
      }
    }
    this.evaluate();
    this.evaluateVacancy(at);
  }

  private viewerFor(at: number, target?: string): Watching | undefined {
    const source = this.port.source(at);
    const available = [...this.watching.values()].filter(w =>
      w.source === source && w.at <= at && w.at > (this.consumed.get(w.device) ?? -Infinity) &&
      (!target || target === w.device) && this.on(w));
    available.sort((a, b) => b.at - a.at);
    const watching = available[0];
    return watching && watching.at !== available[1]?.at ? watching : undefined;
  }

  depart(at: number): void {
    if (at + TV_OFF_DEPARTURE_WINDOW_MS <= this.port.now() || (this.departure?.at ?? -Infinity) >= at) return;
    const watching = this.viewerFor(at);
    if (!watching) return;
    if (this.departure) this.dropDeparture("coverage", at);
    this.consumed.set(watching.device, watching.at);
    this.departure = { at, after: at, watching };
    this.evaluateVacancy();
  }

  request(id: string, signal: FsmSelectionCause): void {
    const departure = this.departure;
    if (!departure || departure.expiredAt !== signal.t || signal.device_id !== departure.watching.device ||
        departure.job || this.interruption(departure) || !this.span(departure)) return;
    const job = { id, target_id: departure.watching.device, until_ms: this.port.now() + REQUEST_MS };
    departure.job = job;
    if (!this.port.offer(job, signal, signal.t)) departure.job = undefined;
  }

  private interruption(departure: Departure): Interruption | undefined {
    if (!this.on(departure.watching)) return "power";
    if (this.port.now() >= (departure.job?.until_ms ?? departure.at + TV_OFF_DEPARTURE_WINDOW_MS)) return "departure_expired";
    const latest = this.port.current()?.household_photo;
    if (latest && latest.at_ms >= departure.at && this.port.source(latest.at_ms) !== departure.watching.source) return "source";
    return undefined;
  }

  private span(departure: Departure): VacancySpan | null {
    const { device, source } = departure.watching;
    const latest = this.port.current();
    const now = this.port.now();
    const pictured = this.pictured.sequence(device, source, now);
    if (pictured && pictured.at >= departure.after && !this.peopleAfter(latest, pictured.at))
      return { at: pictured.at, since: pictured.since, identity: [pictured.stream, pictured.anchor, pictured.since].join(":"), offset: pictured.offset, sinceOffset: pictured.sinceOffset,
        frameId: pictured.frameId, firstFrameId: pictured.firstFrameId };
    const { view, facts } = this;
    const photo = view?.household_photo;
    const room = facts?.tvRooms?.get(device);
    if (!facts || !room || !photo || photo.at_ms < departure.after || facts.photoValidUntil === undefined || now > facts.photoValidUntil ||
        this.port.source(photo.at_ms) !== source || (latest?.household_photo?.at_ms ?? -Infinity) > photo.at_ms ||
        this.peopleAfter(latest, photo.at_ms)) return null;
    const since = facts.vacant?.get(room);
    const fact = facts.read({ kind: "noViewer", room, ms: 0 });
    return since !== undefined && this.port.source(since) === source && fact.value === true && fact.observed_ms === photo.at_ms
      ? { at: photo.at_ms, since, identity: JSON.stringify([device, room, since]), frameId: photo.id,
        ...(photo.at_ms === since ? { firstFrameId: photo.id } : {}) } : null;
  }

  private evaluateVacancy(observedAt?: number): void {
    const departure = this.departure;
    if (!departure) return;
    const interruption = this.interruption(departure);
    const latest = this.port.current();
    const now = this.port.now();
    const at = observedAt ?? now;
    if (interruption) return this.dropDeparture(interruption, at);
    const occupied = Math.max(
      latest && latest.person.count > 0 ? latest.frame_ms ?? -Infinity : -Infinity,
      latest?.household_photo?.proof && latest.household_photo.proof.person_count > 0 ? latest.household_photo.at_ms : -Infinity,
    );
    if (occupied >= departure.after) departure.after = occupied + 1;
    const span = this.span(departure);
    if (departure.expiredAt !== undefined) {
      if (!span || span.identity !== departure.timer?.span.identity) this.dropDeparture("coverage", at);
      return;
    }
    const timer = departure.timer;
    if (timer && (!span || timer.span.identity !== span.identity)) {
      this.stopVacancy(departure, occupied >= timer.span.at ? "viewer" : "coverage", at);
      departure.after = Math.max(departure.after, span ? span.since : at + 1);
    }
    if (!span) return;
    const device_id = departure.watching.device;
    if (!departure.timer) {
      const start = span.since >= departure.after ? span.since : span.at;
      const offset = start === span.at ? span.offset : span.sinceOffset;
      const frame_id = start === span.at ? span.frameId : span.firstFrameId;
      if (!this.port.vacancy({ kind: "start", t: start, device_id, frame_id })) return;
      departure.timer = { at: start, span, offset };
    }
    const armed = departure.timer;
    if (span.at - armed.at < TV_VACANCY_SECONDS * 1000 ||
        (span.offset !== undefined && armed.offset !== undefined && span.offset - armed.offset < TV_VACANCY_SECONDS * 1000)) return;
    departure.expiredAt = span.at;
    if (!this.port.vacancy({ kind: "expire", t: span.at, device_id, frame_id: span.frameId })) departure.expiredAt = undefined;
  }

  private stopVacancy(departure: Departure, reason: Interruption, at: number): void {
    if (!departure.timer) return;
    departure.timer = undefined;
    this.port.vacancy({ kind: "stop", t: at, device_id: departure.watching.device, reason });
  }

  private dropDeparture(reason: Interruption, at: number): void {
    const departure = this.departure;
    if (!departure) return;
    this.departure = undefined;
    if (departure.expiredAt === undefined) this.stopVacancy(departure, reason, at);
    if (departure.job) {
      const power = this.port.power(departure.watching.device);
      if (power?.power !== "off" || power.command_id !== departure.job.id) this.port.withdraw(departure.job.id);
    }
  }

  select(id: string, signal: FsmSelectionCause, observedMs: number): void {
    const watching = this.viewerFor(observedMs, signal.viewing?.device_id);
    if (!watching || observedMs + TV_OFF_DEPARTURE_WINDOW_MS <= this.port.now() ||
        (this.candidate && this.candidate.observedMs >= observedMs)) return;
    if (this.candidate) this.cancel();
    this.consumed.set(watching.device, watching.at);
    this.candidate = { id, signal, observedMs, watching, issuedUntil: null };
    this.evaluate();
  }

  reentered(at: number): void {
    if (this.candidate && at >= this.candidate.observedMs) this.cancel();
    if (this.departure && at >= this.departure.at) this.dropDeparture("viewer", at);
  }

  complete(id: string): void {
    if (this.candidate?.id === id) this.candidate = undefined;
    if (this.departure?.job?.id === id) this.departure = undefined;
  }

  permits(job: Job): boolean {
    const departure = this.departure;
    if (departure?.job?.id === job.id) return departure.job.target_id === job.target_id &&
      departure.job.until_ms === job.until_ms && !this.interruption(departure) &&
      this.span(departure)?.identity === departure.timer?.span.identity;
    const c = this.candidate;
    return !!c && c.issuedUntil !== null && job.id === c.id && job.target_id === c.watching.device && c.issuedUntil === job.until_ms &&
      !this.invalid(c) && this.vacantAt(c) !== null;
  }

  private on(watching: Watching): boolean {
    const power = this.port.power(watching.device);
    return power?.power === "on" && power.generation === watching.generation &&
      (this.dark.get(watching.device) ?? -Infinity) < watching.at;
  }

  private invalid(c: Candidate): boolean {
    const { watching, observedMs } = c;
    const latest = this.port.current()?.household_photo;
    const observation = latest?.sofa_viewing;
    const seenWatching = this.watching.get(watching.device);
    return this.port.now() >= (c.issuedUntil ?? observedMs + TV_OFF_DEPARTURE_WINDOW_MS) || !this.on(watching) ||
      !!(seenWatching && seenWatching.at > observedMs) ||
      !!(latest && latest.at_ms >= observedMs &&
        (this.port.source(latest.at_ms) !== watching.source ||
          (observation?.kind === "screen_off" && observation.device_id === watching.device) ||
          (latest.at_ms > observedMs && (observation?.kind === "watching" || latest.proof?.watching_tv === watching.device))));
  }

  private vacantAt(c: Candidate): number | null {
    const { facts, view } = this;
    const room = facts?.tvRooms?.get(c.watching.device);
    const now = this.port.now();
    const photo = view?.household_photo;
    const latest = this.port.current();
    const picture = this.pictured.proof(c.watching.device, c.watching.source, now);
    if (picture && picture.at - Math.max(picture.since, c.observedMs) >= NO_VIEWER_MS &&
        !this.peopleAfter(latest, picture.at)) return picture.at;
    if (!room || !facts || !view || !photo || facts.photoValidUntil === undefined || now > facts.photoValidUntil ||
        now < photo.at_ms || photo.proof?.person_count !== 0 ||
        (latest?.household_photo && latest.household_photo.at_ms > photo.at_ms)) return null;
    const since = facts.vacant?.get(room);
    const fact = facts.read({ kind: "noViewer", room, ms: NO_VIEWER_MS });
    return since !== undefined && photo.at_ms - Math.max(since, c.observedMs) >= NO_VIEWER_MS &&
      this.port.source(since) === c.watching.source && this.port.source(photo.at_ms) === c.watching.source &&
      fact.value === true && fact.observed_ms === photo.at_ms && !this.peopleAfter(latest, photo.at_ms) ? photo.at_ms : null;
  }

  private peopleAfter(view: WorldView | null, at: number): boolean {
    return !!view && (((view.frame_ms ?? -Infinity) >= at && view.person.count > 0) ||
      (!!view.household_photo && view.household_photo.at_ms >= at && (view.household_photo.proof?.person_count ?? 0) > 0));
  }

  private evaluate(): void {
    const c = this.candidate;
    if (!c) return;
    if (this.invalid(c)) return this.cancel();
    const at = this.vacantAt(c);
    if (at === null) {
      if (c.issuedUntil !== null) this.cancel();
      return;
    }
    if (c.issuedUntil !== null) return;
    const until = this.port.now() + REQUEST_MS;
    if (this.port.offer({ id: c.id, target_id: c.watching.device, until_ms: until }, c.signal, at)) c.issuedUntil = until;
  }

  private cancel(): void {
    const c = this.candidate;
    this.candidate = undefined;
    if (c && c.issuedUntil !== null) {
      const power = this.port.power(c.watching.device);
      if (power?.power !== "off" || power.command_id !== c.id) this.port.withdraw(c.id);
    }
  }
}
