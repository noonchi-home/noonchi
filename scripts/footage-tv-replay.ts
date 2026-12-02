import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DirectiveRunner } from "../src/act/robot/directive.js";
import { ManualLearning } from "../src/brain/manual/store.js";
import { BusNode, MemoryBus, Outbox, VirtualClock, type Body } from "../src/bus/index.js";
import type { ManualEvidence } from "../src/contract/manual-learning.js";
import type { NodeDelivery } from "../src/contract/node-delivery.js";
import { HOUSEHOLD_KINDS } from "../src/devices/kinds.js";
import { observedPower } from "../src/devices/power-evidence.js";
import { loadDevices } from "../src/layout/twin-files.js";
import { managerRoutes } from "../src/manage/node.js";
import { settle } from "../src/record/replay.js";
import { ManualTv } from "../src/server/home/manual-tv.js";
import { sessionBus } from "../src/server/home/node-deliveries.js";
import { TvPowerWire } from "../src/server/home/tv-power-wire.js";
import { loadFootageAnalysis } from "./footage-fsm.js";
import type { FootageVisionResult } from "./footage-vision.js";

type Fact = FootageVisionResult["observations"][number];
const isTv = (f: Fact) => ["watching", "viewer_left", "viewing_area_empty", "viewer_present", "tv_on", "tv_off"].includes(f.signal);

/** Replay a validated analysis against a private V1 checkpoint. No I/O-capable device runner is constructed. */
export async function replayFootageTv(store: ManualLearning, device: string, ref: string, pts: number[], facts: Fact[]) {
  const before = store.snapshot();
  assert.equal(before.versions.fsm, 1, "02번 촬영은 이 사용자의 V1이 필요합니다.");
  assert.ok(pts.length && device);
  assert.ok(facts.every((f, i) => pts[f.frame] === f.ptsMs && (!i || f.frame >= facts[i - 1].frame)),
    "원본 영상 순서와 관찰 프레임이 일치해야 합니다.");
  const offset = (frame: number) => Math.round(pts[frame] - pts[0]);
  const origin = 1 + before.entries.reduce((max, e) => Math.max(max, e.atMs), 0);
  const clock = new VirtualClock(origin);
  const epoch = { boot: "offline-tv", home: store.home + "#recording" };
  const run = "footage-tv:" + ref;
  const deliveries: (NodeDelivery & { offsetMs: number; frame: number | null })[] = [];
  let frame: number | null = null;
  let input: (ManualEvidence & { medium: "video" }) | undefined;
  let track: string | undefined;
  let viewer: string | null = null;
  let watchedAt = -1;
  let departedAt: number | undefined;
  let vacant = false;
  const raw = new MemoryBus({ clock });
  const bus = sessionBus(raw, epoch, store, () => clock.now(), row => {
    deliveries.push({ ...row, offsetMs: clock.now() - origin, frame });
  }, at => at === clock.now() && input ? { ref, offsetMs: input.offsetMs } : null);
  const node = (name: "goal" | "brain" | "manager" | "act" | "devices") => new BusNode({ name, bus, clock, epoch });
  const goal = node("goal"), brain = node("brain"), manager = node("manager"), act = node("act"), devices = node("devices");
  const nodes = [goal, brain, manager, act, devices];
  const out = (n: BusNode) => new Outbox(n, { clock, log: m => { throw Error(m); } });
  const brainOut = out(brain), actOut = out(act);
  const manual = () => new ManualTv({ learning: store, now: () => clock.now(), rev: () => frame ?? 0,
    stamp: () => undefined, out: () => brainOut, videoRun: e => !e || e === input ? run : undefined });
  let monitor = manual();
  const wire = new TvPowerWire(clock, () => actOut);
  const runner = new DirectiveRunner({
    now: () => clock.now(), rev: () => frame ?? 0, blocked: () => false, visit: () => false, arrived: () => false, clear: () => {},
    tv: async (job, active) => {
      const permitted = () => active() && monitor.permits(job, vacant);
      if (job.kind !== "tv_off" || !permitted()) return false;
      const reply = await wire.request(job.target_id, "turn_off", job.id, permitted);
      return reply.unverified ? "unknown" : false;
    },
    result: r => actOut.push("/act/directive_result", r),
  });
  brain.on("/goal/tv_evidence", e => monitor.viewer(e, input ?? null));
  brain.on("/device/changes", e => {
    const power = observedPower(e);
    if (power?.source === "video" && input && power.observed === clock.now()) {
      monitor.power(e.id, power.power, e.note.power_actor ?? "unknown", input, power.observed);
    }
  });
  managerRoutes(manager, clock);
  act.on("/manager/directive", d => runner.receive(d));
  wire.listenAct(act);
  wire.listenDevices(devices, out(devices), null, id => monitor.recordedStamp(id));
  const barrier = () => settle(raw, nodes);
  const selected: { frame: number; seq: number; signal: string; track: string }[] = [];
  const byFrame = new Map<number, Fact[]>();
  for (const f of facts.filter(isTv)) {
    const rows = byFrame.get(f.frame) ?? [];
    rows.push(f);
    byFrame.set(f.frame, rows);
  }
  const reset = () => { monitor = manual(); track = undefined; viewer = null; watchedAt = -1; departedAt = undefined; vacant = false; };
  const boundary = (edge: "first" | "last", index: number) => store.replayBoundary({
    edge, frame: index, scene: ref, evidence: { medium: "video", ref, offsetMs: offset(index) },
  }, origin + offset(index));
  try {
    for (const n of nodes) await n.prepare();
    for (const n of nodes) n.start();
    const first = boundary("first", 0);
    await act.publish("/act/work", { active: false, activeAction: null, docking: false, emergency: false, goal: null,
      handling: null, requested: false, at_ms: origin, mode: "noonchi", tasks: [], plan: null });
    await barrier();
    for (const [index, rows] of byFrame) {
      await clock.advanceTo(origin + offset(index), barrier);
      frame = index;
      input = { medium: "video", ref, offsetMs: offset(index) };
      const targets = new Set(rows.map(r => r.target));
      const signals = new Set(rows.map(r => r.signal));
      if (targets.size !== 1 || rows.some(r => r.confidence !== "clear") ||
          (signals.has("tv_on") && signals.has("tv_off")) ||
          (signals.has("watching") && signals.has("viewer_left")) ||
          (signals.has("viewing_area_empty") && (signals.has("watching") || signals.has("viewer_present")))) {
        reset();
        continue;
      }
      if (track !== rows[0].target) { reset(); track = rows[0].target; }
      // A dark screen already visible in this frame must reach the brain before vacancy can cause an offer.
      const order = (f: Fact) => f.signal === "viewing_area_empty" ? 2 : Number(f.signal !== "tv_off" && f.signal !== "tv_on");
      for (const f of rows.toSorted((a, b) => order(a) - order(b))) {
        const signal = f.signal;
        const priorSeq = store.cursor;
        vacant = false;
        if (signal === "tv_on" || signal === "tv_off") {
          const power = signal === "tv_on" ? "on" : "off";
          const at = new Date(clock.now()).toISOString();
          await devices.publish("/device/changes", { id: device, state: { id: device, online: true, matter: {}, updatedAt: at,
            twin: { power }, vision: { applied: true, at, twin: { power }, evidence: { power: { explicit: true, seenAt: clock.now() } } } },
            note: { kind: "tv", source: "video", power_actor: f.actor === "resident" ? "resident" : "unknown" } });
        } else {
          if (signal === "watching") {
            departedAt = undefined;
            viewer = f.actor === "resident" ? f.actorId : null;
            if (!viewer) continue;
            watchedAt = index;
          } else if (signal === "viewer_left") {
            if (!viewer || viewer !== f.actorId || f.actor !== "resident" || index <= watchedAt) { departedAt = undefined; continue; }
            departedAt = index;
          } else if (signal === "viewer_present") {
            departedAt = undefined;
          } else if (signal === "viewing_area_empty") {
            // Keep the recorded vacancy even if it cannot authorize an action.
            vacant = departedAt !== undefined && departedAt <= index && !!viewer;
          } else continue;
          const evidence: Body<"/goal/tv_evidence"> = { device_id: device, signal, observed_ms: clock.now(), rev: index };
          await goal.publish("/goal/tv_evidence", evidence);
        }
        await barrier();
        if (store.cursor > priorSeq) selected.push({ frame: index, seq: store.cursor, signal, track: f.target });
      }
      input = undefined;
      vacant = false;
    }
    frame = null;
    await clock.advanceTo(origin + offset(pts.length - 1), barrier);
    const last = boundary("last", pts.length - 1);
    const commandReceipts = deliveries.filter(d => d.topic === "/device/result" && d.to === "act" && d.disposition === "recording_received");
    const timing = commandReceipts.map(receipt => {
      const target = selected.find(f => f.frame === receipt.frame && f.signal === "viewing_area_empty")?.track;
      const screenOff = selected.find(f => f.signal === "tv_off" && f.track === target &&
        receipt.frame !== null && f.frame >= receipt.frame);
      return { commandId: receipt.command_id, receiptFrame: receipt.frame, receiptOffsetMs: receipt.offsetMs,
        observedOffFrame: screenOff?.frame ?? null, observedOffOffsetMs: screenOff ? offset(screenOff.frame) : null,
        observedOffMinusReceiptMs: screenOff ? offset(screenOff.frame) - receipt.offsetMs : null };
    });
    return { session: store.session, home: store.home, device, ref, versions: before.versions, baseSeq: before.seq,
      firstSeq: first.seq, lastSeq: last.seq, origin, firstPtsMs: pts[0], lastPtsMs: pts.at(-1), selected, deliveries, commandReceipts, timing };
  } finally {
    runner.close();
    wire.close();
    for (const n of nodes) await n.stop();
    await raw.close();
  }
}

/** Copy the actual resident's journal at the first reflection that produced the requested version. */
export async function copyResidentAtVersion(residentDb: string, target: string, home: string, session: string, version: number) {
  assert.ok(!existsSync(target) && resolve(residentDb) !== resolve(target));
  const resident = new DatabaseSync(residentDb, { readOnly: true });
  try { resident.prepare("VACUUM INTO ?").run(target); } finally { resident.close(); }
  const scope = JSON.stringify([home, session]);
  const db = new DatabaseSync(target);
  try {
    const checkpoint = db.prepare(`SELECT seq FROM manual_entries WHERE scope=?
      AND json_extract(entry, '$.reflection.before.fsm')=? AND json_extract(entry, '$.reflection.after.fsm')=?
      ORDER BY seq LIMIT 1`).get(scope, version - 1, version);
    assert.ok(checkpoint, "이 주민의 V" + version + " 반성 기록이 없습니다.");
    db.exec("BEGIN IMMEDIATE");
    try {
      // These four trims affect the dedicated copy only. Earlier observations and approved versions retain their actual IDs.
      db.prepare("DELETE FROM manual_dispatches WHERE scope=? AND (selection_seq IS NULL OR selection_seq>?)").run(scope, checkpoint.seq);
      db.prepare("DELETE FROM manual_click_aliases WHERE scope=? AND seq>?").run(scope, checkpoint.seq);
      db.prepare("DELETE FROM manual_entries WHERE scope=? AND seq>?").run(scope, checkpoint.seq);
      db.prepare(`DELETE FROM manual_versions WHERE scope=? AND version>0 AND NOT EXISTS (
        SELECT 1 FROM manual_entries e WHERE e.scope=manual_versions.scope
        AND json_extract(e.entry,'$.versions.' || manual_versions.kind)=manual_versions.version
      )`).run(scope);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    return Number(checkpoint.seq);
  } finally { db.close(); }
}

export async function saveFootageTvReplay(o: {
  analysis: string; sequence?:string; residentDb: string; session: string; home: string; device: string; output: string;
}) {
  assert.ok(loadDevices(process.env.TWIN_STUDIO_DIR, { home: o.home }).some(d => d.id === o.device && d.kind === HOUSEHOLD_KINDS.viewerPower),
    "지정한 집에서 이 TV를 찾지 못했습니다.");
  const base=loadFootageAnalysis(o.analysis);
  const {coverage,pts,digest}=base;
  const visual=o.sequence ? (await import("./footage-tv-sequence.js")).readTvSequence(base,o.sequence) : undefined;
  const facts=visual?.facts ?? base.facts;
  const target = resolve(o.output);
  assert.ok(!existsSync(target), "출력 폴더가 이미 있습니다.");
  mkdirSync(dirname(target), { recursive: true });
  const temp = mkdtempSync(join(dirname(target), basename(target) + ".staging-"));
  try {
    const dbPath = join(temp, "manual-learning.db");
    await copyResidentAtVersion(o.residentDb, dbPath, o.home, o.session, 1);
    const store = new ManualLearning(dbPath, o.session, o.home);
    try {
      const report = await replayFootageTv(store, o.device, "sha256:" + digest, pts, facts);
      const timed=report.commandReceipts.length===1 && report.timing.length===1 && (report.timing[0].observedOffMinusReceiptMs??0)>0;
      writeFileSync(join(temp, "report.json"), JSON.stringify({
        ...report, coverage, analysis: resolve(o.analysis), tvFacts: facts.filter(isTv),sequence:visual&&{directory:resolve(o.sequence!),
          evidence:visual.evidence,models:visual.models,reason:visual.reason,physicalTimingConfirmed:visual.timingConfirmed&&timed},
        status: !report.commandReceipts.length?"no-recording-receipt":visual&&!(visual.timingConfirmed&&timed)?"timing-unconfirmed":"recording-received",
      }, null, 2) + "\n");
    } finally { store.close(); }
    renameSync(temp, target);
    return join(target, "report.json");
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    throw error;
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    analysis: { type: "string" },sequence:{type:"string"}, "resident-db": { type: "string" }, session: { type: "string" },
    home: { type: "string" }, device: { type: "string" }, output: { type: "string" },
  } });
  const { analysis, home, session, device, output } = values;
  const residentDb = values["resident-db"];
  assert.ok(analysis && residentDb && session && home && device && output,
    "--analysis, --resident-db, --session, --home, --device, --output가 필요합니다.");
  console.log(await saveFootageTvReplay({ analysis, sequence:values.sequence, residentDb, session, home, device, output }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
