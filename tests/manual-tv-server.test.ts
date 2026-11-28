import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BusNode, MemoryBus } from "../src/bus/index.js";
import type { ManualSnapshot } from "../src/contract/manual-learning.js";
import type { StoredNodeDelivery } from "../src/contract/node-delivery.js";
import type { SceneLookInput, SceneObservation } from "../src/contract/observe.js";
import { startServer } from "../src/server/start.js";
import { ndc } from "../src/world/place.js";
import { ScriptedDetector } from "./helpers/detectors.js";
import { cameraAt, center, map } from "./helpers/home-realism.js";

it("실제 서버에서 수동 반성으로 배운 TV 끄기를 한 번 전송하고 독립 센서 확인을 기록한다", async () => {
  const home = "mokryeon_180b";
  const bus = new MemoryBus();
  let boot = "";
  const server = await startServer({
    env:{ HUB:"memory", PORT:"0", HOST:"127.0.0.1", HOME_ID:home, RUNTIME_DIR:mkdtempSync(join(tmpdir(),"manual-tv-")),
      NOONCHI_LEARNING_SESSION:"tv-wire", PHONE_PORT:"0", PHONE_HOST:"127.0.0.1", BRAIN:"1", REFLECT_AT:"off",
      OPENAI_BASE_URL:"http://127.0.0.1:1/v1", VLM_BASE_URL:"http://127.0.0.1:1/v1", PAM_LLM_BASE_URL:"http://127.0.0.1:1/v1" },
    openBus:async (_env, context) => {boot=context.boot; return bus;},
    brain:{detector:new ScriptedDetector(()=>[])}, irPorts:async()=>[], log:()=>{},
  });
  const perception = new BusNode({ name:"perception", epoch:{boot,home:home+"#1"}, bus });
  const api = async <T>(path:string, body?:unknown):Promise<T> => {
    const response = await fetch(server.url+"/api/manual-learning"+path, body === undefined ? undefined :
      {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body)});
    if (!response.ok) throw Error(response.status+" "+await response.text());
    return response.json() as Promise<T>;
  };
  const history = async () => (await api<{events:StoredNodeDelivery[]}>("/bus?limit=1000")).events;
  const snapshot = () => api<ManualSnapshot>("");
  try {
    const tv = server.twin.devices.find(d=>d.kind==="tv")!.id;
    expect((await snapshot()).fsm.states).toEqual([]);
    const demo = ["tv_on","watching","viewer_left","viewing_area_empty","tv_off"] as const;
    for (const [i,signal] of demo.entries()) await api("/observation",{
      atMs:Date.now(), scene:"first", signal, actor:"resident", target:tv, evidence:{ref:"first",offsetMs:i,medium:"external"},
    });
    const first = await snapshot();
    expect(first.fsm.states).toEqual([]);
    expect((await history()).filter(e=>e.topic==="/device/command")).toEqual([]);
    await api("/reflect",{requestId:"user-click",expectedSeq:first.seq});
    expect((await snapshot()).versions.fsm).toBe(1);

    const writes:string[] = [];
    let receive!: (line:string)=>void;
    server.signals.setInfrared({device:tv,port:"memory",codes:{off:"OFF"},offBelow:100,onAbove:500,holdMs:0,
      confirmOnMs:8000,confirmOffMs:8000}, (_port, rx) => {receive=rx; return {send:line=>writes.push(line),close:()=>{}};});
    receive("ready");
    receive("light 800");
    await expect.poll(async () => (await snapshot()).runtime.tv?.power).toBe("on");

    const station=map.stations.find(s=>s.id==="living_standby")!;
    const camera=cameraAt(station.position,station.look_at);
    const seat=center("sofa_watch");
    const projected=ndc(camera,[seat[0],0,seat[1]])!;
    const foot=[(projected[0]+1)*500,(1-projected[1])*500];
    let serial=0;
    const photo=async (watching:boolean) => {
      const id="viewer";
      const look:SceneLookInput={view:camera,width:1000,height:1000,fresh:true, person_ids:watching?[id]:[],
        dets:watching?[{id,box:[foot[0]!-25,foot[1]!-150,50,150]}]:[]};
      const scene:SceneObservation={scene:"living",summary:"test camera",objects:[],household:{seats:"clear",dining_food:"unknown",
        people:watching?[{id,attention:"toward_tv"}]:[]},observations:watching?[{object_id:id,state:"sitting"}]:[]};
      await perception.publish("/perception/scene",{kind:"scene",frame_id:"camera-"+ ++serial,observed_ms:Date.now(),scene,look});
    };
    await photo(true);
    await expect.poll(async () => (await snapshot()).runtime.current).toBe("watching");
    await photo(false);
    // The live vacancy rule requires at least two seconds between distinct captures.
    await new Promise(resolve=>setTimeout(resolve,2100));
    await photo(false);
    await expect.poll(()=>writes).toEqual(["send OFF"]);
    const pending=await history();
    const command=pending.find(e=>e.topic==="/device/command" && e.from==="act" && e.to==="devices")!;
    const decision=(await snapshot()).entries.find(e=>e.live && e.runtime.decision?.action==="turn_off")!.runtime.decision!;
    expect(command).toMatchObject({command_id:decision.id,status:"requested",device_id:tv});
    expect(pending.some(e=>e.topic==="/device/result" && e.command_id===decision.id)).toBe(false);
    receive("sent OFF");
    expect(server.signals.powerStamp(tv)?.power).toBe("on");
    receive("light 0");
    await expect.poll(async () => (await history()).find(e=>e.topic==="/device/result" && e.command_id===decision.id)?.status).toBe("done");
    await photo(false);
    await expect.poll(async () => (await history()).some(e=>e.topic==="/device/changes" && e.command_id===decision.id &&
      e.state_source==="light_sensor" && e.status==="confirmed" && e.power==="off")).toBe(true);
    expect(writes).toEqual(["send OFF"]);
    expect((await history()).filter(e=>e.topic==="/device/command")).toHaveLength(1);
    expect(server.signals.powerStamp(tv)).toMatchObject({power:"off",command_id:decision.id});
  } finally { await perception.stop(); await server.close(); }
},30_000);
