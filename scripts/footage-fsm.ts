import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import dotenv from "dotenv";
import { z } from "zod";
import { MANUAL_SPECS, ManualLearning } from "../src/brain/manual/store.js";
import { sourceKey } from "../src/brain/manual/runtime.js";
import { acquireServerLock } from "../src/server/lock.js";
import { graphConfig, MemoryGraph, openGraph, type GraphStore } from "../src/store/graph.js";
import { runtimeScope } from "../src/store/scope.js";
import { readFootageCoverage, readFootageResults, readFootageTimeline } from "./footage-batches.js";
import { footageVisionResultSchema, type FootageVisionResult } from "./footage-vision.js";

type Fact = FootageVisionResult["observations"][number];
const stageSchema = z.enum(["cleanup","reuse","observe"]);
type Stage = z.infer<typeof stageSchema>;
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const storedRows = z.array(z.object({ label:z.string(), key:z.string(), props:z.record(z.string(),z.unknown()) }));
type StoredRows = z.infer<typeof storedRows>;
const rowKey = (row: StoredRows[number]) => JSON.stringify([row.label,row.key]);
const rowBody = (row: StoredRows[number]) => JSON.stringify(Object.entries(row.props).sort(([a],[b])=>a.localeCompare(b)));
const stagedPath = (output: string) => join(output,"manual-learning.json");

async function residentRows(graph: GraphStore, scope: string, home: string, session: string): Promise<StoredRows> {
  const byLabel = await Promise.all(MANUAL_SPECS.map(async ({ label }) =>
    (await graph.load(scope,label)).filter(({ props }) => props.home === home && props.session === session).map(row => ({ label,...row }))));
  return byLabel.flat();
}

/** Includes receipts, aliases and claimed actions so a stale rehearsal cannot overwrite live work. */
function residentDigest(rows: StoredRows) {
  const hash = createHash("sha256");
  const ordered = rows.map(row => [rowKey(row), rowBody(row)].join(" ")).sort();
  for (const row of ordered) hash.update(row + "\n");
  return hash.digest("hex");
}

type SavedBlock = {first:number; last:number; result:unknown};

export function loadFacts(blocks: Iterable<SavedBlock>, pts: number[]) {
  const facts: Fact[] = [];
  const notes: FootageVisionResult["sceneNotes"] = [];
  let next = 0;
  for (const {first,last,result} of blocks) {
    assert.ok(first === next && first <= last && last < pts.length, "분석 구간이 프레임 순서대로 이어져야 합니다.");
    const block = footageVisionResultSchema.parse(result);
    assert.equal(block.verification.disposition.filter(d => d.result === "accepted").length,block.observations.length,
      "독립 영상 검토가 승인한 관찰 수와 다릅니다.");
    const frames = block.sheets.flatMap(sheet => sheet.frames);
    assert.ok(frames[0] <= first && frames.at(-1) === last && frames.every((f,i) => f === frames[0]+i), "모델에 전달된 연속 프레임이 누락되었습니다.");
    const entities = new Map(block.entities.map(e => [e.id,e]));
    for (const row of [...block.observations,...block.sceneNotes]) {
      assert.ok(row.fromFrame >= frames[0] && row.fromFrame <= row.frame && row.frame >= first && row.frame <= last &&
        pts[row.frame] === row.ptsMs && pts[row.fromFrame] === row.fromPtsMs, "근거 시각과 원본 프레임 인덱스가 다릅니다.");
    }
    for (const fact of block.observations) {
      const target = entities.get(fact.target);
      const actor = fact.actorId ? entities.get(fact.actorId) : undefined;
      assert.ok(target && target.kind !== "person" && target.firstFrame <= fact.frame && target.lastFrame >= fact.fromFrame, "대상 추적 근거가 없습니다.");
      assert.ok(!fact.actorId || actor?.kind === "person", "행동 주체의 추적 근거가 없습니다.");
      assert.ok((fact.actor !== "resident" && fact.actor !== "performer") || actor, "사람의 행동에 식별자가 필요합니다.");
    }
    facts.push(...block.observations);
    notes.push(...block.sceneNotes);
    next = last+1;
  }
  assert.equal(next,pts.length,"전체 영상의 모델 응답이 필요합니다.");
  return {facts:facts.sort((a,b) => a.frame-b.frame),notes};
}

const moved = (f: Fact) => f.signal === "cup_carried" || f.signal === "cup_carried_by_resident";
export function findCupChain(facts: Fact[], stage: Exclude<Stage,"observe">): Fact[] {
  for (const drink of facts) {
    if (drink.signal !== "drinking" || drink.confidence !== "clear" || drink.actor !== "resident" || !drink.actorId) continue;
    let middle: Fact | undefined;
    for (const f of facts) {
      if (f.target !== drink.target || f.frame <= drink.frame) continue;
      const same = f.actor === "resident" && f.actorId === drink.actorId && f.confidence === "clear";
      if (middle && f.frame > middle.frame && same && f.signal === (stage === "cleanup" ? "cup_in_sink" : "cup_reused")) return [drink,middle,f];
      if (f.signal === "cup_in_sink" || f.signal === "cup_reused" || (f.signal === "drinking" && !same)) break;
      if (moved(f) && (!same || stage === "reuse" && middle)) break;
      if (stage === "cleanup" && f.signal === "cup_left") middle=undefined;
      if (same && (stage === "cleanup" ? moved(f) : f.signal === "cup_left")) middle ??= f;
    }
  }
  return [];
}

type ResidentGraph = { graph:GraphStore; scope:string };
type Options = ResidentGraph & { analysis:string; episodes?:string; sequence?:string; output:string; session:string; home:string; stage:Stage; expectedFsm:number };

export function loadFootageAnalysis(analysis:string) {
  const coverage = readFootageCoverage(analysis);
  assert.ok(coverage.complete && coverage.frames > 0 && coverage.covered === coverage.frames, "원본 전체의 해석이 아직 끝나지 않았습니다.");
  assert.match(coverage.profile,/^footage-vision-reviewed-[0-9a-f]{64}$/);
  const digest = sha.parse(coverage.sourceRef.replace(/^sha256:/,""));
  assert.equal(digest,coverage.mediaSha256,"원본 파일 SHA와 다른 영상은 별도 원본·재생 시각 매핑이 필요합니다.");
  const pts = Array.from(readFootageTimeline(analysis), (f,i) => {
    assert.equal(f.index,i); assert.ok(Number.isFinite(f.ptsMs)); return f.ptsMs;
  });
  assert.equal(pts.length,coverage.frames);
  assert.ok(pts.every((v,i) => !i || v >= pts[i-1]), "원본 표시 시각이 역행합니다.");
  return {coverage,digest,pts,...loadFacts(readFootageResults(analysis),pts)};
}

export async function stageFootage(opts: Options) {
  const {analysis,session,home,stage,expectedFsm} = opts;
  assert.ok(stage === "observe" || expectedFsm === (stage === "cleanup" ? 1 : 2), "학습 단계의 시작 판본이 다릅니다.");
  const {coverage,digest,pts,facts:reviewedFacts,notes} = loadFootageAnalysis(analysis);
  assert.ok(!(opts.sequence && opts.episodes),"독립적으로 검증한 영상 근거 하나를 선택하세요.");
  const episodeAnalysis=opts.sequence ? (await import("./footage-sequence.js")).readFootageSequence(analysis,opts.sequence) :
    opts.episodes ? (await import("./footage-episodes.js")).readFootageEpisodes(analysis,opts.episodes) : undefined;
  const episodeFacts = episodeAnalysis?.episodes.flatMap(e=>e.observations) ?? [];
  const origins=new Map<Fact,string>(episodeFacts.map(f=>[f,episodeAnalysis!.coverage.profile]));
  // Cup identity belongs to one image-review pass. Keep independent TV observations for display.
  const facts:Fact[]=episodeAnalysis ? [...reviewedFacts.filter(f=>!f.signal.startsWith("cup_")&&f.signal!=="drinking"),
    ...episodeFacts].sort((a,b)=>a.frame-b.frame) : reviewedFacts;
  let chain:Fact[]=[],episodeId:string|undefined;
  if (stage !== "observe") {
    if (episodeAnalysis) {
      for (const episode of episodeAnalysis.episodes) {
        chain=findCupChain(episode.observations,stage);
        if (chain.length) { episodeId=episode.id; break; }
      }
    } else chain=findCupChain(facts,stage);
  }
  const output = resolve(opts.output);
  assert.ok(!existsSync(output), "이미 있는 출력입니다. 기존 report.json을 사용하거나 새 출력 폴더를 지정하세요.");
  mkdirSync(dirname(output),{recursive:true});
  const temp = mkdtempSync(join(dirname(output),basename(output)+".staging-"));
  try {
    const { scope } = opts;
    const base = await residentRows(opts.graph,scope,home,session);
    const versionLabel = MANUAL_SPECS.find(spec => spec.table === "manual_versions")?.label;
    assert.ok(base.some(row => row.label === versionLabel),"지정한 집과 사용자의 기존 세션이 없습니다.");
    const baseDigest = residentDigest(base);
    const rehearsal = new MemoryGraph();
    await rehearsal.save(scope,base);
    const store = await ManualLearning.load(rehearsal,scope,session,home);
    const ref = "sha256:"+digest;
    const scene = "offline:"+digest+":"+(episodeAnalysis?.coverage.profile??coverage.profile);
    try {
      const before = store.snapshot();
      assert.equal(before.versions.fsm,expectedFsm,"같은 세션의 현재 판본을 확인하세요.");
      assert.ok(!before.entries.some(e => e.replayBoundary?.evidence.ref === ref),"이미 가져온 원본 영상입니다.");
      // Map presentation time to the monotone resident journal clock without charging inference time to the action.
      const offset = (frame:number) => Math.round(pts[frame]-pts[0]);
      const lastFrame = pts.length-1;
      const at = Math.max(Date.now()-offset(lastFrame), 1+before.entries.reduce((n,e) => Math.max(n,e.atMs),0));
      const boundary = (edge:"first"|"last", frame:number) => store.replayBoundary({edge,frame,scene,
        evidence:{medium:"video",ref,offsetMs:offset(frame)}},at+offset(frame));
      const first = boundary("first",0);
      const eventSeqs = new Map<Fact,number>();
      const events = facts.map(f => {
        if (f.confidence !== "clear") return {...f, seq:null};
        const observation = {atMs:at+offset(f.frame), scene, target:"footage:"+digest+":"+f.target,
          actor:f.actor, signal:f.signal, evidence:{ref,offsetMs:offset(f.frame),medium:"video" as const,
            footage:{fromFrame:f.fromFrame,frame:f.frame,fromPtsMs:f.fromPtsMs,ptsMs:f.ptsMs,actorId:f.actorId,detail:f.evidence,profile:origins.get(f)??coverage.profile}}};
        const e = store.observe(observation,false);
        assert.ok(e.seq > first.seq && e.observation?.scene === scene && !e.live && !e.videoRun && !e.receipt, "다른 실행 기록이 섞였습니다.");
        eventSeqs.set(f,e.seq);
        return {...f,seq:e.seq,sourceKey:sourceKey(observation),decision:e.runtime.decision?.action};
      });
      const timer = store.latest().runtime.timer;
      if (timer && timer.dueMs <= at+offset(lastFrame)) {
        const start = store.snapshot().entries.find(e => e.seq > first.seq && e.observation && sourceKey(e.observation) === timer.id);
        if (start?.observation?.scene === scene) store.observe({signal:"timeout",atMs:timer.dueMs,actor:"agent",target:timer.target,
          scene,timerId:timer.id,evidence:{medium:"clock",ref:timer.id,offsetMs:timer.dueMs}},false);
      }
      let reflected;
      if (chain.length) {
        const allowed = new Set(chain.map(f => eventSeqs.get(f)!));
        assert.equal(allowed.size,3,"분리된 세 행동의 근거가 필요합니다.");
        reflected=store.reflect("offline:"+digest+":"+stage,store.cursor,at+offset(lastFrame),allowed);
        assert.ok(reflected.reflection && reflected.reflection.reviewedEvidence.length === 3);
        assert.ok(reflected.reflection.reviewedEvidence.every(key => reflected!.reflection!.evidence.includes(key)));
      }
      const last=boundary("last",lastFrame);
      const after=last.versions;
      const status = stage === "observe" ? "observed" : !chain.length ? "needs-evidence" :
        after.fsm === expectedFsm+1 ? "advanced" : "no-advance";
      await store.flush();
      const staged = await residentRows(rehearsal,scope,home,session);
      const stagedDigest = residentDigest(staged);
      writeFileSync(stagedPath(temp),JSON.stringify(staged)+"\n");
      const report = {status,stage,session,home,scope,baseDigest,stagedDigest,before:before.versions,after,baseSeq:before.seq,endSeq:last.seq,
        coverage,analysis:resolve(analysis),episodeEvidence:episodeAnalysis && {method:opts.sequence?"whole_take":"window_episode",
          directory:resolve((opts.sequence??opts.episodes)!),coverage:episodeAnalysis.coverage,selectedEpisode:episodeId??null},
        chain:chain.map(f => ({...f,seq:eventSeqs.get(f)})),events,sceneNotes:notes,
        reflection:reflected?.reflection ?? null,commandReceipts:[],replay:{film:"?film="+digest,firstSeq:first.seq,lastSeq:last.seq,
          firstFrame:0,lastFrame,firstPtsMs:pts[0],lastPtsMs:pts[lastFrame],lastOffsetMs:offset(lastFrame)}};
      writeFileSync(join(temp,"report.json"),JSON.stringify(report,null,2)+"\n");
    } finally { await store.close(); }
    renameSync(temp,output);
  } catch (e) {
    // Only the temporary directory created by this invocation can be removed.
    rmSync(temp,{recursive:true,force:true});
    throw e;
  }
  return join(output,"report.json");
}

const cursor = z.number().int().nonnegative();
const versions = z.object({fsm:cursor,policy:cursor});
const reportHeader = z.object({status:z.enum(["advanced","observed","needs-evidence","no-advance"]),stage:stageSchema,
  session:z.string(),home:z.string(),scope:z.string(),baseDigest:sha,stagedDigest:sha,before:versions,after:versions,baseSeq:cursor,endSeq:cursor,
  chain:z.array(z.object({signal:z.string(),target:z.string(),actorId:z.string(),frame:cursor,ptsMs:z.number(),seq:cursor,evidence:z.string()})),
  coverage:z.object({sourceRef:z.string(),mediaSha256:sha,frames:cursor,covered:cursor,complete:z.boolean(),profile:z.string()}),
  replay:z.object({film:z.string(),firstSeq:cursor,lastSeq:cursor,firstFrame:cursor,lastFrame:cursor,
    firstPtsMs:z.number(),lastPtsMs:z.number(),lastOffsetMs:cursor})});

export function readFootageReport(output:string) {
  const report = reportHeader.parse(JSON.parse(readFileSync(join(output,"report.json"),"utf8")));
  assert.ok(report.replay.film === "?film="+report.coverage.mediaSha256 && report.coverage.complete &&
    report.coverage.covered === report.coverage.frames && report.replay.firstFrame === 0 &&
    report.replay.lastFrame+1 === report.coverage.frames && report.endSeq === report.replay.lastSeq &&
    report.replay.lastOffsetMs === Math.round(report.replay.lastPtsMs-report.replay.firstPtsMs));
  return report;
}

/** Commit the already verified suffix once, preserving all other resident scopes and real dispatch tables. */
export async function applyStagedFootage(output:string,{graph,scope}:ResidentGraph) {
  const report = readFootageReport(output);
  assert.ok(report.status === "advanced" || report.status === "observed","증거가 부족하거나 학습이 검증되지 않은 복사본입니다.");
  assert.equal(scope,report.scope,"검증한 Neo4j scope가 다릅니다.");
  const staged = storedRows.parse(JSON.parse(readFileSync(stagedPath(output),"utf8")));
  assert.equal(residentDigest(staged),report.stagedDigest,"검증 이후 복사본이 달라졌습니다.");
  const current = await residentRows(graph,scope,report.home,report.session);
  const live = new Map(current.map(row => [rowKey(row),rowBody(row)]));
  if (staged.every(row => live.get(rowKey(row)) === rowBody(row))) return "already-applied";
  assert.equal(residentDigest(current),report.baseDigest,"검증 이후 실제 세션이 바뀌었습니다. 새 복사본에서 다시 검증하세요.");
  const proposed = new Map(staged.map(row => [rowKey(row),rowBody(row)]));
  const suffix = staged.filter(row => !live.has(rowKey(row)));
  const labels = new Set(MANUAL_SPECS.filter(spec => spec.table === "manual_entries" || spec.table === "manual_versions").map(spec => spec.label));
  assert.ok(proposed.size === staged.length && current.every(row => proposed.get(rowKey(row)) === rowBody(row)) &&
    suffix.every(row => labels.has(row.label) && row.props.home === report.home && row.props.session === report.session &&
      row.key.startsWith(JSON.stringify([report.home,report.session]).slice(0,-1)+",")),
    "검증된 변경에 실제 장치 요청 또는 다른 변경이 포함되어 있습니다.");
  await graph.save(scope,suffix);
  return "applied";
}

async function main() {
  dotenv.config({quiet:true});
  const {values:v}=parseArgs({options:{analysis:{type:"string"},episodes:{type:"string"},sequence:{type:"string"},runtime:{type:"string"},output:{type:"string"},
    session:{type:"string"},home:{type:"string"},stage:{type:"string"},"expected-fsm":{type:"string"},apply:{type:"boolean"}}});
  assert.ok(v.output && v.runtime,"--output과 --runtime이 필요합니다.");
  const lock = acquireServerLock(v.runtime);
  try {
    const graph = await openGraph(graphConfig(process.env));
    try {
      if (v.apply) {
        const report = readFootageReport(v.output);
        console.log(await applyStagedFootage(v.output,{graph,scope:runtimeScope(v.runtime,report.session)}));
        return;
      }
      assert.ok(v.analysis && v.session && v.home && v["expected-fsm"]?.match(/^\d+$/),"--analysis, --session, --home, --stage, --expected-fsm을 지정하세요.");
      console.log(await stageFootage({analysis:v.analysis,episodes:v.episodes,sequence:v.sequence,output:v.output,graph,
        scope:runtimeScope(v.runtime,v.session),session:v.session,home:v.home,stage:stageSchema.parse(v.stage),expectedFsm:Number(v["expected-fsm"])}));
    } finally { await graph.close(); }
  } finally { lock.release(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(e); process.exitCode=1; });
}
