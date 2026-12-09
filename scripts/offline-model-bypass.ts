import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism, cpus } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { z } from "zod";
import { sofaViewingObservation, userFsmEvent } from "../src/bus/topics.js";
import type { ApplianceTrigger } from "../src/brain/userfsm/sofa-viewing.js";
import { cameraChanges } from "../src/brain/keyword/triggers.js";
import { TIMEOUT, type UserFsm } from "../src/brain/userfsm/fsm.js";
import { ApplianceTriggers, PICK_LISTS } from "../src/brain/userfsm/node.js";
import { TriggerPicker } from "../src/brain/userfsm/pick.js";
import { judgmentKey } from "../src/brain/userfsm/recorded.js";
import { IDLE, NOTHING, UserFsmRunner, type CameraResult, type Happened } from "../src/brain/userfsm/run.js";
import { readOpening, type Opening } from "./offline-bypass-input.js";
import dotenv from "dotenv";
import { graphConfig, openGraph } from "../src/store/graph.js";
import { cacheEntries, captureApi, captureOpening } from "./offline-bypass-capture.js";

const num = z.number().finite();
const strings = z.array(z.string());
const map = z.record(z.string(), z.string());
const row = z.object({ seq: num, observed_ms: num, trigger: z.string(), evidence: map.optional(), said: z.string().optional(),
  said_states: strings.optional(), rejected: strings, happened: z.array(userFsmEvent), state: z.string(), activities: map.optional(),
  timer_end_ms: num.optional(), timer_ends: z.record(z.string(), num).optional(), sofa_viewing: sofaViewingObservation.optional() });
const fsmSchema = z.object({ states: z.array(z.object({ id: z.string(), timerSec: num.optional(),
  next: z.array(z.object({ on: strings, when: strings.optional(), action: z.string().optional(), to: z.string() })) })) });
const take = z.object({ sha: z.string().regex(/^[a-f\d]{64}$/i), before: num, after: num,
  versions: z.array(z.object({ version: num, fsm: fsmSchema })), judgments: z.array(row).min(1),
  bus: z.array(z.object({ topic: z.string(), to: z.string(), observed_ms: num.nullish(), issued_ms: num, received_ms: num,
    device_id: z.string().nullish(), state_source: z.string().nullish(), power: z.enum(["on", "off"]).nullish(),
    status: z.string().nullish() })) });
type Take = z.infer<typeof take>;
type Row = z.infer<typeof row>;

export function openingRule(o: Pick<Opening, "first" | "quiet" | "text" | "at">, offsetMinutes: number): CameraResult | null {
  if (!o.first || !o.quiet) return null;
  const lines = o.text.split(/\r?\n/);
  const clock = new Date(o.at + offsetMinutes * 60000).toISOString().slice(11, 19);
  if (lines.length !== 2 || lines[0] !== clock + " start {person}{not_visible}" ||
      lines[1] !== "[ongoing] {person}{not_visible} since " + clock + " (0s)") return null;
  const found = cameraChanges(lines, o.text);
  if (found.length !== 1) return null;
  return { t: Math.floor(o.at / 1000) * 1000, trigger: found[0].def.name, evidence: found[0].evidence };
}

export function replay(fsm: UserFsm) {
  const runner = new UserFsmRunner(fsm);
  const after = (happened: Happened[]) => ({ happened, state: runner.state, activities: Object.fromEntries(runner.activities),
    timer_end_ms: runner.timerEnd(), timer_ends: runner.timerEnds() });
  return { camera: (x: CameraResult, observed?: number) => after(runner.camera(x, observed)), clock: (t: number) => after(runner.clock(t)),
    device: (x: ApplianceTrigger) => runner.appliance(x), observeSofa: (x: NonNullable<Row["sofa_viewing"]>) => runner.observeSofa(x) };
}

// A self-loop can emit no event, losing the picker's effective t. Non-none camera changes are
// clamped to the previous picked change and to their photo. A none photo does not advance lastAt.
export function timeBounds(rows: { observed_ms: number; trigger: string; happened: { trigger: string; t: number }[] }[]) {
  let previous = -Infinity;
  const bounds = rows.map(j => {
    if (j.trigger === TIMEOUT || j.trigger === NOTHING) return [j.observed_ms, j.observed_ms];
    const stamps = new Set(j.happened.filter(h => h.trigger === j.trigger).map(h => h.t));
    assert(stamps.size <= 1, "Ambiguous effective trigger time");
    const [stamp] = stamps;
    const low = stamp ?? previous;
    assert(stamp === undefined || stamp >= previous, "Recorded trigger timestamps regress");
    previous = low;
    return [low, stamp ?? j.observed_ms];
  });
  let next = Infinity;
  for (let i = bounds.length - 1; i >= 0; i--) {
    if ([TIMEOUT, NOTHING].includes(rows[i]!.trigger)) continue;
    const b = bounds[i]!;
    b[1] = Math.min(b[1], next);
    assert(Number.isFinite(b[0]) && b[0] <= b[1], "Missing or inconsistent event-time bounds");
    next = b[1];
  }
  return bounds;
}

function timeline(d: Take) {
  const publications = d.bus.filter(b => b.topic === "/userfsm/happened" && b.to === "recorder");
  assert.equal(publications.length, d.judgments.length, "Recorder receipt count");
  const byIssue = [...publications].sort((a, b) => a.issued_ms - b.issued_ms);
  const powers = new ApplianceTriggers();
  const seen = new Set<string>();
  const deliveries = d.bus.filter(b => b.topic === "/device/changes" && b.to === "userfsm").sort((a, b) => a.received_ms - b.received_ms);
  const signals = deliveries.flatMap(b => {
    const id = b.device_id;
    assert(id && b.observed_ms != null && b.state_source, "Incomplete appliance delivery");
    if (!id.startsWith("tv_") || !b.power || !["twin", "relay", "thinq"].includes(b.state_source)) return [];
    const source = z.enum(["twin", "relay", "thinq"]).parse(b.state_source);
    const initial = !seen.has(id);
    assert(!initial || (source === "twin" && b.received_ms < byIssue[0]!.issued_ms), "Unknown initial appliance state");
    seen.add(id);
    const at = new Date(b.observed_ms).toISOString();
    const x = powers.from({ id, state: { id, online: true, twin: { power: b.power }, matter: {}, updatedAt: at,
      ...(source !== "twin" ? { readback: { source, deviceId: id, at } } : {}) },
      note: { source, kind: "tv", initial, power: { power: b.power, command_id: null, generation: 1 } } });
    return x ? [{ received: b.received_ms, x }] : [];
  });
  let cursor = 0;
  const bounds = timeBounds(d.judgments);
  return d.judgments.map((j, i) => {
    const pub = byIssue[i]!;
    assert.equal(pub.observed_ms, j.observed_ms, "Judgment/receipt order");
    assert(i === 0 || j.seq === d.judgments[i - 1]!.seq + 1, "Missing or unordered judgment");
    const before = cursor;
    while (cursor < signals.length && signals[cursor]!.received <= pub.issued_ms) cursor++;
    return { j, issued: pub.issued_ms, times: bounds[i]!, devices: signals.slice(before, cursor).map(s => s.x) };
  });
}

function recorded(j: Row, t: number): CameraResult {
  return { t, trigger: j.trigger, ...(j.said_states ? { states: j.said_states } : j.said ? { state: j.said } : {}) };
}

const localAnswer = JSON.stringify({ state: [], trigger: NOTHING });
function picker(raw: string, offsetMinutes: number) {
  return new TriggerPicker({ complete: async () => raw }, PICK_LISTS, { lang: "en", offsetMinutes });
}
function recordedAnswer(j: Row) {
  return JSON.stringify({ state: j.said_states ?? (j.said ? [j.said] : []), trigger: j.trigger, evidence: j.evidence });
}

const hash = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

function diffFields(a: Record<string, unknown>, b: Record<string, unknown>) {
  return Object.keys(b).filter(k => !isDeepStrictEqual(a[k], b[k]));
}
function archived(j: Row) {
  return { happened: j.happened, state: j.state, timer_end_ms: j.timer_end_ms ?? null,
    ...(j.activities ? { activities: j.activities } : {}), ...(j.timer_ends ? { timer_ends: j.timer_ends } : {}) };
}

async function evaluate(dir: string, input: Opening | null, cache: string | undefined, offsetMinutes: number, captureDir?: string) {
  const selection = input && openingRule(input, offsetMinutes);
  const eligible = selection ? input : null;
  const bytes = readFileSync(join(dir, "evidence.json"));
  const d = take.parse(JSON.parse(bytes.toString("utf8")));
  assert.equal(d.before, d.after, "Mid-take FSM changes need activation receipts");
  const versions = d.versions.filter(v => v.version === d.before);
  assert.equal(versions.length, 1, "Unknown FSM version");
  const fsm = versions[0]!.fsm;
  const steps = timeline(d);
  const first = d.judgments[0]!;
  const entries = eligible ? cacheEntries(cache, d.sha, eligible.offsetMs) : [];
  const api = captureDir ? await captureApi(captureDir) : null;
  const historical = api && eligible ? await captureOpening(api, entries, eligible, offsetMinutes, fsm) : null;
  const opening = await (async () => {
    if (!eligible) return null;
    assert.equal(first.observed_ms, eligible.at, "First photo is not the first judged request");
    assert.equal(eligible.ref, "sha256:" + d.sha);
    let key = "";
    const baselinePicker = new TriggerPicker({ complete: async (messages, generation, role) => {
      key = judgmentKey(messages, { atMs: eligible.at, offsetMs: eligible.offsetMs }, offsetMinutes, [generation, role]);
      return recordedAnswer(first);
    } }, PICK_LISTS, { lang: "en", offsetMinutes });
    let baseline = await baselinePicker.pick(eligible.text, eligible.at, IDLE, fsm);
    const hits = entries.filter(r => r.key === key);
    assert(hits.length <= 1, "Ambiguous exact request key");
    const match = hits[0];
    const raw = match?.raw ?? historical?.matched?.raw;
    if (raw) baseline = await picker(raw, offsetMinutes).pick(eligible.text, eligible.at, IDLE, fsm);
    const fallback = await picker(localAnswer, offsetMinutes).pick(eligible.text, eligible.at, IDLE, fsm);
    assert.deepEqual(selection, fallback.result, "Direct rule disagrees with production picker on abstention");
    assert(selection);
    return { seq: first.seq, reconstructedKeywordLines: eligible.text, requestKey: key,
      historicalPredictorWaitMs: match?.latencyMs ?? null, baseline: baseline.result, candidate: selection,
      baselineSource: match ? "pinned request raw" : historical?.matched ? "capture request raw" : "recorded post-picker result",
      pickedParity: isDeepStrictEqual(baseline.result, selection),
      baselineMatchesRecord: isDeepStrictEqual({ ...recorded(first, steps[0]!.times[0]), evidence: first.evidence }, baseline.result),
      recordedRejections: first.rejected.length, candidateRejections: 0 };
  })();
  function run(bound: number, gated: boolean) {
    const lane = replay(fsm);
    return steps.map(({ j, devices, times }, i) => {
      for (const x of devices) lane.device(x);
      if (j.sofa_viewing) lane.observeSofa(j.sofa_viewing);
      if (j.trigger === TIMEOUT) return lane.clock(j.observed_ms);
      return lane.camera(i === 0 && opening ? (gated ? opening.candidate : opening.baseline) : recorded(j, times[bound]), j.observed_ms);
    });
  }
  const baseline = run(0, false), candidate = run(0, true);
  const baselineLate = run(1, false), candidateLate = run(1, true);
  const capture = api && historical?.baseline && selection ? (() => {
    const Runner = api.Runner, original = historical.baseline.result;
    assert.deepEqual(selection, historical.candidate.result, "Capture picker disagrees on abstention");
    function captureRun(firstResult: CameraResult) {
      const runner = new Runner(fsm);
      return steps.map(({ j, devices, issued, times }, i) => {
        for (const x of devices) runner.appliance(x);
        const x = i ? recorded(j, times[0]) : firstResult;
        const happened = j.trigger === TIMEOUT ? runner.clock(j.observed_ms) : runner.camera(x, issued);
        return { happened, state: runner.state, timer_end_ms: runner.timerEnd() };
      });
    }
    const base = captureRun(original), gated = captureRun(selection);
    const differences = base.flatMap((b, i) => {
      const j = steps[i].j, fields = diffFields(b, archived(j));
      return fields.length ? [{ seq: j.seq, fields, baseline: b, recorded: archived(j) }] : [];
    });
    const matchesJudgment = isDeepStrictEqual(historical.baseline!.rejected, first.rejected) &&
      opening?.baselineMatchesRecord && isDeepStrictEqual(historical.baseline!.result, opening.baseline);
    return { requestKey: historical.requestKey, exactRelativePromptMatch: true,
      rawReproducesFirstJudgment: matchesJudgment, cachedHistoricalPredictorWaitMs: matchesJudgment ? historical.matched?.latencyMs : null,
      pickedParity: isDeepStrictEqual(historical.candidate.result, historical.baseline!.result),
      candidateMismatchRows: base.filter((b, i) => !isDeepStrictEqual(b, gated[i])).length, baselineVsArchive: differences };
  })() : null;
  const rows = steps.map(({ j, times, devices }, i) => ({
    seq: j.seq, observedMs: j.observed_ms, effectiveMsBounds: times, devices, mode: i === 0 && opening ? "rule" :
      j.trigger === TIMEOUT ? "alarm" : "recorded pick", recorded: archived(j), baseline: baseline[i], candidate: candidate[i],
    baselineVsArchive: diffFields(baseline[i], archived(j)),
    candidateVsBaseline: diffFields(candidate[i], baseline[i]), lateCandidateVsBaseline: diffFields(candidateLate[i], baselineLate[i]),
    endpointSensitivity: !isDeepStrictEqual(baseline[i], baselineLate[i]) || !isDeepStrictEqual(candidate[i], candidateLate[i]),
  }));
  const count = (fn: (r: typeof rows[number]) => boolean) => rows.filter(fn).length;
  return { name: basename(dir), evidenceSha256: hash(bytes), version: d.before, fsmSha256: hash(JSON.stringify(fsm)),
    timers: fsm.states.filter(s => s.timerSec !== undefined).map(s => ({ state: s.id, seconds: s.timerSec })),
    judgments: rows.length, cameras: count(r => r.mode !== "alarm"), alarms: count(r => r.mode === "alarm"),
    bypassed: count(r => r.mode === "rule"), fallback: count(r => r.mode === "recorded pick"),
    missingEffectiveTimestamps: count(r => r.effectiveMsBounds[0] !== r.effectiveMsBounds[1]),
    endpointSensitiveRows: count(r => r.endpointSensitivity),
    historicalMismatchRows: count(r => r.baselineVsArchive.length > 0),
    candidateMismatchRows: count(r => !!(r.candidateVsBaseline.length || r.lateCandidateVsBaseline.length)),
    opening, capture, rows };
}

function benchmark(inputs: Opening[], offsetMinutes: number) {
  if (!inputs.length) return null;
  const calls = 20000, runs = 9;
  function batch() {
    let accepted = 0;
    const start = process.hrtime.bigint(), cpu = process.cpuUsage();
    for (let i = 0; i < calls; i++) if (openingRule(inputs[i % inputs.length], offsetMinutes)) accepted++;
    const used = process.cpuUsage(cpu);
    const wallUs = Number(process.hrtime.bigint() - start) / 1000;
    assert.equal(accepted, calls);
    return { cpuUs: (used.user + used.system) / calls, wallUs: wallUs / calls };
  }
  batch();
  const samples = Array.from({ length: runs }, batch);
  function stats(values: number[]) {
    const sorted = values.sort((a, b) => a - b);
    return { min: sorted[0], median: sorted[Math.floor(runs / 2)], max: sorted.at(-1) };
  }
  return { scope: "in-memory direct camera rule including eligibility, production cameraChanges, evidence and effective time", callsPerBatch: calls, warmupBatches: 1,
    samples, cpuUsPerCall: stats(samples.map(s => s.cpuUs)), wallUsPerCall: stats(samples.map(s => s.wallUs)) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  dotenv.config({ quiet: true });
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    out: { type: "string" }, scope: { type: "string", multiple: true }, "capture-src": { type: "string", multiple: true }, "cache-root": { type: "string" },
    "offset-minutes": { type: "string", default: "540" } } });
  const scopes = values.scope ?? [];
  if (!positionals.length || scopes.length !== positionals.length) throw Error("Usage: node --import tsx scripts/offline-model-bypass.ts --scope SCOPE TAKE_DIR [--scope SCOPE TAKE_DIR ...] [--cache-root DIR] [--capture-src DIR per take] [--offset-minutes 540] [--out FILE]");
  if (values["capture-src"]) assert.equal(values["capture-src"].length, positionals.length, "Supply one capture checkout per take");
  const offset = z.coerce.number().int().min(-840).max(840).parse(values["offset-minutes"]);
  const dirs = positionals.map(p => resolve(p));
  const graph = await openGraph(graphConfig(process.env));
  let openings: (Opening | null)[];
  try { openings = await Promise.all(scopes.map((scope) => readOpening(graph, scope, offset))); }
  finally { await graph.close(); }
  const takes = [];
  for (const [i, dir] of dirs.entries()) takes.push(await evaluate(dir, openings[i] ?? null, values["cache-root"], offset, values["capture-src"]?.[i]));
  const inputs = openings.filter((x): x is Opening => x !== null && openingRule(x, offset) !== null);
  const result = JSON.stringify({ scope: "Fixed recorded requests and alarm publications. Recorded post-picker fallbacks.",
    offsetMinutes: offset, node: process.version, cpu: cpus()[0]?.model, parallelism: availableParallelism(),
    ruleBenchmark: benchmark(inputs, offset), observedEndToEndSpeedup: null, takes }, null, 2);
  if (values.out) writeFileSync(values.out, result + "\n");
  else console.log(result);
}
