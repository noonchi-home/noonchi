import { createHash } from "node:crypto";
import { decisionWorld } from "../../brain/index.js";
import { checkDecision, followedId } from "../../act/index.js";
import type { CupEvent } from "../../contract/cup.js";
import type { DecisionRecord } from "../../contract/events.js";
import type { ManualEvidence, ManualObservation, ManualRuntime, ManualSignal } from "../../contract/manual-learning.js";
import type { WorldObject, WorldView } from "../../contract/world.js";
import { sameCameraRun } from "../../shared/manual-learning.js";
import type { HomeCore } from "./core.js";

/** The planned cup is still the plan's: left on the table and pending, or, for a carry, picked up by the performer after the decision
 *  (the pick step then finishes on the in-hand fact). Scenario steps are not blocked by the performer moving first (user decision 11-28). */
export function manualCupStillTarget(original: { target: string; episode: string; inspectOnly?: boolean }, cup: ManualRuntime["cup"] | undefined,
  world: WorldView, targets: readonly string[]): boolean {
  if (!cup || cup.episode !== original.episode || targets.length !== 1 || targets[0] !== followedId(world, original.target)) return false;
  if (cup.left && (original.inspectOnly || cup.pending)) return true;
  const held = world.objects.find(o => o.id === targets[0]);
  return !original.inspectOnly && cup.sent && held?.facts.place?.certainty === "confirmed" && held.facts.place.value === "in_hand" &&
    held.handling?.actor === "performer";
}

/** Changes of a confirmed cup fact enter the same learner as annotated footage. */
export class ManualCupFeed {
  private readonly facts = new Map<string, string>();
  private submitted: string | null = null;
  /** 컵 치우기 계획 준비를 부른 떠남 표시(회차·떠남 관찰). */
  private prepared: string | null = null;
  private captureMs: number | null = null;
  private source: string | null = null;
  private sourceStart = -Infinity;
  constructor(private readonly core: HomeCore) {}
  reset(source: string, at: number): void {
    this.source = source;
    this.sourceStart = at;
    this.facts.clear();
  }
  private send(signal: ManualSignal, target: string, actor: ManualObservation["actor"], observed: number): void {
    const {core} = this;
    if (observed < this.sourceStart) return;
    const liveRef = "live:" + core.epoch.boot;
    const evidence = core.phone?.cameraInput(liveRef, observed, this.captureMs).evidence;
    if (evidence) core.manual!.observe({ signal, target, actor, scene: evidence.ref, atMs: core.nowMs(), evidence }, core.phone?.videoRun(evidence));
  }
  private handling(model: WorldObject, now: number) {
    const h = model.handling;
    if (!h || h.at_ms < this.sourceStart || h.at_ms > now || now - h.at_ms > 10_000) return;
    if (h.prior_carry_ms === undefined) return h;
    if (h.actor !== "resident" || h.action !== "place_in_sink") return;
    const phone = this.core.phone;
    if (!phone || h.prior_carry_ms < this.sourceStart) return;
    const ref = "live:" + this.core.epoch.boot;
    const carry = phone.cameraInput(ref,h.prior_carry_ms).evidence;
    const release = phone.cameraInput(ref,h.at_ms).evidence;
    if (!sameCameraRun(carry, release, e => phone.videoRun(e))) return;
    return h;
  }
  picturedOnSource(world:WorldView):boolean {
    const pictured=world.household_photo?.image_cup_motion;
    if (!pictured) return true;
    const {core}=this;
    const episode=core.manual!.latest().runtime.cup;
    if (!episode || episode.scene!==this.source || followedId(world,episode.id)!==pictured.cup ||
        pictured.drinking_ms<this.sourceStart || (pictured.action==="cup_reused" && !episode.left)) return false;
    const times=[pictured.drinking_ms,...(pictured.left_ms===null ? [] : [pictured.left_ms]),pictured.at];
    const phone=core.phone;
    if (!phone) return false;
    // 근거 사진들이 이 장면의 같은 카메라 흐름(실시간 폰 기동 하나 또는 녹화 재생 한 번)에서 차례로 찍혔다
    const proofs=times.map(at=>phone.cameraInput("live:"+core.epoch.boot,at).evidence);
    const recordedRun=(e:ManualEvidence)=>phone.videoRun(e);
    if (proofs[0]?.ref!==this.source || !proofs.every((proof,i)=>i===0 || sameCameraRun(proofs[i-1],proof,recordedRun))) return false;
    // 실행해도 되는 관찰: 녹화면 지금 재생 실행의 관찰, 실시간이면 실시간 관찰(canDispatchFrom)
    const run=phone.videoRun();
    return core.manual!.canDispatchFrom(episode.episode,run) &&
      (pictured.action!=="cup_reused" || (!!episode.leftEvidence && core.manual!.canDispatchFrom(episode.leftEvidence,run)));
  }
  event(e: CupEvent, world: WorldView): void {
    // A person returning to the table alone does not establish they needed the removed cup.
    if (e.kind === "stayed" || e.kind === "missed") return;
    const actual = world.objects.find(o => o.id === followedId(world, e.cup));
    if (!actual || actual.status !== "present") return;
    const place = actual.facts.place;
    const held = world.person.count === 1 && world.person.holding.includes(actual.id);
    const recent = this.handling(actual, this.core.nowMs());
    if (e.kind === "put_away" && (place?.certainty !== "confirmed" || place.value !== "in_sink")) return;
    if (e.kind === "put_away") {
      const placed = recent?.action === "place_in_sink" ? recent : null;
      this.send("cup_in_sink", e.cup, placed?.actor ?? (e.by === "assistance" ? "performer" : "unknown"), placed?.at_ms ?? e.atMs);
      return;
    }
    if (e.kind === "cup_left" && (held || place?.value === "in_hand")) return;
    if (e.kind === "cup_left" && (place?.certainty !== "confirmed" || place.value !== "on_table")) return;
    this.send(e.kind === "reused" ? "cup_reused" : "cup_left", e.cup, "resident", e.atMs);
    if (e.kind === "reused" && this.core.phone?.acceptsManualActions()) this.core.tracker?.cancelManualCup({kind:"reuse",target:e.cup});
  }
  see(world: WorldView): void {
    const {core} = this;
    const manual = core.manual!;
    const now = core.nowMs();
    const meal = core.goalFacts?.meal;
    this.captureMs = world.household_photo?.at_ms ?? null;
    if (!meal) return;
    const period = 10_000;
    const atTable = world.person.visible && world.person.count === 1 && meal.zone !== null && meal.dining.includes(meal.zone);
    const cups = world.objects.filter(o => o.cls === "cup" && o.status === "present" && o.last_seen_ms >= this.sourceStart && now-o.last_seen_ms <= period);
    const activity = world.person.facts.activity;
    const photo = world.household_photo;
    const witnessedCup = photo && photo.at_ms >= this.sourceStart && now - photo.at_ms <= period
      ? cups.find(o => o.last_seen_ms === photo.at_ms && o.id === (photo.image_drinking_cup ?? photo.proof?.drinking_cup)) : undefined;
    const usable = cups.filter(o => (o.surface && meal.surfaces.includes(o.surface)) || world.person.holding.includes(o.id));
    let drinking: string | null = null;
    let drinkingAt: number | undefined;
    if (world.person.visible && world.person.count === 1 && witnessedCup) {
      drinking = witnessedCup.id;
      drinkingAt = witnessedCup.last_seen_ms;
    } else if (world.person.visible && world.person.count === 1 && activity?.value === "drinking" && activity.certainty === "confirmed" &&
        activity.at_ms >= this.sourceStart && now - activity.at_ms <= period &&
        !(photo && photo.at_ms >= activity.at_ms && (photo.proof?.drinking_cup !== undefined || photo.image_drinking_cup !== undefined))) {
      const heldCup = photo?.at_ms === activity.at_ms && photo.proof?.person_count === 1 && world.person.holding.length === 1
        ? cups.find(o => o.id === world.person.holding[0] &&
        o.last_seen_ms === activity.at_ms && o.facts.place?.at_ms === activity.at_ms &&
        o.facts.place.closer_ms !== activity.at_ms && o.facts.place.value === "in_hand") : undefined;
      drinking = heldCup?.id ?? (atTable && usable.length === 1 ? usable[0]!.id : null);
      drinkingAt = activity.at_ms;
    }
    const previous = manual.latest().runtime.cup;
    if (previous && (!this.source || previous.scene === this.source) && followedId(world, previous.id) === drinking) drinking = previous.id;
    const returning=previous?.left && previous.id===drinking && photo?.image_cup_motion!==undefined;
    if (drinking && !returning && drinkingAt !== undefined && this.facts.get("drinking") !== drinking) this.send("drinking", drinking, "resident", drinkingAt);
    this.facts.set("drinking", drinking ?? "");
    // The scene model saw the resident back at the table after the remembered cup went into the sink.
    const missing = photo?.cup_missing_on_return && photo.at_ms >= this.sourceStart && now - photo.at_ms <= period
      ? String(photo.cleared_cup?.since_ms ?? photo.id) : null;
    if (missing && this.facts.get("missing") !== missing) {
      this.facts.set("missing", missing);
      this.send("cup_missing_on_return", previous?.id ?? "cup", "resident", photo!.at_ms);
    }
    const cup = manual.latest().runtime.cup;
    const model = cup && cups.find(o => o.id === followedId(world, cup.id));
    if (!cup || !model || (this.source && cup.scene !== this.source)) return;
    const handling = this.handling(model, now);
    const place = model.facts.place;
    const released = handling?.prior_carry_ms !== undefined && handling.at_ms === model.last_seen_ms &&
      (!place || place.at_ms < handling.at_ms || place.value === "in_sink");
    // 보이는 주민이 놓았고(그 사진의 싱크대 안 사실과 함께) 그 사진 뒤까지 싱크대 안이다: 자리 확정(세 번째 사진)을 기다리지 않는다(녹화 03은 그 전에 끝난다)
    const witnessed = handling?.action === "place_in_sink" && handling.actor === "resident" && place?.value === "in_sink" && place.at_ms >= handling.at_ms;
    if (handling && (released || witnessed || (place?.certainty === "confirmed" && place.value === (handling.action === "carry" ? "in_hand" : "in_sink")))) {
      const signal = handling.action === "place_in_sink" ? "cup_in_sink" : handling.actor === "resident" ? "cup_carried_by_resident" : "cup_carried";
      const observed = JSON.stringify([cup.episode, signal, handling.actor]);
      if (this.facts.get("handling") !== observed) {
        if (released && handling.prior_carry_ms !== undefined &&
            this.facts.get("handling") !== JSON.stringify([cup.episode,"cup_carried_by_resident","resident"])) {
          this.send("cup_carried_by_resident", cup.id, "resident", handling.prior_carry_ms);
        }
        this.send(signal, cup.id, handling.actor, handling.at_ms);
      }
      this.facts.set("handling", observed);
    }
    const onTable = !!model.surface && meal.surfaces.includes(model.surface) && model.facts.place?.certainty === "confirmed" && model.facts.place.value === "on_table";
    if (onTable && this.facts.get("table") !== cup.episode) this.send("cup_on_table", cup.id, "unknown", model.facts.place!.at_ms);
    this.facts.set("table", onTable ? cup.episode : "");
    const contents = model.facts.contents;
    const value = contents?.certainty === "confirmed" ? contents.value : "unknown";
    const mark = cup.episode + ":" + value;
    if (this.facts.get("contents") !== mark) {
      this.send(value === "empty" ? "cup_empty" : value === "has_contents" ? "cup_contains_drink" : "cup_contents_unknown", cup.id, "unknown", contents?.at_ms ?? model.last_seen_ms);
      this.facts.set("contents", mark);
    }
  }
  /** 사용자 FSM이 자리 떠남 화살표를 탄 때(런타임 cup.prepare) 그 컵의 컵 치우기 계획을 실행 추적에 한 번 미리 만들게 하고, 표시가 풀리면(다시 씀) 버리게 한다
   *  (사용자 결정 12-02, 기획서 #15·3.3·3.4). 판단 기록 모양은 dispatch의 컵 치우기와 같다. 로봇 FSM·폰은 그대로다. */
  private prepare(world: WorldView): void {
    const {core} = this;
    const latest = core.manual!.latest();
    const cup = latest.runtime.cup;
    const mark = cup?.prepare ? JSON.stringify([cup.episode, cup.prepare]) : null;
    if (mark === this.prepared) return;
    if (!cup?.prepare) {
      this.prepared = null;
      core.tracker?.dropManualCup();
      return;
    }
    const run = core.phone?.videoRun();
    if (!(run ? latest.videoRun === run : latest.live) || !core.phone?.acceptsManualActions() || !core.manual!.canDispatchFrom(cup.prepare, run)) return;
    const actual = world.objects.find(o => o.id === followedId(world, cup.id));
    if (!actual?.surface || actual.facts.place?.value !== "on_table" || !core.goalFacts?.meal?.surfaces.includes(actual.surface)) return;
    const digest = createHash("sha256").update(JSON.stringify([core.manual!.session, cup.episode, "prepare"])).digest("base64url");
    const atMs = core.nowMs();
    const record: DecisionRecord = {
      id: "manual-" + digest, seq: latest.seq, atMs, textSent: latest.runtime.decision?.reason ?? "", finalTime: new Date(atMs).toISOString(),
      status: "valid", prediction: null, action: "컵 치우기", tasks: ["컵 치우기"], world: decisionWorld(world), memoryVersion: latest.versions.fsm,
      manualCup: { target: cup.id, episode: cup.episode, policyVersion: latest.versions.policy, selection: "carry_cup" },
    };
    this.prepared = mark;
    core.tracker?.prepareManualCup(record, actual.surface);
  }
  dispatch(world: WorldView): void {
    const {core} = this;
    this.prepare(world);
    const latest = core.manual!.latest();
    const {cup, decision} = latest.runtime;
    const run = core.phone?.videoRun();
    if (!(run ? latest.videoRun === run : latest.live) || !decision || !cup?.left || cup.id !== decision.target) return;
    const selection=decision.action;
    if (selection!=="inspect_cup" && selection!=="ask_resident" && selection!=="carry_cup") return;
    const inspectOnly=selection==="inspect_cup";
    if (!inspectOnly && !cup.pending) return;
    if (!cup.leftEvidence || !core.manual!.canDispatchFrom(cup.episode, run) || !core.manual!.canDispatchFrom(cup.leftEvidence, run)) return;
    if (!core.out.brain || !core.phoneReady || !core.phone?.acceptsManualActions() || core.nowMs()-latest.atMs > 10000) return;
    const actual = world.objects.find(o => o.id === followedId(world, cup.id));
    if (!actual || actual.status !== "present" || core.nowMs() - actual.last_seen_ms > 10000 || actual.facts.place?.certainty !== "confirmed") return;
    // 컵 안 확인 중에 시연자가 먼저 든 떠난 컵(FSM performerHeld)은 손에 든 그대로 다음 계획을 낸다(11-28 사용자 결정을 확인 계획에도, 12-02 control).
    const performerHeld = !inspectOnly && cup.performerHeld && actual.facts.place.value === "in_hand" && actual.handling?.actor === "performer";
    if (!performerHeld && (actual.facts.place.value !== "on_table"
      || !actual.surface || !core.goalFacts?.meal?.surfaces.includes(actual.surface) || world.person.holding.includes(actual.id))) return;
    // The phone accepts plan IDs up to 64 characters, including "plan:".
    const key = [core.manual!.session, cup.episode];
    if (inspectOnly) key.push("inspect");
    if (selection==="ask_resident") key.push("ask");
    const digest = createHash("sha256").update(JSON.stringify(key)).digest();
    const id = "manual-" + digest.toString("base64url");
    if (this.submitted === id) return;
    const record: DecisionRecord = {
      id, seq: latest.seq, atMs: core.nowMs(), textSent: decision.reason, finalTime: new Date(latest.atMs).toISOString(),
      status: "valid", prediction: null, action: "컵 치우기", tasks: ["컵 치우기"], world: decisionWorld(world), memoryVersion: latest.versions.fsm,
      manualCup: { target: cup.id, episode: cup.episode, policyVersion: latest.versions.policy, selection, ...(inspectOnly ? {inspectOnly:true} : {}) },
    };
    const check = checkDecision({ decision: record, tasks: record.tasks!, world, nowMs: core.nowMs(), placed: core.tracker?.placed() });
    if (!check.ok) return;
    const out = core.out.brain;
    const accepted = core.manual!.claimDispatch(id, record.atMs, "manual-" + digest.toString("hex"), () =>
      out.push("/brain/decision", { decision: record, rev: core.brainMirror?.rev() ?? 0, check, at_ms: record.atMs }));
    if (accepted) this.submitted = id;
  }
}
