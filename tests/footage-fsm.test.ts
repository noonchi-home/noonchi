import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ManualLearning } from "../src/brain/manual/store.js";
import type { ManualObservation } from "../src/contract/manual-learning.js";
import { MemoryGraph } from "../src/store/graph.js";
import { footageCheckpointPath } from "../scripts/footage-batches.js";
import { applyStagedFootage, findCupChain, stageFootage } from "../scripts/footage-fsm.js";
import type { FootageProposal, FootageVisionResult } from "../scripts/footage-vision.js";
import { filmSegment, sessionTimeline } from "../ui/src/dashboard/manual-timeline.js";

type Fact = FootageVisionResult["observations"][number];
const dirs:string[]=[];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir,{recursive:true,force:true}); });
const digest = "a".repeat(64);
const pts=[11,49,83,114,156];
const fact = (signal:Fact["signal"], frame:number, patch:Partial<Fact>={}):Fact => ({
  signal,frame,fromFrame:frame,ptsMs:pts[frame],fromPtsMs:pts[frame],confidence:"clear",actor:"resident",
  actorId:"person-0-1",target:"cup-0-2",evidence:"fixture frame "+frame,...patch,
});
const cleanup=[fact("drinking",1),fact("cup_carried_by_resident",2),fact("cup_in_sink",3)];
const reuse=[fact("drinking",1),fact("cup_left",2),fact("cup_reused",3)];
function checkpoint(dir:string, ref:string, facts:Fact[], complete:boolean) {
  mkdirSync(dir);
  const source = { kind:"source", numerator:1, denominator:1000, pts, identity:{
    revision:1, width:480, batchSize:5, overlap:0, mediaSha256:ref, sourceRef:ref, profile:"footage-vision-reviewed-"+"e".repeat(64),
  } };
  const proposal:FootageProposal = {model:"fixture-only",attempts:1,costUsd:0,sheets:[{frames:[0,1,2,3,4],sha256:"e".repeat(64)}],
    entities:[{id:"person-0-1",kind:"person",description:"person",firstFrame:0,lastFrame:4,anchors:[0,4],link:null},
      {id:"cup-0-2",kind:"cup",description:"cup",firstFrame:0,lastFrame:4,anchors:[0,4],link:null}],
    observations:facts,history:[],sceneNotes:[{fromFrame:0,frame:4,fromPtsMs:pts[0],ptsMs:pts[4],evidence:"test footage only"}],recentNotes:[]};
  const result:FootageVisionResult = {...proposal,proposal,proposalProfile:null,
    verification:{method:"second_visual_read",model:"fixture-only",attempts:1,costUsd:0,localizations:[],decisions:[],bindings:[],
      disposition:facts.map((_,candidate)=>({candidate,result:"accepted"}))}};
  const blocks = complete ? [{kind:"block", first:0, last:4, result, complete}] : [];
  writeFileSync(footageCheckpointPath(dir),[source,...blocks].map(row => JSON.stringify(row)+"\n").join(""));
}
async function seeded() {
  const dir=mkdtempSync(join(tmpdir(),"footage-fsm-test-")); dirs.push(dir);
  const graph=new MemoryGraph();
  const scope="existing";
  const store=await ManualLearning.load(graph,scope,"one-resident","home");
  try {
    for (const [i,signal] of (["tv_on","watching","tv_off"] as const).entries()) {
      const o:ManualObservation={signal,atMs:i,scene:"tv",target:"screen",actor:signal==="tv_on"?"unknown":"resident",
        evidence:{medium:"video",ref:"sha256:"+"0".repeat(64),offsetMs:i}};
      store.observe(o,false);
    }
    expect(store.reflect("tv",store.cursor,4).versions.fsm).toBe(1);
    store.observe({signal:"cup_in_sink",actor:"resident",target:"old-cup",atMs:9,scene:"old-failed-run",
      evidence:{medium:"video",ref:"sha256:"+digest,offsetMs:120}},false);
  } finally { await store.close(); }
  return {dir, graph, scope};
}
const options={session:"one-resident",home:"home",stage:"cleanup",expectedFsm:1} as const;

it("기존 세션 복사본에 동일인·같은 컵으로 V2와 V3을 연속 적용하고 원본 변경은 명시적으로 한 번만 커밋한다",async()=>{
  const {dir,...target}=await seeded();
  const analysis=join(dir,"analysis"); checkpoint(analysis,digest,cleanup,true);
  const output=join(dir,"stage");
  const report=JSON.parse(readFileSync(await stageFootage({...options,...target,analysis,output}),"utf8"));
  expect(report.status).toBe("advanced");
  expect(report.after.fsm).toBe(2);
  expect(report.reflection.reviewedEvidence).toHaveLength(3);
  expect(report.reflection.evidence.join(" ")).not.toContain("old-cup");
  const stagedGraph=new MemoryGraph();
  await stagedGraph.save(target.scope,JSON.parse(readFileSync(join(output,"manual-learning.json"),"utf8")));
  const staged=await ManualLearning.load(stagedGraph,target.scope,options.session,options.home);
  try {
    const snapshot=staged.snapshot();
    const imported=snapshot.entries.filter(e=>e.seq>report.baseSeq);
    expect(imported.every(e=>!e.live&&!e.videoRun&&!e.receipt)).toBe(true);
    const points=filmSegment(sessionTimeline(snapshot.entries,[]),digest);
    expect(points.at(0)?.seq).toBe(report.replay.firstSeq);
    expect(points.at(0)?.playback?.seconds).toBe(0);
    expect(points.at(-1)?.playback?.seconds).toBe((pts[4]-pts[0])/1000);
    expect(points.every(p=>p.archiveStartSeq===report.replay.firstSeq)).toBe(true);
    expect(imported.filter(e=>e.observation).map(e=>e.observation?.signal)).toEqual(cleanup.map(f=>f.signal));
  } finally { await staged.close(); }
  const real=await ManualLearning.load(target.graph,target.scope,options.session,options.home);
  try { expect(real.latest().versions.fsm).toBe(1); } finally { await real.close(); }
  await expect(applyStagedFootage(output,target)).resolves.toBe("applied");
  await expect(applyStagedFootage(output,target)).resolves.toBe("already-applied");
  const second=join(dir,"second");
  checkpoint(second,"b".repeat(64),reuse,true);
  const reuseReport=JSON.parse(readFileSync(await stageFootage({...options,...target,expectedFsm:2,stage:"reuse",
    analysis:second,output:join(dir,"reuse")}),"utf8"));
  expect(reuseReport.after.fsm).toBe(3);
  expect(reuseReport.chain.map((f:Fact)=>f.signal)).toEqual(reuse.map(f=>f.signal));
});

it("부분 커버리지와 시간 불일치를 거부하고 오래된 장면에서 다음 버전의 증거를 빌리지 않는다",async()=>{
  const {dir,...target}=await seeded();
  const analysis=join(dir,"partial"); checkpoint(analysis,digest,cleanup,false);
  const input={...options,...target,analysis,output:join(dir,"out")};
  await expect(stageFootage(input)).rejects.toThrow("끝나지");
  const malformed=join(dir,"mismatched"); checkpoint(malformed,digest,[{...cleanup[0],ptsMs:99}],true);
  await expect(stageFootage({...input,analysis:malformed})).rejects.toThrow("시각");
  const missing=join(dir,"missing"); checkpoint(missing,digest,cleanup.slice(0,2),true);
  const report=JSON.parse(readFileSync(await stageFootage({...input,analysis:missing}),"utf8"));
  expect(report.status).toBe("needs-evidence"); expect(report.after.fsm).toBe(1);
  expect(report.reflection).toBeNull();
  await expect(applyStagedFootage(input.output,target)).rejects.toThrow();
});

it("사람·컵을 바꿨거나 싱크대에 놓은 사람이 불명확한 장면과 중간에 다른 사람이 옮긴 재사용 사례를 제외한다",()=>{
  for (const patch of [{actorId:"other"},{target:"other"},{actor:"unknown",actorId:null},{confidence:"uncertain"}] as const) {
    expect(findCupChain([...cleanup.slice(0,2),{...cleanup[2],...patch}],"cleanup")).toEqual([]);
  }
  expect(findCupChain([reuse[0],reuse[1],fact("cup_carried",2,{actor:"performer",actorId:"other"}),reuse[2]],"reuse")).toEqual([]);
});

it("복사본을 검증한 뒤 실제 사용자의 장부가 바뀌면 반영하지 않는다",async()=>{
  const {dir,...target}=await seeded();
  const analysis=join(dir,"analysis"); checkpoint(analysis,digest,cleanup,true);
  const output=join(dir,"out");
  await stageFootage({...options,...target,analysis,output});
  const store=await ManualLearning.load(target.graph,target.scope,options.session,options.home);
  try { store.observe({atMs:999,scene:"new",signal:"tv_on",actor:"unknown",target:"screen",
    evidence:{medium:"phone",offsetMs:0,ref:"phone-new"}},true); } finally { await store.close(); }
  await expect(applyStagedFootage(output,target)).rejects.toThrow("실제 세션이 바뀌었습니다");
});
