import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash,randomUUID} from "node:crypto";
import {createReadStream,existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {parseArgs} from "node:util";
import sharp from "sharp";
import {DatabaseSync} from "node:sqlite";
import {z} from "zod";
import {loadEndpoints,vlmTimeoutMs} from "../src/infer/endpoints.js";
import {VlmClient} from "../src/infer/vlm.js";
import {readFootageCoverage,readFootageResults,readFootageTimeline} from "./footage-batches.js";
import {packFrames,footageVisionResultSchema,type FootageVisionResult} from "./footage-vision.js";

const integer=z.number().int().nonnegative(), word=z.string().trim().min(1), digest=z.string().regex(/^[0-9a-f]{64}$/);
const span=z.object({first:integer,focus:integer,last:integer,description:word});
const nomination=z.object({chronology:word,spans:z.array(span).max(12)});
const actions=["drink","carry","release_sink","leave_cup","resume_drink","return_and_pour"] as const;
const cues={
  drink:["cup_near_face","rim_touches_mouth","sustained_contact_or_withdrawal"],
  carry:["person_holds_cup","cup_and_hand_translate_relative_to_scene","same_cup_still_carried"],
  release_sink:["person_still_supports_cup","vessel_reaches_support_in_basin","hand_withdraws_vessel_stays_in_basin"],
  leave_cup:["cup_supported_on_table","person_moves_away_without_cup","cup_remains_after_departure"],
  resume_drink:["person_returns_to_cup","rim_touches_mouth","sustained_contact_or_withdrawal"],
  return_and_pour:["person_returns_to_cup","visible_liquid_stream_enters_same_cup","stream_stops_same_receiving_cup_remains"],
} as const;
const cue=z.enum(["unclear",...cues.drink,...cues.carry,...cues.release_sink,...cues.leave_cup,...cues.resume_drink,...cues.return_and_pour]);
const sight=z.object({frame:integer,cue,detail:word});
const action=z.object({action:z.enum(actions),role:z.enum(["resident","performer","unknown"]),clear:z.boolean(),
  before:sight,contact:sight,after:sight});
const bridge=z.object({fromEvent:integer,toEvent:integer,path:z.enum(["continuous_same_pair","reidentified_same_pair","unresolved"]),
  alternative:z.enum(["none_plausible","competing_or_unknown"]),frames:z.array(integer),personEvidence:word,cupEvidence:word});
const verdict=z.object({episodes:z.array(z.object({personKey:word,cupKey:word,events:z.array(action),links:z.array(bridge)})),uncertainties:z.array(word)});
type Nomination=z.infer<typeof nomination>;type Verdict=z.infer<typeof verdict>;
type Fact=FootageVisionResult["observations"][number];
const sha=(bytes:Buffer|string)=>createHash("sha256").update(bytes).digest("hex");
const sheet=z.object({frames:z.array(integer).min(1),hash:digest,caption:word});
const receipt=z.object({model:word,attempts:z.number().int().positive(),costUsd:z.number().nonnegative()});
const source=z.object({sha:digest,profile:word,frames:integer,notesHash:digest,model:word,settings:digest});
const firstRecord=z.object({source,sheets:z.array(sheet).min(1),notes:z.array(z.object({fromFrame:integer,frame:integer,evidence:word})),
  prompt:word,texts:z.array(word),reply:nomination,receipt});
const finalRecord=z.object({schemaVersion:z.literal(2).optional(),source,firstDigest:digest,sheets:z.array(sheet).min(1),prompt:word,texts:z.array(word),reply:verdict,receipt});
const firstPrompt=`Review the complete chronological overview of a silent source video. Every picture is an original frame with its F number and presentation time. A contact sheet reads row by row. The accompanying timestamped descriptions are fallible predictions from a different process: they may confuse cabinets for TVs or holding for carrying. Use them to find where to inspect, never as visual evidence. Give a neutral chronology of what can be seen. Nominate short spans worth looking at in detail: movements of people and vessels, actions, changes in support, occlusions and possible alternate vessels. A stationary object is not being carried just because a hand touches it. Include candidate changes even if ambiguous, and return no spans if none are relevant. For each give start, most informative frame and end in source-frame numbers. Include only evidence-driven candidates. No prescribed outcome or identity labels.`;
const secondPrompt=`Inspect this silent take independently using only the original numbered images provided in chronological order. Wide chronological anchors and denser neighborhoods are combined. The earlier model's conclusions and role labels are not supplied. Group events only for a visually connected person and physical drinking vessel. Identify visible people/vessels yourself with short source-local keys. A continuous shot with one distinguishable cup and connected person/hand/cup motion can establish identity; a face, logo or matching pixel boxes at every moment are unnecessary. When someone exits/reenters, compare actual intervening unchanged placement, movement, landmarks and plausible competing people/cups. If identity or substitution is uncertain, report unresolved or separate groups. Do not infer role, ownership, an off-camera move or an action from the scenario. Resident means visible subject of their own use/put-away; another visibly acting person is a performer. Unknown is valid.
For each event identify three chronological source frames before, during and after, with a literal visual cue and concrete image detail for each. Drink requires visible cup-to-mouth contact. Carry requires displacement of the held cup with the person relative to the room. Release requires hand-held approach, contact/support in the sink, then withdrawing hand with that vessel left in the basin; a reaching hand or a cup already resting there does not establish this. Leaving requires the cup to remain supported as its user moves away. Resumed drinking requires that user to return and drink again. Use unclear for unsupported cues, and clear=false or no event for ambiguity. For every claimed connection between adjacent events, return their zero-based indices plus ordered supplied source frames spanning both, explaining continuity of both individual and vessel and any alternative. Do not select another person's action to complete a chain. Write concrete descriptions in Korean. Every cited frame must be present in these images; do not infer between cuts.`;

/** Even sampling is used for orientation only. The existing all-frame checkpoint owns coverage. */
function evenly(first:number,last:number,count:number) {
  if(last-first+1<=count) return Array.from({length:last-first+1},(_,i)=>first+i);
  return Array.from({length:count},(_,i)=>Math.round(first+(last-first)*i/(count-1)));
}
export const overviewFrames=(total:number)=>evenly(0,total-1,96);
export function detailFrames(pts:number[],proposal:Nomination) {
  // A full proposal list can omit late changes: retain a chronological baseline throughout the take.
  const count=Math.min(256,Math.max(48,Math.ceil((pts.at(-1)!-pts[0])/333)+1));
  const chosen=new Set(evenly(0,pts.length-1,count));
  for(const s of proposal.spans) {
    assert.ok(s.first<=s.focus && s.focus<=s.last && s.last<pts.length,"모델이 원본 범위를 벗어난 구간을 지정했습니다.");
    let left=s.first,right=s.last;
    while(left>0 && pts[s.first]-pts[left-1]<=650) left--;
    while(right+1<pts.length && pts[right+1]-pts[s.last]<=650) right++;
    for(const f of [...evenly(left,right,24),s.first,s.focus,s.last,...evenly(Math.max(left,s.focus-5),Math.min(right,s.focus+5),11)])chosen.add(f);
  }
  return [...chosen].sort((a,b)=>a-b);
}

export function sequenceEpisodes(reply:Verdict, shown:readonly number[], pts:readonly number[], spans:Nomination["spans"], schemaVersion:1|2=2) {
  const seen=new Set(shown),out:{id:string;observations:Fact[]}[]=[];
  const signal={drink:"drinking",carry:"cup_carried",release_sink:"cup_in_sink",leave_cup:"cup_left",resume_drink:"cup_reused",return_and_pour:"cup_reused"} as const;
  for(const [gi,group] of reply.episodes.entries()) {
    let part:typeof out[number]|undefined;
    for(const [ei,e] of group.events.entries()) {
      assert.ok(e.action!=="return_and_pour" || schemaVersion===2,"기존 판독에는 새 따르기 동작을 추가할 수 없습니다.");
      const sights=[e.before,e.contact,e.after];
      const nearNomination=spans.some(s=>pts[e.contact.frame]>=pts[s.first]-650 && pts[e.contact.frame]<=pts[s.last]+650);
      const seenLocally=spans.length>0 && pts[e.contact.frame]-pts[e.before.frame]<=1000 && pts[e.after.frame]-pts[e.contact.frame]<=1000;
      const local=nearNomination || seenLocally;
      if(!local || !e.clear || !sights.every(s=>seen.has(s.frame)) || e.before.frame>=e.contact.frame || e.contact.frame>=e.after.frame) {
        part=undefined;
        continue;
      }
      const prior=group.events[ei-1];
      const linked=prior && prior.role===e.role && group.links.some(l=>l.fromEvent===ei-1 && l.toEvent===ei && l.path!=="unresolved" && l.alternative==="none_plausible"
        && l.frames.length>=2 && l.frames.every((f,k)=>seen.has(f) && (!k||f>l.frames[k-1]))
        && l.frames.some(f=>f>=prior.before.frame&&f<=prior.after.frame) && l.frames.some(f=>f>=e.before.frame&&f<=e.after.frame)
        && e.contact.frame>prior.contact.frame);
      if(!part || !linked) {part={id:"sequence-"+gi+"-"+ei,observations:[]};out.push(part);}
      // A cup may start a carry on its support before the hand lifts and transports it.
      // Accept displacement only when the held cup demonstrably moves and remains with the carrier.
      const clear=sights.every((s,k)=>s.cue===cues[e.action][k] || (k===0 && e.action==="carry" && s.cue==="cup_supported_on_table"));
      if(!clear) {
        // The hand may simply set the cup on a table. Preserve the directly seen support and
        // the separately checked identity bridge, without claiming a departure or renewed use.
        const resting=e.action==="leave_cup" && e.before.cue==="person_still_supports_cup"
          && e.contact.cue==="cup_supported_on_table" && e.after.cue==="person_moves_away_without_cup" ? e.contact : undefined;
        if(resting) part.observations.push({signal:"cup_on_table",actor:"unknown",actorId:null,target:part.id+":"+group.cupKey,
          confidence:"clear",fromFrame:resting.frame,fromPtsMs:pts[resting.frame],frame:resting.frame,ptsMs:pts[resting.frame],
          evidence:"F"+resting.frame+" "+resting.detail});
        else part=undefined;
        continue;
      }
      const endpoint=e.after;
      const priorCup=part.observations.at(-1);
      const sameResidentAfterLeaving=e.role==="resident" && priorCup?.signal==="cup_left" && priorCup.actor==="resident" &&
        part.observations.some(o=>o.signal==="drinking"&&o.actor==="resident");
      if(e.action==="return_and_pour" && !sameResidentAfterLeaving) {part=undefined;continue;}
      const returned=e.action==="drink" && sameResidentAfterLeaving;
      part.observations.push({signal:returned?"cup_reused":e.action==="carry"&&e.role==="resident"?"cup_carried_by_resident":signal[e.action],
        actor:e.role,actorId:part.id+":"+group.personKey,target:part.id+":"+group.cupKey,confidence:"clear",
        fromFrame:e.before.frame,fromPtsMs:pts[e.before.frame],frame:endpoint.frame,ptsMs:pts[endpoint.frame],
        evidence:sights.map(s=>"F"+s.frame+" "+s.detail).join(" → ")});
    }
  }
  return out.filter(part=>part.observations.length>0);
}

function reviewedInput(dir:string) {
  const coverage=readFootageCoverage(dir);
  assert.ok(coverage.complete && coverage.covered===coverage.frames && coverage.frames>0 && coverage.profile.startsWith("footage-vision-reviewed-")
    && coverage.sourceRef.replace(/^sha256:/,"")===coverage.mediaSha256,"완료된 원본 전체 프레임 검토가 필요합니다.");
  const pts=Array.from(readFootageTimeline(dir),(f,i)=>{assert.equal(f.index,i);return f.ptsMs;});
  assert.equal(pts.length,coverage.frames);
  let next=0;
  const notes=Array.from(readFootageResults(dir)).flatMap(b=>{
    assert.equal(b.first,next);const r=footageVisionResultSchema.parse(b.result);
    const supplied=r.sheets.flatMap(s=>s.frames);
    assert.ok(supplied[0]<=b.first && supplied.at(-1)===b.last && supplied.every((n,i)=>n===supplied[0]+i));
    next=b.last+1;
    return r.proposal.sceneNotes.map(({fromFrame,frame,evidence})=>({fromFrame,frame,evidence}));
  }).sort((a,b)=>a.frame-b.frame);
  assert.equal(next,pts.length);
  for(const n of notes)assert.ok(n.fromFrame<=n.frame&&n.frame<pts.length);
  return {coverage,pts,notes,notesHash:sha(JSON.stringify(notes))};
}
const imgName=(phase:string,i:number)=>phase+"-"+String(i).padStart(3,"0")+".jpg";
export function selectFrameExpression(ids:readonly number[]) {
  assert.ok(ids.length>0 && ids.every((id,i)=>Number.isSafeInteger(id) && id>=0 && (!i || ids[i-1]<id)));
  // FFmpeg's expression parser has a nesting limit. A flat sum of hundreds of eq() terms exceeds it.
  function sum(first:number,end:number):string {
    if(end-first===1) return "eq(n,"+ids[first]+")";
    const mid=first+Math.floor((end-first)/2);
    return "("+sum(first,mid)+"+"+sum(mid,end)+")";
  }
  return sum(0,ids.length);
}
async function makeSheets(file:string,dir:string,phase:string,ids:number[],pts:number[]) {
  const temp=mkdtempSync(join(dir,"decode-"));
  try {
    const select=selectFrameExpression(ids);
    execFileSync("ffmpeg",["-nostdin","-v","error","-xerror","-threads","2","-i",file,"-map","0:v:0",
      "-vf","select='"+select+"',scale=w='min(iw,640)':h=-2,setsar=1","-fps_mode","passthrough","-threads","2","-q:v","2",
      "-start_number","0",join(temp,"%06d.jpg")],{windowsHide:true});
    assert.ok(!existsSync(join(temp,String(ids.length).padStart(6,"0")+".jpg")));
    const frames=[];
    for(const [i,index] of ids.entries()){
      const jpeg=readFileSync(join(temp,String(i).padStart(6,"0")+".jpg")),m=await sharp(jpeg).metadata();
      assert.ok(m.width&&m.height);frames.push({index,ptsMs:pts[index],width:m.width,height:m.height,jpeg});
    }
    const sheets=await packFrames({first:ids[0],last:ids.at(-1)!,frames});
    return sheets.map((s,i)=>{writeFileSync(join(dir,imgName(phase,i)),s.jpeg);
      return {frames:s.frames,hash:sha(s.jpeg),caption:s.caption};});
  } finally {rmSync(temp,{recursive:true,force:true});}
}
function images(dir:string,phase:string,sheets:z.infer<typeof sheet>[],expected:number[]) {
  assert.deepEqual(sheets.flatMap(s=>s.frames),expected,"저장한 이미지와 검토할 원본 프레임이 다릅니다.");
  return sheets.map((s,i)=>{const data=readFileSync(join(dir,imgName(phase,i)));assert.equal(sha(data),s.hash);return data;});
}
function save(file:string,body:unknown) {
  const temp=file+"."+randomUUID()+".tmp";writeFileSync(temp,JSON.stringify(body,null,2)+"\n");renameSync(temp,file);
}
function verifyFirst(dir:string,base:ReturnType<typeof reviewedInput>) {
  const a=firstRecord.parse(JSON.parse(readFileSync(join(dir,"overview.json"),"utf8")));
  assert.equal(a.source.sha,base.coverage.mediaSha256);assert.equal(a.source.profile,base.coverage.profile);
  assert.equal(a.source.frames,base.pts.length);assert.equal(a.source.notesHash,base.notesHash);assert.deepEqual(a.notes,base.notes);
  images(dir,"overview",a.sheets,overviewFrames(base.pts.length)); return a;
}
export function readFootageSequence(baseDir:string,dir:string) {
  const base=reviewedInput(baseDir),a=verifyFirst(dir,base),file=join(dir,"sequence.json");
  const b=finalRecord.parse(JSON.parse(readFileSync(file,"utf8")));assert.deepEqual(b.source,a.source);
  assert.equal(b.firstDigest,sha(readFileSync(join(dir,"overview.json"))));
  const shown=detailFrames(base.pts,a.reply);images(dir,"detail",b.sheets,shown);
  for(const g of b.reply.episodes) for(const e of g.events) for(const s of [e.before,e.contact,e.after])assert.ok(shown.includes(s.frame),"원본 사진에 없는 프레임입니다.");
  const anchorFrames=new Set<number>();
  for(const group of b.reply.episodes) {
    for(const event of group.events) for(const sight of [event.before,event.contact,event.after])anchorFrames.add(sight.frame);
    for(const link of group.links) for(const frame of link.frames) if(shown.includes(frame))anchorFrames.add(frame);
  }
  const episodes=sequenceEpisodes(b.reply,shown,base.pts,a.reply.spans,b.schemaVersion??1);
  return {coverage:{...base.coverage,profile:"footage-sequence-"+sha(JSON.stringify([sha(readFileSync(file)),episodes]))},episodes,
    anchorFrames:[...anchorFrames].sort((left,right)=>left-right)};
}
async function request<T>(client:VlmClient,schema:z.ZodType<T>,name:string,prompt:string,texts:string[],pictures:Buffer[],captions:string[]) {
  const r=await client.json({prompt,texts,images:pictures,captions,schema:{name,schema:z.toJSONSchema(schema,{target:"draft-7"})},
    parse:raw=>schema.parse(JSON.parse(raw))});
  if(!r.value)throw Error("장면 판독 응답이 없습니다. "+(r.error??""));
  return {reply:r.value,receipt:{model:r.model,attempts:r.attempts,costUsd:r.costUsd}};
}
const usage="footage-sequence --file <original> --reviewed <complete review> --output <directory> [--model <configured model>] [--effort high]";
async function main() {
  const {values:v}=parseArgs({options:{file:{type:"string"},reviewed:{type:"string"},output:{type:"string"},model:{type:"string"},effort:{type:"string"},help:{type:"boolean"}}});
  if(v.help){console.log(usage);return;}assert.ok(v.file&&v.reviewed&&v.output,usage);
  const base=reviewedInput(v.reviewed),hash=createHash("sha256");
  for await(const bytes of createReadStream(v.file)) hash.update(bytes);
  assert.equal(hash.digest("hex"),base.coverage.mediaSha256);
  const ep=loadEndpoints(process.env).vlm,model=v.model??ep.model;
  const effort=v.effort && z.enum(["none","minimal","low","medium","high","xhigh"]).parse(v.effort);
  const body={max_completion_tokens:12000,...ep.extraBody,...(effort?{reasoning_effort:effort}:{})};
  const client=new VlmClient({...ep,model,extraBody:body},{timeoutMs:vlmTimeoutMs({...process.env,VLM_TIMEOUT_MS:process.env.VLM_TIMEOUT_MS||"240000"})});
  const identity={sha:base.coverage.mediaSha256,profile:base.coverage.profile,frames:base.pts.length,notesHash:base.notesHash,model,
    settings:sha(JSON.stringify([sha(readFileSync(fileURLToPath(import.meta.url))),sha(ep.baseUrl),body]))};
  const dir=resolve(v.output);assert.notEqual(dir,resolve(v.reviewed));mkdirSync(dir,{recursive:true});
  const lock=new DatabaseSync(join(dir,"sequence-writer.sqlite"));
  try {
  lock.exec("BEGIN IMMEDIATE");
  const overview=join(dir,"overview.json"),final=join(dir,"sequence.json");
  if(!existsSync(overview)){
    const ids=overviewFrames(base.pts.length),sheets=await makeSheets(v.file,dir,"overview",ids,base.pts);
    const texts=["Source ordinals F0..F"+(base.pts.length-1)+". Distribute your nomination budget across the whole take. Group nearby motions into one span; inspect the final quarter and last visible change of support before choosing the spans. Fallible chronological notes from the all-frame pass: "+JSON.stringify(base.notes)];
    const outcome=await request(client,nomination,"nominate_spans",firstPrompt,texts,images(dir,"overview",sheets,ids),sheets.map(s=>s.caption));
    detailFrames(base.pts,outcome.reply);save(overview,{source:identity,sheets,notes:base.notes,prompt:firstPrompt,texts,...outcome});
  }
  const a=verifyFirst(dir,base);assert.deepEqual(a.source,identity,"Entrypoint, source or model changed. Use a separate output.");
  if(!existsSync(final)){
    const ids=detailFrames(base.pts,a.reply),sheets=await makeSheets(v.file,dir,"detail",ids,base.pts);
    const texts=["Source ordinals F0..F"+(base.pts.length-1)+". Sparse intervals are context only. For each linked action cite the supplied source F labels."];
    const prompt=secondPrompt+" An additional possible return is return_and_pour: only after the same resident previously drank from this vessel and visibly left it there, verify the same individual returning to the same vessel, a visible liquid stream entering that vessel, and the stream stopping with that same receiving vessel still identifiable. Cite each distinct supplied picture and link both the individual and the receiving vessel across the departure. A bottle tilt, a hand, a full cup, or an obscured stream cannot establish pouring. Keep return-to-drink as its own event when rim-to-mouth contact is visible.";
    const outcome=await request(client,verdict,"adjudicate_visible_actions",prompt,texts,images(dir,"detail",sheets,ids),sheets.map(s=>s.caption));
    for(const g of outcome.reply.episodes) for(const e of g.events) for(const s of [e.before,e.contact,e.after])assert.ok(ids.includes(s.frame),"미제공 원본 프레임");
    save(final,{schemaVersion:2,source:identity,firstDigest:sha(readFileSync(overview)),sheets,prompt,texts,...outcome});
  }
  const result=readFootageSequence(v.reviewed,dir);console.log(JSON.stringify({file:final,source:identity.sha,model,groups:result.episodes.map(e=>e.observations.length)}));
  } finally {lock.close();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e.message);process.exitCode=1;});
