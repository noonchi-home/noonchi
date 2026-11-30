import { expect, it } from "vitest";
import { fetchRetry } from "../src/shared/net.js";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { encodeFramePacket } from "../src/phone/packet.js";
import type { ManualEntry, ManualObservation, ManualSnapshot } from "../src/contract/manual-learning.js";
import type { PhoneCommand } from "../src/contract/phone.js";
import type { StoredNodeDelivery } from "../src/contract/node-delivery.js";
import type { SessionTraceRevision } from "../src/contract/trace.js";
import { assistanceReplay } from "./helpers/assistance-replay.js";
import { LOOK_SIZE, cylinderBox, viewLooking } from "./helpers/camera.js";
import { det } from "./helpers/detectors.js";
import { CUP_SCRIPTS, plannerRespond } from "./helpers/planner.js";
import { openPhone } from "./helpers/ws.js";

it.each(["정리", "확인만", "재생 전환"] as const)("실서버 수동 반성 → 같은 원래 컵에 대한 %s 계획과 실제 폰 안내·응답", async mode => {
  const local = globalThis.fetch;
  const replay = await assistanceReplay({home:"mokryeon_180b",manualSession:"integration",askFirst:false,model:{respond:plannerRespond(CUP_SCRIPTS)}});
  const {server,clock} = replay;
  const phoneUrl = new URL(server.phoneUrls[0]!);
  const commands: PhoneCommand[] = [];
  const phone = await openPhone("ws://" + phoneUrl.host + "/phone/events", {setup:ws=>ws.on("message",(raw, binary)=>{
    if (binary) return;
    const m = JSON.parse(String(raw));
    if (m.type === "command" && m.speak) commands.push(m);
  })});
  const api = async <T = ManualSnapshot>(path = "", body?: unknown): Promise<T> => {
    const res = await fetchRetry(server.url + "/api/manual-learning" + path, body === undefined ? {} : {
      method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body),
    }, {fetchImpl:local});
    if (!res.ok) throw new Error(await res.text());
    return await res.json() as T;
  };
  const snapshot = (): Promise<ManualSnapshot> => api();
  let n = 0;
  const photo = async (drinking: boolean, phase: "unseen" | "empty" | "has_contents" | "sink" = "unseen") => {
    const pos: [number,number,number] = phase === "sink" ? [5.86,.75,.693] : [9.96,.75,3.92];
    const view = phase === "sink" ? viewLooking([5.86,1.5,2.193],pos) : viewLooking([8.46,1.5,3.92],pos);
    const person = drinking ? det("person", .99, cylinderBox(view,[9.23,0,3.92],.15,1.62,LOOK_SIZE)) : null;
    const cupBox = cylinderBox(view,pos,.05,.14,LOOK_SIZE);
    const cup = det("cup", .99, cupBox);
    const at = clock.now() + 850;
    await replay.advance(at);
    const id = "camera-" + ++n;
    const dets = person ? [person,cup] : [cup];
    const cupDet = drinking ? "d2" : "d1";
    await replay.publish("perception","/perception/scene",{kind:"frame", frame:{id,capturedAtMs:at,latestAtMs:at,...LOOK_SIZE,eye:null,view},dets});
    await replay.publish("perception","/perception/scene",{kind:"scene",frame_id:id,observed_ms:at,
      look:{view,...LOOK_SIZE,fresh:true,eye:[view.origin[0],view.origin[2]],person_ids:drinking?["d1"]:[],dets:dets.map((d,i)=>({id:"d"+(i+1),box:d.box}))},
      scene:{scene:"living",summary:"",household:{seats:"clear",dining_food:"unknown",people:drinking?[{id:"d1",attention:"elsewhere"}]:[]},
        objects:[{id:"v1",cls:"cup",det:cupDet,box:{x:cupBox[0]/480,y:cupBox[1]/360,w:cupBox[2]/480,h:cupBox[3]/360}}],
        observations:[{object_id:"v1",state:phase==="sink"?"in_sink":"on_table"},
          ...(phase==="empty" || phase==="has_contents"?[{object_id:"v1",state:"interior_visible"},{object_id:"v1",state:phase}] as const:[]),
          ...(drinking?[{object_id:"d1",state:"drinking"},{object_id:"d1",state:"sitting"}] as const:[])]}});
  };
  try {
    expect((await snapshot()).fsm.states).toEqual([]);
    const sequence = ["drinking","cup_on_table","cup_left","drink_finished","cup_empty","cup_in_sink"] as const;
    for (const [offsetMs,signal] of sequence.entries()) {
      await replay.advance(clock.now()+10);
      await api("/observation",{atMs:clock.now(),signal,scene:"training-fixture",target:"cup_1",actor:"resident",
        evidence:{ref:"test-original",offsetMs,medium:"external"}} satisfies ManualObservation);
    }
    expect((await api<ManualEntry>("/reflect",{expectedSeq:(await snapshot()).seq,requestId:"rehearsal"})).versions).toEqual({fsm:1,policy:0});
    if (mode === "확인만") {
      // These counterexamples already show the contents before departure. Only the waiting rule improves.
      let time = 10;
      for (const [scene, signals] of [
        ["missed", ["drinking","cup_on_table","cup_empty","cup_left","cup_in_sink","cup_missing_on_return"]],
        ["reuse", ["drinking","cup_on_table","cup_empty","cup_left","cup_reused"]],
      ] as const) {
        for (const signal of signals) {
          await replay.advance(clock.now()+10);
          await api("/observation", {atMs:clock.now(),signal,scene,target:"cup_1",
            actor: signal==="cup_in_sink" ? "performer" : "resident", evidence:{ref:scene,offsetMs:++time,medium:"external"}} satisfies ManualObservation);
        }
      }
      const revision = await api<ManualEntry>("/reflect",{expectedSeq:(await snapshot()).seq,requestId:"waiting"});
      expect(revision.versions).toEqual({fsm:2,policy:0});
    }
    expect(await api("?seq=0")).toMatchObject({fsm:{states:[],edges:[]}});
    expect(commands).toEqual([]);
    for (let i=0;i<6;i++) await photo(true);
    let snap = await snapshot();
    const world = () => replay.output("/world/state").at(-1)?.body.view;
    expect(snap.entries.some(e=>e.live && e.observation?.signal==="drinking"), JSON.stringify({world:world()?.person, cups:world()?.objects})).toBe(true);
    for (let i=0;i<14 && commands.length===0;i++) await photo(false);
    snap = await snapshot();
    const debug = () => JSON.stringify({events:snap.entries.map(e=>[e.observation?.signal,e.runtime.decision?.action]),plans:replay.output("/brain/plan").map(e=>e.body.result),logs:replay.output("/act/log").slice(-2).map(e=>e.body)});
    const first = commands.find(c=>c.id.startsWith("plan:manual-"));
    expect(first,debug()).toMatchObject({kind:"go"});
    if (mode === "재생 전환") {
      await writeFile(join(replay.runtimeDir,"fixture.mp4"),"local fixture");
      const recorded = await openPhone("ws://" + phoneUrl.host + "/phone/events?video=fixture.mp4");
      try {
        recorded.send(encodeFramePacket({kind:"engine",width:2,height:2,media:{clip:"fixture.mp4",offsetMs:1}},Buffer.from([255,216,255,217])));
        for (let i=0;i<12 && !(await snapshot()).entries.some(e=>e.receipt?.kind==="execution" && e.receipt.state==="failed");i++) await replay.advance(clock.now()+250);
        phone.send(JSON.stringify({type:"answer",id:first!.id,step:first!.step,choice:"done"}));
        await replay.advance(clock.now()+500);
        const after = await snapshot();
        expect(after.entries.some(e=>e.receipt?.kind==="execution" && e.receipt.state==="failed")).toBe(true);
        expect(after.entries.some(e=>e.receipt?.kind==="phone_response")).toBe(false);
        expect(commands.some(c=>c.kind==="pick" || c.kind==="place" || c.view==="above")).toBe(false);
      } finally { recorded.close(); }
      return;
    }
    phone.send(JSON.stringify({type:"answer",id:first!.id,step:first!.step,choice:"done"}));
    for (let i=0;i<8 && !commands.some(c=>c.view==="above");i++) await photo(false);
    snap = await snapshot();
    expect(commands.find(c=>c.view==="above"),debug()).toMatchObject({id:first!.id,text:expect.stringContaining("위에서")});
    expect(snap.entries.some(e=>e.receipt?.kind==="phone_response" && e.receipt.planId===first!.id)).toBe(true);
    expect(snap.entries.some(e=>e.receipt?.kind==="execution" && e.receipt.state==="done")).toBe(false);
    if (mode === "확인만") {
      for (let i=0;i<10 && !(await snapshot()).entries.some(e=>e.receipt?.kind==="execution" && e.receipt.state==="done");i++) await photo(false,"has_contents");
      const after = await snapshot();
      expect(after.entries.some(e=>e.receipt?.kind==="execution" && e.receipt.state==="done")).toBe(true);
      expect(after.runtime.cup?.pending).toBe(false);
      expect(commands.some(c=>c.kind==="pick" || c.kind==="place" || c.choices.some(choice=>choice.id==="clear"))).toBe(false);
      expect(replay.network).toEqual([]);
      return;
    }
    const issued = (kind: PhoneCommand["kind"], text: string) => commands.find(c=>c.id!==first!.id && c.id.startsWith("plan:manual-") && c.kind===kind && c.text.includes(text));
    const answer = (m: PhoneCommand) => phone.send(JSON.stringify({type:"answer",id:m.id,step:m.step,choice:"done"}));
    const answered=new Set<string>();
    let selectedCarry=false;
    for (let i=0;i<18 && !issued("pick","들어");i++) {
      await photo(false,selectedCarry ? "unseen" : "empty");
      selectedCarry ||= (await snapshot()).entries.some(e=>e.live && e.runtime.decision?.action==="carry_cup");
      const approach=issued("go","");
      if (approach && !answered.has(approach.step)) { answer(approach); answered.add(approach.step); }
    }
    const pick = issued("pick","들어");
    expect(pick,JSON.stringify({commands,world:world()?.objects})).toBeDefined();
    expect(commands.some(c=>c.id===first!.id && (c.kind==="pick" || c.kind==="place"))).toBe(false);
    answer(pick!);
    for (let i=0;i<8 && !issued("go","싱크대");i++) await photo(false,"empty");
    const go = issued("go","싱크대");
    expect(go).toBeDefined();
    expect(go!.id).toBe(pick!.id);
    answer(go!);
    for (let i=0;i<8 && !issued("place","놓아");i++) await photo(false,"empty");
    expect(issued("place","놓아")?.id).toBe(pick!.id);
    const done=(e:ManualEntry)=>e.receipt?.kind==="execution" && e.receipt.planId===pick!.id && e.receipt.state==="done";
    for (let i=0;i<10 && !(await snapshot()).entries.some(done);i++) await photo(false,"sink");
    const entries=(await snapshot()).entries;
    const completed=entries.find(done);
    expect(completed,JSON.stringify({commands,reports:world()?.objects})).toBeDefined();
    const selection=entries.find(e=>e.seq===completed!.receipt!.selection?.seq);
    expect(selection?.runtime.decision?.action).toBe("carry_cup");
    const initialReceipt=entries.find(e=>e.receipt?.planId===first!.id && e.receipt.selection);
    expect(entries.find(e=>e.seq===initialReceipt?.receipt?.selection?.seq)?.runtime.decision?.action).toBe("inspect_cup");
    const inspectionEnd=entries.find(e=>e.receipt?.kind==="execution" && e.receipt.planId===first!.id && ["done","failed"].includes(e.receipt.state));
    const pickReceipt=entries.find(e=>e.receipt?.kind==="phone_command" && e.receipt.planId===pick!.id && e.receipt.step===pick!.step);
    expect(inspectionEnd?.seq).toBeLessThan(pickReceipt!.seq);
    const deliveries: StoredNodeDelivery[] = [];
    const revisions: SessionTraceRevision[] = [];
    for (;;) {
      const {events,trace}=await api<{events:StoredNodeDelivery[];trace:SessionTraceRevision[]}>(
        "/bus?limit=1000&afterId="+(deliveries.at(-1)?.id??0)+"&traceAfterId="+(revisions.at(-1)?.id??0));
      deliveries.push(...events);
      revisions.push(...trace);
      if (events.length<1000 && trace.length<1000) break;
    }
    expect(deliveries.some(e=>e.topic==="/robot/changes" && e.from==="act" && e.robot_state==="run" &&
      e.step?.plan_id===pick!.id)).toBe(true);
    for (const command of commands.filter(c=>c.id===pick!.id && ["go","pick","place"].includes(c.kind??""))) {
      expect(deliveries).toContainEqual(expect.objectContaining({topic:"/phone/command_sent", from:"phone",
        to:"recorder", task_id:command.id, step_id:command.step, caption:command.text}));
    }
    expect(deliveries).toContainEqual(expect.objectContaining({topic:"/phone/progress", from:"phone",
      task_id:pick!.id, step_id:pick!.step}));
    expect(revisions.some(({session,row})=>session==="integration" && row.kind==="EXECUTION" &&
      row.refs.plan_id===pick!.id && row.started_ms!==null && row.ended_ms!==null)).toBe(true);
    expect(replay.network).toEqual([]);
  } finally { phone.close(); await replay.close(); }
}, 45_000);
