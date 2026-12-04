// 인식 노드(src/observe/node.ts): 관찰 흐름이 World State를 바로 부르지 않는다.
// World State 입력(YOLO 임시 갈래·VLM 답)은 /perception/scene 하나로 사진 없이 차례대로, 미니맵 모양은 /perception/detections로 낸다.
// 가까이 보기 id는 VLM 합치기 뒤 /world/closer 답으로 받는다(기한이 지나면 timeout, 노드를 끝내면 closed).
import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPhoneServer } from "../src/phone/server.js";
import { encodeFramePacket } from "../src/phone/packet.js";
import { sha256 } from "../src/observe/ring.js";
import { openPhone } from "./helpers/ws.js";
import type { RecordingSceneSource } from "../src/observe/recorded-scenes.js";
import { BusNode, MemoryBus, RETRY_MS, VirtualClock, type Envelope, type TopicName } from "../src/bus/index.js";
import type { Detection } from "../src/contract/observe.js";
import type { VlmClient } from "../src/infer/vlm.js";
import { startPerceptionNode, type WorldPort } from "../src/observe/index.js";
import { ObservationPipeline } from "../src/observe/pipeline.js";
import { settle } from "../src/record/replay.js";
import { WorldState, startWorldNode, type CloserPass } from "../src/world/index.js";
import { LOOK_SIZE, LOOK_VIEW } from "./helpers/camera.js";
import { ScriptedDetector, det as mkDet } from "./helpers/detectors.js";

const EPOCH = { boot: "b1", home: "h#1" };
const jpeg = (i: number) => Buffer.from([0xff, 0xd8, i]);
const head = (at: number) => ({ kind: "engine" as const, width: 480, height: 360, captured_at: at, time_err_ms: 0 });
const cupIn = mkDet("cup", 0.8, [230, 170, 20, 10], 41);
const person = mkDet("person", 0.9, [150, 20, 120, 330], 0);
const pass = (frameId: string, atMs: number, dets: Detection[]): CloserPass => ({ frameId, capturedAtMs: atMs, view: LOOK_VIEW, ...LOOK_SIZE, dets: dets.map((d) => ({ ...d, edge: false })) });
const ws = () => new WorldState({ evidenceStepMs: 1000, surfaces: () => [], floorAt: () => 0, roomAt: () => ({ id: "kitchen", label: "주방" }), devices: () => [] });
const vlm = { model: "v", json: async () => ({ value: { relations: [{ subject: "d1", relation: "inside", object: "sink", place: "kitchen" }] }, costUsd: 0, model: "v", attempts: 1 }) } as unknown as VlmClient;

/** 정한 토픽의 다음 발행 한 번을 실패시키는 통로. */
class FlakyBus extends MemoryBus {
  readonly failing = new Set<TopicName>();
  override async publish<N extends TopicName>(e: Envelope<N>): Promise<void> {
    if (this.failing.delete(e.topic)) throw new Error(`${e.topic} 발행 실패`);
    return super.publish(e);
  }
}

async function rig(o: { clock?: VirtualClock; world?: boolean } = {}) {
  const bus = new FlakyBus({ warn: () => {} });
  const clock = o.clock ?? new VirtualClock(10_000);
  const w = o.world ? await startWorldNode({ bus, epoch: EPOCH, world: ws(), clock, log: () => {} }) : null;
  const perception = await startPerceptionNode({ bus, epoch: EPOCH, clock, log: () => {} });
  const probe = new BusNode({ name: "recorder", bus, epoch: EPOCH, clock, log: () => {} });
  const got: { topic: TopicName; body: any }[] = [];
  for (const t of ["/perception/scene", "/perception/detections"] as const) probe.on(t, (b) => { got.push({ topic: t, body: b }); }, t === "/perception/detections" ? { mode: "all" } : {});
  await probe.prepare();
  const nodes = [...(w ? [w.node] : []), perception.node, probe];
  for (const n of nodes) n.start();
  const flush = () => settle(bus, nodes);
  await flush();
  return { bus, clock, perception, got, flush };
}

describe("인식 노드", () => {
  it("저장한 원본 장면 두 장이 실제 폰 소켓으로 World에 도착한다. 같은 사진도 서로 다른 원본 시각으로 보존한다", async () => {
    const r=await rig({world:true}), dir=mkdtempSync(join(tmpdir(),"scene-phone-fixture-"));
    const clip="a".repeat(64)+".mp4", pixels=Buffer.from([0xff,0xd8,1,0xff,0xd9]);
    writeFileSync(join(dir,clip),"fixture");
    writeFileSync(join(dir,"sources.json"),JSON.stringify([{ref:clip.slice(0,-4),phone:"/phone/?clip="+clip,source:"fixture.mov",durationMs:3000}]));
    const frames=[0,1550].map(offsetMs=>({offsetMs,width:480,height:360,jpeg:pixels.toString("base64")}));
    const recordingScenes:RecordingSceneSource={
      has:name=>name===clip,phoneFrames:()=>JSON.stringify({clip,frames}),
      match:(name,offsetMs,hash)=>name===clip && frames.some(f=>f.offsetMs===offsetMs) && hash===sha256(pixels) ? {
        offsetMs,firstOffsetMs:0,model:"fixture",detection:{width:480,height:360,ms:1,detections:[person,cupIn]},
        graph:{relations:[{subject:"d1",relation:"sitting_on",object:"chair",place:"living_room"},
          {subject:"d1",relation:"holding",object:"d2",place:"living_room"},{subject:"d1",relation:"mouth_on",object:"d2",place:"living_room"}]},
      } : undefined,
    };
    const p=new ObservationPipeline({config:{engineMs:500,vlmMaxInflight:4,vlmTimeoutMs:5000,detectQueueMax:8,keepMs:20000},
      recordingScenes,detector:null,vlm,world:r.perception.port,emit:()=>{}});
    const phone=createPhoneServer({sync:{landmarks:[],walls:[]},onEye:()=>{},log:()=>{},videoDir:dir,recordVideoEvidence:true,
      videoExecution:true,recordingScenes,onEngine:(...args)=>p.onEngine(...args)});
    try {
      const {port}=await phone.listen(0,"127.0.0.1");
      const reply=await fetch("http://127.0.0.1:"+port+"/phone/scene-frames/"+clip);
      expect(reply.status).toBe(200);
      const {frames:packets}=await reply.json() as {frames:typeof frames};
      const client=await openPhone("ws://127.0.0.1:"+port+"/phone/events?video="+clip);
      const start=Date.now()-1600;
      for(const f of packets) client.send(encodeFramePacket({kind:"engine",width:f.width,height:f.height,
        media:{clip,offsetMs:f.offsetMs},captured_at:start+f.offsetMs,time_err_ms:0},Buffer.from(f.jpeg,"base64")));
      await expect.poll(()=>p.status().detected).toBe(2);
      await p.idle(); await r.flush();
      const inputs=r.got.filter(e=>e.topic==="/perception/scene").map(e=>e.body);
      const outcomes=inputs.filter(e=>e.kind==="scene");
      // 저장한 그래프는 실시간 답과 같은 읽기 층을 지난다: 두 장 모두 관계를 그대로 읽고, 마시는 중은 주장하지 않는다
      // (읽기 층은 사람이 하는 일을 정하지 않음, 2026-12-03 슬라이드 v7 · 19a1acd6. 판단 AI가 관계 변화로 Trigger를 고른다)
      for (const o of outcomes) {
        expect(o.scene.relations).toContainEqual({subject:"person",relation:"holding",object:"cup",place:"living_room"});
        expect(o.scene.relations).toContainEqual({subject:"person",relation:"mouth_on",object:"cup",place:"living_room"});
      }
      expect(outcomes.map(e=>e.scene.household?.cup_drinking)).toEqual([null,null]);
      expect(outcomes[1]).toMatchObject({observed_ms:start+1550,from_ms:start});
      expect(outcomes.every(e=>!e.look)).toBe(true);
      const world=r.perception.port.view();
      expect(world?.household_photo).toMatchObject({at_ms:start+1550, image_drinking_cup:null,proof:null});
      expect(world?.objects[0]).toMatchObject({id:"cup_1",position:null,surface:null});
      for(const f of frames) expect(phone.videoRun(phone.cameraInput("boot",start+f.offsetMs).evidence!)).toBeTruthy();
      client.send(encodeFramePacket({kind:"engine",width:480,height:360,media:{clip,offsetMs:1550},captured_at:Date.now(),time_err_ms:0},Buffer.from([0xff,0xd8,99,0xff,0xd9])));
      await expect.poll(()=>p.status().yolo_missing.stale).toBe(1);
      expect(p.status().detected).toBe(2);
      client.close();
    } finally {await phone.close();await p.close();rmSync(dir,{recursive:true,force:true});}
  });
  it("프레임 하나를 /perception/scene에 eye → frame → VLM 답 차례로 사진 없이 내고, 감지 대기열 고리는 집 상태 보기를 읽지 않는다", async () => {
    const r = await rig();
    let views = 0;
    const port: WorldPort = { ...r.perception.port, view: () => { views++; return r.perception.port.view(); } };
    const p = new ObservationPipeline({
      config: { engineMs: 1000, vlmMaxInflight: 4, vlmTimeoutMs: 5000, detectQueueMax: 8, keepMs: 20_000 },
      detector: new ScriptedDetector(() => [cupIn]), vlm, world: port, emit: () => {}, onSeen: (e) => r.perception.seen(e),
    });
    // 폰 눈 사건은 추적 상태·시각 칸이 더 있다: 집 상태로는 눈 자리만 간다
    p.onEngine(jpeg(1), head(1000), { position: [1, 2], height_m: 1.4, yaw_deg: 30, pitch_deg: -10, tracking: "ok", at: "2026-11-18T00:00:01Z" }, null, 1005);
    await p.idle();
    await r.flush();
    const scene = r.got.filter((g) => g.topic === "/perception/scene").map((g) => g.body);
    expect(scene.map((b) => b.kind)).toEqual(["eye", "frame", "scene"]);
    const eye = { position: [1, 2], height_m: 1.4, yaw_deg: 30, pitch_deg: -10 };
    expect(scene[0]).toEqual({ kind: "eye", eye, at_ms: 1000 });
    expect(scene[1]).toMatchObject({ frame: { id: "e1", capturedAtMs: 1000, eye }, dets: [{ label: "cup" }] });
    expect(scene[1].frame.eye).toEqual(eye);
    expect(scene[2]).toMatchObject({ kind: "scene", frame_id: "e1", observed_ms: 1000, scene: { observations: [{ object_id: "d1", state: "in_sink" }],
      relations: [{ subject: "cup", relation: "inside", object: "sink", place: "kitchen" }] } });
    expect(JSON.stringify(r.got)).not.toMatch(/jpeg|sha256/);
    expect(r.got.filter((g) => g.topic === "/perception/detections").map((g) => g.body.frame_id)).toEqual(["e1"]);
    expect(views).toBe(0);
    await p.close();
  });

  it("미니맵 물체 모양은 /perception/detections로 낸다(근거 시각은 촬영 시각)", async () => {
    const r = await rig();
    const mask = { at: [1, 2, 3, 4] as [number, number, number, number], cols: 0, rows: 0, bits: "" };
    r.perception.seen({ type: "seen", at_ms: 1100, frame_id: "e1", captured_at_ms: 1000, frame: { width: 480, height: 360 }, shapes: [{ label: "cup", score: 0.8, mask }] });
    await r.flush();
    expect(r.got.filter((g) => g.topic === "/perception/detections").map((g) => g.body)).toEqual([{ observed_ms: 1000, frame_id: "e1", frame: { width: 480, height: 360 }, shapes: [{ label: "cup", score: 0.8, mask }] }]);
  });

  it("가까이 보기 id는 VLM 합치기 뒤 /world/closer 답으로 받는다(VLM 답이 새로 만든 물건 id 포함). view()는 가장 새 /world/state 보기다", async () => {
    const r = await rig({ world: true });
    const port = r.perception.port;
    port.send({ kind: "closer_merge", look: "e2.c1", passes: [pass("e1", 1000, [cupIn]), pass("e2", 2000, [person, cupIn])], from: "e2" });
    // 물건은 VLM 답으로만: 가까이 본 VLM 답이 d2와 이은 컵(v1)을 답한다
    const objects = [{ id: "v1", cls: "cup", box: { x: 0.4, y: 0.4, w: 0.1, h: 0.1 }, det: "d2" }];
    port.send({ kind: "closer_scene", look: "e2.c1", frame_id: "e2", observed_ms: 2000, scene: { observations: [{ object_id: "d2", state: "in_sink" }], objects}, at: { view: LOOK_VIEW, ...LOOK_SIZE, crop: [120, 60, 240, 180] } });
    const ids = port.closerIds("e2.c1");
    await r.flush();
    expect(await ids).toEqual(new Map([["d2", "cup_1"], ["v1", "cup_1"]]));
    expect(port.view()!.objects.map((o) => o.id)).toEqual(["cup_1"]);
  });

  it("입력 발행이 실패하면 같은 봉투로 차례대로 다시 보내고, 성공하기 전에는 뒤 입력을 붙잡아 둔다(frame 없이 VLM 답만 가지 않게)", async () => {
    const clock = new VirtualClock(10_000);
    const r = await rig({ clock });
    r.bus.failing.add("/perception/scene");
    r.perception.port.send({ kind: "yolo_missing", frame_id: "e1", observed_ms: 1000, yolo: "error" });
    r.perception.port.send({ kind: "missing", frame_id: "e1", observed_ms: 1000, missing: "timeout" });
    await r.flush();
    expect(r.got.filter((g) => g.topic === "/perception/scene")).toEqual([]);
    await clock.advanceTo(10_000 + RETRY_MS, r.flush);
    await r.flush();
    expect(r.got.filter((g) => g.topic === "/perception/scene").map((g) => g.body.kind)).toEqual(["yolo_missing", "missing"]);
  });

  it("답이 기한(답을 낸 뒤 2초) 안에 없으면 timeout, 기다리는 중 노드를 끝내면 closed로 끝나고 끝내기가 걸리지 않는다", async () => {
    const clock = new VirtualClock(10_000);
    const r = await rig({ clock });
    const port = r.perception.port;
    port.send({ kind: "closer_merge", look: "e1.c1", passes: [pass("e1", 1000, [cupIn])], from: "e1" });
    await clock.advanceTo(15_000, r.flush);   // VLM 답을 기다리는 동안은 기한이 흐르지 않는다
    port.send({ kind: "closer_end", look: "e1.c1" });
    const late = port.closerIds("e1.c1");
    let done = false;
    void late.then(() => { done = true; });
    await clock.advanceTo(16_999, r.flush);
    expect(done).toBe(false);
    await clock.advanceTo(17_000, r.flush);
    expect(await late).toBe("timeout");
    port.send({ kind: "closer_merge", look: "e3.c2", passes: [pass("e3", 3000, [cupIn])], from: "e3" });
    const open = port.closerIds("e3.c2");
    await r.perception.node.stop();
    expect(await open).toBe("closed");
    expect(await port.closerIds("모르는 look")).toBe("closed");
  });
  it("컵이 싱크대에 놓인 집 사진 뒤에만 다음 장면 질문에 치운 기억 한 줄과 그 싱크대 사진을 붙인다", async () => {
    const r = await rig({ world: true });
    const asked: string[][] = [];
    const photos: number[] = [];
    const sink = { relations: [{ subject: "d1", relation: "inside", object: "sink", place: "kitchen" }] };
    const scripted = { model: "v", json: async (q: { texts?: string[]; images: Buffer[] }) => {
      asked.push(q.texts ?? []);
      photos.push(q.images.length);
      return { value: asked.length === 1 ? sink : { relations: [] }, costUsd: 0, model: "v", attempts: 1 };
    } } as unknown as VlmClient;
    const p = new ObservationPipeline({
      config: { engineMs: 1000, vlmMaxInflight: 1, vlmTimeoutMs: 5000, detectQueueMax: 8, keepMs: 20_000 },
      detector: new ScriptedDetector(() => [cupIn]), vlm: scripted, world: r.perception.port, emit: () => {}, onSeen: (e) => r.perception.seen(e),
    });
    try {
      p.onEngine(jpeg(1), head(1000), null, null, 1005);
      await p.idle(); await r.flush();
      p.onEngine(jpeg(2), head(19_000), null, null, 19_005);
      await p.idle(); await r.flush();
      expect(asked).toHaveLength(2);
      expect(asked[0]!.some(t => t.startsWith("Memory:"))).toBe(false);
      expect(asked[1]).toContain("Memory: A cup has been in the kitchen sink for 18 s. The photo captured_at_ms=1000 shows it in the sink.");
      expect(photos).toEqual([1, 2]);
    } finally { await p.close(); }
  });
});
