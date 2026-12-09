import { describe, expect, it } from "vitest";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { XZ } from "../../../src/contract/plan";
import { liveResidentMessage, liveResidentEvidence, recordedTwinEvidence, recordedTvState } from "../../src/dashboard/recorded-twin-evidence";
import { liveTvScreen, recordedTvScreen } from "../../src/dashboard/twin-tv-screen";
import type { WorldView } from "../../../src/contract/world";
import { HOME, SCENE, SINK, TABLE } from "./cup-run";

const sha = "23".repeat(32);
const ref = "sha256:" + sha;
const row = (ms: number, fields: Partial<StoredNodeDelivery> = {}): StoredNodeDelivery => ({
  id:ms, session:"s", seq:0, event:"node_delivery", from:"perception", to:"world", topic:"/perception/scene", scene_kind:"scene",
  message:"", received_ms:1000000+ms, issued_ms:1000000+ms, recording:{ref,offsetMs:ms}, ...fields,
});
const scene = (ms: number, subject: string, relation: string, object: string) => row(ms,{relations:[{subject,relation,object,place:"kitchen"}]});

describe("09-7 관찰에서 가져온 트윈 표시", () => {
  it("tracks dining, sofa and sink activity without keeping an unattended table in focus", () => {
    const table = {subject:"cup",relation:"placed_on",object:"dining_table",place:"living_room"};
    const dining = row(100,{relations:[table,{subject:"person",relation:"sitting_on",object:"chair",place:"living_room"}]});
    const sofa = row(200,{relations:[table,{subject:"person",relation:"sitting_on",object:"couch",place:"living_room"}]});
    const unattended = row(6000,{relations:[table]});
    const carrying = row(6500,{relations:[{subject:"camera_holder",relation:"holding",object:"cup",place:"kitchen"},
      {subject:"camera_holder",relation:"standing_at",object:"sink",place:"kitchen"}]});
    const disposal = scene(7000,"cup","inside","sink");
    const rows = [dining,sofa,unattended,carrying,disposal];
    const at = (ms: number) => recordedTwinEvidence(rows,sha,ms,HOME,SCENE.stations.zones);
    expect(at(100).activity).toEqual({id:TABLE,withResident:true});
    expect(at(200)).toMatchObject({cup:{id:TABLE},activity:{id:"sofa_a848b595",withResident:true}});
    expect(at(6000)).toMatchObject({cup:{id:TABLE},activity:null});
    expect(at(6500)).toMatchObject({cup:null,activity:{id:SINK,withResident:false}});
    expect(at(7000)).toMatchObject({cup:{id:SINK},activity:{id:SINK,withResident:false}});
    expect(at(17000).activity).toBeNull();
    expect(at(100).activity?.id).toBe(TABLE);

    const message = (delivery: StoredNodeDelivery) => ({type:"brain" as const,event:{type:"observe" as const,at_ms:1000,
      captured_at_ms:delivery.recording!.offsetMs,frame_id:"f",yolo:null,vlm:"ok",scene:{observations:[],relations:delivery.relations}}});
    const live = rows.reduce((frame,delivery) => liveResidentMessage(frame,message(delivery)),{});
    expect(liveResidentEvidence(live,HOME,SCENE.stations.zones,7000).activity).toEqual({id:SINK,withResident:false});
  });
  it("frames a fresh table placement and a return from held, with a fixed expiry across repeat sightings", () => {
    const placement = (at: number) => scene(at,"cup","placed_on","dining_table");
    const rows = [placement(100),placement(5500),scene(6000,"person","holding","cup"),placement(6500)];
    const at = (ms: number) => recordedTwinEvidence(rows,sha,ms,HOME);
    expect(at(100).activity).toEqual({id:TABLE,withResident:false});
    expect(at(5500)).toMatchObject({cup:{id:TABLE},activity:null});
    expect(at(6000).activity).toBeNull();
    expect(at(6500).activity).toEqual({id:TABLE,withResident:false});
  });

  it("anchors the observed posture to registered furniture, scopes ambiguous chairs, and clears on loss and rewind", () => {
    const rows = [scene(100,"person","standing_at","refrigerator"), row(220,{relations:[
      {subject:"person",relation:"sitting_on",object:"couch",place:"living_room"}]}), row(270,{relations:[
      {subject:"person",relation:"sitting_on",object:"chair",place:"living_room"},
      {subject:"cup",relation:"placed_on",object:"dining_table",place:"living_room"}]}),row(310,{relations:[]})];
    const at = (ms:number) => recordedTwinEvidence(rows,sha,ms,HOME,SCENE.stations.zones);
    expect(at(100).resident).toMatchObject({id:"fridge_bbc363a3",posture:"standing"});
    expect(at(220).resident).toMatchObject({id:"sofa_a848b595",posture:"seated",seatKind:"sofa"});
    expect(at(270).resident?.id).toMatch(/^dining_chair_/);
    expect(recordedTwinEvidence(rows,sha,270,HOME,[]).resident).toBeNull();
    expect(at(310).resident).toBeNull();
    expect(recordedTwinEvidence([...rows, rows[1]!],sha,315,HOME).resident).toBeNull();
    expect(at(220).resident?.id).toBe("sofa_a848b595");
  });
  it("keeps the resident on the furniture when the reported room has none of it and one other room has all of it", () => {
    // The dining chairs and the table stand in the living room. Seen from the kitchen door the observer sometimes calls the spot "kitchen".
    const seated = (place: string) => [{subject:"person",relation:"sitting_on",object:"chair",place},
      {subject:"cup",relation:"placed_on",object:"dining_table",place}];
    const rows = [row(100,{relations:seated("living_room")}), row(200,{relations:seated("kitchen")}),
      row(300,{relations:[{subject:"person",relation:"standing_at",object:"dining_table",place:"kitchen"}]}),
      row(400,{relations:[{subject:"person",relation:"standing_at",object:"refrigerator",place:"kitchen"}]})];
    const zones = SCENE.stations.zones;
    const at = (ms: number, home = HOME) => recordedTwinEvidence(rows,sha,ms,home,zones);
    expect(at(100).resident?.id).toMatch(/^dining_chair_/);
    expect(at(200).resident).toEqual(at(100).resident);
    expect(at(200).residentRoom).toBe(at(100).residentRoom);
    expect(at(300).resident).toMatchObject({id:TABLE,posture:"standing"});
    expect(at(300).residentRoom).toBe(at(100).residentRoom);
    // Furniture that the reported room does have stays in that room.
    expect(at(400)).toMatchObject({resident:{id:"fridge_bbc363a3"},residentRoom:"kitchen"});
    // With such chairs in two other rooms the furniture no longer says which room it was.
    const chair = [...HOME.objects].find(([,object]) => object.type === "dining_chair")![1];
    const elsewhere = HOME.rooms.find(room => room.id !== chair.room && room.id !== "kitchen")!.id;
    const twoRooms = {...HOME,objects:new Map([...HOME.objects,["dining_chair_far",{...chair,room:elsewhere}]])};
    expect(at(200,twoRooms).resident).toBeNull();
    expect(at(100,twoRooms).resident?.id).toMatch(/^dining_chair_/);
  });
  it("uses the nearby registered dining side for an unmeasured standing person in any layout orientation", () => {
    const rows = [row(100,{relations:[{subject:"person",relation:"standing_at",object:"dining_table",place:"living_room"}]})];
    const zones = SCENE.stations.zones;
    const floor = recordedTwinEvidence(rows,sha,100,HOME,zones).resident?.floor;
    expect(floor?.[0]).toBeLessThan(HOME.objects.get(TABLE)!.position[0]);
    expect(recordedTwinEvidence(rows,sha,100,HOME).resident?.floor).toBeNull();
    const rotate = ([x,z]: XZ): XZ => [z+4,12-x];
    const turnedHome = {...HOME,objects:new Map([...HOME.objects].map(([id,object]) => [id,{...object,position:rotate(object.position)}]))};
    const turnedZones = zones.map(zone => ({...zone,polygon:zone.polygon.map(rotate)}));
    const turned = recordedTwinEvidence(rows,sha,100,turnedHome,turnedZones).resident?.floor;
    expect(turned?.[0]).toBeCloseTo(rotate(floor!)[0]);
    expect(turned?.[1]).toBeCloseTo(rotate(floor!)[1]);
  });
  it("does not move a person measured in the reported room to furniture in another room", () => {
    const fridge = HOME.objects.get("fridge_bbc363a3")!;
    const seen = liveResidentMessage({},{type:"brain",event:{type:"observe",at_ms:1050,captured_at_ms:1000,frame_id:"f",
      yolo:null,vlm:"ok",scene:{observations:[],relations:[{subject:"person",relation:"sitting_on",object:"chair",place:"kitchen"},
        {subject:"cup",relation:"placed_on",object:"dining_table",place:"kitchen"}]}}});
    const read = (frame: typeof seen) => liveResidentEvidence(frame,HOME,SCENE.stations.zones,1100);
    // Unmeasured, the chairs say where the person is. Measured in the kitchen, the measurement does.
    expect(read(seen).resident?.id).toMatch(/^dining_chair_/);
    const measured = liveResidentMessage(seen,{type:"world",world:{at_ms:1060,frame_ms:1050,
      person:{visible:true,count:1,position:fridge.position,position_ms:1050,last_seen_ms:1050,room:"kitchen"}} as WorldView});
    expect(read(measured)).toMatchObject({person:fridge.position,resident:null,residentRoom:"kitchen"});
  });
  it("uses live /events full-scene and world payloads, prefers measured XZ and clears on loss, expiry and reconnect", () => {
    const graph = {type:"brain" as const,event:{type:"observe" as const,at_ms:1050,captured_at_ms:1000,frame_id:"f",
      yolo:null,vlm:"ok",scene:{observations:[],relations:[{subject:"person",relation:"sitting_on",object:"couch",place:"living_room"}]}}};
    const input = liveResidentMessage({},graph);
    const read = (v:typeof input,now=1100) => liveResidentEvidence(v,HOME,SCENE.stations.zones,now);
    expect(read(input).resident?.posture).toBe("seated");
    const world = {at_ms:1060,frame_ms:1050,person:{visible:true,count:1,position:[8,9],position_ms:1050,last_seen_ms:1050,room:"living"}} as WorldView;
    const placed = liveResidentMessage(input,{type:"world",world});
    expect(read(placed).person).toEqual([8,9]);
    const roomOnly = liveResidentMessage({},{type:"world",world:{...world,person_said_room:{at_ms:1050,room:"kitchen"},
      person:{...world.person,position:null,position_ms:null}}});
    expect(read(roomOnly)).toMatchObject({person:null,resident:null,residentRoom:"kitchen"});
    const gone = liveResidentMessage(placed,{type:"world",world:{...world,frame_ms:1100,person:{...world.person,visible:false}}});
    expect(read(gone)).toMatchObject({person:null,resident:null});
    expect(read(gone,6200).resident).toBeNull();
    expect(read(liveResidentMessage(gone,graph),6200).resident).toBeNull();
    const crop = liveResidentMessage(input,{...graph,event:{...graph.event,captured_at_ms:1099,closer:[0,0,50,50],scene:{observations:[],relations:[]}}});
    expect(read(crop).resident?.id).toBe("sofa_a848b595");
    expect(read(input,30000).resident).toBeNull();
    expect(read(liveResidentMessage(input,{type:"hello",home:null,devices:0,hub:"",provider:null})).resident).toBeNull();
  });
  it("keeps one missed live pose briefly while the world still tracks the same person", () => {
    const graph = {type:"brain" as const,event:{type:"observe" as const,at_ms:1050,captured_at_ms:1000,frame_id:"f",
      yolo:null,vlm:"ok",scene:{observations:[],relations:[{subject:"person",relation:"sitting_on",object:"couch",place:"living_room"}]}}};
    const previous = liveResidentMessage({},graph);
    const gap = {...graph,event:{...graph.event,at_ms:1250,captured_at_ms:1200,scene:{observations:[],relations:[]}}};
    const world = {at_ms:1250,frame_ms:1200,person:{visible:true,count:1,since_ms:900,position:null,position_ms:null,room:"living"}} as WorldView;
    const tracked = liveResidentMessage(previous,{type:"world",world});
    const missed = liveResidentMessage(tracked,gap);
    const evidence = (frame:typeof missed,now=1280) => liveResidentEvidence(frame,HOME,SCENE.stations.zones,now);

    expect(evidence(missed)).toMatchObject({resident:{id:"sofa_a848b595",posture:"seated"},residentLastSeen:true,expiresAt:2450});
    expect(evidence(missed,2450).resident).toBeNull();
    expect(evidence(liveResidentMessage(previous,gap)).resident).toBeNull();
    expect(evidence(liveResidentMessage(missed,{type:"world",world:{...world,person:{...world.person,visible:false}}})).resident).toBeNull();
    expect(evidence(liveResidentMessage(missed,{type:"world",world:{...world,person:{...world.person,since_ms:1150}}})).resident).toBeNull();
    expect(evidence(liveResidentMessage(missed,{type:"world",world:{...world,person:{...world.person,count:2}}})).resident).toBeNull();
    const outside = {...gap,event:{...gap.event,scene:{observations:[],relations:[
      {subject:"person",relation:"not_visible",object:"none",place:"unknown"}]}}};
    expect(evidence(liveResidentMessage(tracked,outside)).resident).toBeNull();
  });
  it("사람 좌표가 없어도 관찰된 방만 표시하고 관찰이 비면 지운다", () => {
    const rows = [scene(100,"person","standing_at","refrigerator"), row(220,{relations:[
      {subject:"person",relation:"sitting_on",object:"couch",place:"living_room"}]}), row(310,{relations:[]})];
    const at = (ms: number) => recordedTwinEvidence(rows,sha,ms,HOME);
    expect([at(100),at(220),at(310),at(100)].map(e => e.residentRoom)).toEqual(["kitchen","living",null,"kitchen"]);
    expect(at(220).person).toBeNull();
  });
  it("현재 영상의 관찰에 따라 식탁, 사람, 카메라, 싱크대를 구별하고 되감는다", () => {
    const rows = [scene(100,"cup","placed_on","dining_table"), scene(200,"person","holding","cup"),
      scene(300,"camera_holder","holding","cup"), row(350,{scene_kind:"frame"}),
      scene(400,"cup","inside","sink"), row(450,{relations:[]}), {...scene(460,"camera_holder","holding","cup"),recording:{ref:"another",offsetMs:460}}];
    const at = (ms: number) => recordedTwinEvidence(rows,sha,ms,HOME);
    expect(at(0)).toMatchObject({cup:null,person:null,grip:false});
    expect(at(100).cup).toMatchObject({id:TABLE,surface:"top",capturedAt:null});
    expect(at(200)).toMatchObject({cup:null,person:null,grip:false});
    expect(at(355)).toMatchObject({cup:null,person:null,grip:true});
    expect(at(400)).toMatchObject({cup:{id:SINK,surface:"basin"},grip:false});
    expect(at(470)).toMatchObject({cup:null,grip:false});
    expect(at(310).grip).toBe(true);
    const objects = new Map(HOME.objects);
    objects.set("other-sink", HOME.objects.get(SINK)!);
    expect(recordedTwinEvidence(rows,sha,401,{...HOME,objects}).cup).toBeNull();
  });
  it("위치가 측정된 사람만 전달하고 단순 in_hand로 그리퍼를 만들지 않는다", () => {
    const spatial = {person:{visible:true,position:null,room_label:null},objects:[
      {id:"cup_1",cls:"cup" as const,position:null,surface:null,surface_label:null,status:"present" as const,place:{ref,offsetMs:40,at_ms:1000040,value:"in_hand"}},
    ]};
    const world = row(40,{topic:"/world/state",spatial});
    const at = (e: StoredNodeDelivery) => recordedTwinEvidence([e],sha,100,HOME);
    expect(at(world)).toMatchObject({cup:null,person:null,grip:false});
    expect(recordedTwinEvidence([scene(30,"cup","placed_on","dining_table"),world],sha,100,HOME).cup).toBeNull();
    expect(at({...world,spatial:{...spatial,person:{...spatial.person,position:[1,3]}}}).person).toEqual([1,3]);
  });
  it("uses the observation clock for placement, with removal winning at the same capture", () => {
    const table = {...scene(100,"cup_1","placed_on","dining_table"),observed_ms:1000100};
    const gone = row(100,{topic:"/world/state",spatial:{person:{visible:false,position:null,room_label:null},objects:[
      {id:"cup_1",cls:"cup",status:"gone",position:null,surface:TABLE,surface_label:"식탁",
        gone:{ref,offsetMs:100,at_ms:1000100}},
    ]}});
    const sink = {...scene(250,"cup_1","inside","sink"),observed_ms:1000250};
    const read = (rows: StoredNodeDelivery[], ms: number) => recordedTwinEvidence(rows,sha,ms,HOME).cup;
    expect(read([table],99)).toBeNull();
    expect(read([table],100)).toMatchObject({id:TABLE,capturedAt:1000100,offsetMs:100});
    expect(read([table],10100)).toBeNull();
    expect(read([gone,table],100)).toBeNull();
    expect(read([sink,table],250)).toMatchObject({id:SINK,capturedAt:1000250});
    expect(read([sink,table],100)).toMatchObject({id:TABLE,capturedAt:1000100});
  });
  it("keeps identified cups independent and merges a generic label with its matching world cup", () => {
    const split = row(100,{relations:[
      {subject:"camera_holder",relation:"holding",object:"cup_2",place:"kitchen"},
      {subject:"cup_3",relation:"placed_on",object:"dining_table",place:"kitchen"},
      {subject:"cup_4",relation:"placed_on",object:"sink_counter",place:"kitchen"},
    ]});
    const sink = scene(250,"cup_4","inside","sink");
    const read = (rows: StoredNodeDelivery[], ms: number) => recordedTwinEvidence(rows,sha,ms,HOME);
    expect(read([split],100)).toMatchObject({grip:true,cups:[{subject:"cup_3",id:TABLE,surface:"top"},
      {subject:"cup_4",id:SINK,surface:"top"}]});
    expect(read([split,sink],250).cups).toMatchObject([{subject:"cup_4",id:SINK,surface:"basin"},{subject:"cup_3",id:TABLE}]);
    const world = row(100,{topic:"/world/state",spatial:{person:{visible:false,position:null,room_label:null},objects:[
      {id:"cup_3",cls:"cup",status:"present",position:null,surface:TABLE,surface_label:"식탁",
        place:{ref,offsetMs:100,at_ms:1000100,value:"on_table"}},
    ]}});
    expect(read([world,scene(100,"cup","placed_on","dining_table")],100).cups).toMatchObject([{subject:"cup_3",id:TABLE}]);
  });
  it("places the live cup on the observed support until a newer capture or expiration", () => {
    const send = (captured_at_ms: number, subject: string, relation: string, object: string) => ({type:"brain" as const,
      event:{type:"observe" as const,at_ms:captured_at_ms+50,captured_at_ms,frame_id:"f",yolo:null,vlm:"ok",
        scene:{observations:[],relations:[{subject,relation,object,place:"kitchen"}]}}});
    const table = send(1000,"cup","placed_on","dining_table");
    const input = liveResidentMessage({},table);
    const read = (frame: typeof input, now = 2000) => liveResidentEvidence(frame,HOME,[],now).cup;
    expect(read(input)).toMatchObject({id:TABLE,capturedAt:1000});
    expect(read(input,11000)).toBeNull();
    for (const moved of [send(1900,"camera_holder","holding","cup"), send(1900,"cup","placed_on","counter"),
      send(1900,"cup","not_visible","none")]) {
      expect(read(liveResidentMessage(liveResidentMessage(input,moved),table))).toBeNull();
    }
    expect(read(liveResidentMessage(input,send(1900,"cup","inside","sink")))).toMatchObject({id:SINK,capturedAt:1900});
  });
  it("기록 참조가 없는 초기 OFF와 수신된 ON을 따르고 결과 미상의 OFF 명령은 전원 상태를 바꾸지 않는다", () => {
    const id = "tv_62442cb3", start = 1000000;
    const base = {recording:null,device_id:id,topic:"/device/changes"};
    const rows = [row(-100,{...base,status:"simulated",state_source:"twin",power:"off"}),
      row(40090,{...base,status:"confirmed",state_source:"relay",power:"on"}),
      row(100636,{...base,topic:"/device/command",power:"off"}),
      row(100900,{...base,status:"unknown",power:"off"})];
    const at = (ms:number) => recordedTvState(rows,id,start,ms)?.value;
    expect([at(0),at(40089),at(40090),at(100901),at(30000)]).toEqual(["off","off","on","on","off"]);
  });
});

it("renders the newest explicit TV evidence in the clip and restores the previous image on seek", () => {
  const television = "tv_62442cb3";
  const relay = (ms: number, seen: number, power: "on" | "off") => row(ms,{
    recording:null,device_id:television,topic:"/device/changes",from:"devices",status:"confirmed",state_source:"relay",
    observed_ms:1000000+seen,power,
  });
  const on = relay(38637,38632,"on");
  const delayed = relay(115184,113439,"on");
  const fresh = relay(116000,115900,"on");
  const command = row(110903,{recording:null,device_id:television,topic:"/device/command",status:"requested",power:"off"});
  const sceneOff = scene(112183,"tv","turned_off","none");
  const repeatedOff = scene(115183,"tv","turned_off","none");
  const wrongFilm = row(115905,{recording:{ref:"sha256:elsewhere",offsetMs:115905},
    relations:[{subject:"tv",relation:"turned_on",object:"none",place:"living_room"}]});
  const rows = [on,command,sceneOff,repeatedOff,delayed,wrongFilm,fresh];
  const points = rows.map(delivery => ({key:String(delivery.id),seq:0,atMs:delivery.received_ms,
    playback:{seconds:delivery.id/1000,url:"test.mp4"},delivery}));
  const at = (ms: number) => recordedTvScreen({rows,points,television,sha,ms});
  expect([at(38636),at(38637),at(111800),at(112183),at(113300),at(115200),at(116000),at(41000),at(0)])
    .toEqual([null,"on","on","off","off","off","on","on",null]);
});

it("renders live TV sightings by capture time without overwriting the readback or another object", () => {
  const television = "tv_62442cb3";
  const relay = (at: number) => liveResidentMessage(frame,{
    type:"state",state:{id:television,online:true,twin:{power:"on"},matter:{},updatedAt:new Date(at).toISOString(),
      readback:{source:"relay",deviceId:television,at:new Date(at).toISOString()}},
  });
  const observe = (at: number, subject: string, relation: string) => liveResidentMessage(frame,{
    type:"brain",event:{type:"observe",at_ms:at,captured_at_ms:at,frame_id:String(at),yolo:null,vlm:"ok",
      scene:{observations:[],relations:[{subject,relation,object:"none",place:"living_room"}]}},
  });
  let frame = liveResidentMessage({},{type:"hello",home:"mokryeon_180b",devices:1,provider:null,hub:""});
  const shown = () => liveTvScreen(television,HOME,frame.televisionPower,frame.televisionSight);
  frame = relay(1000);
  expect(shown()).toBe("on");
  frame = observe(500,"tv","turned_off");
  expect(shown()).toBe("on");
  frame = observe(1200,"tv","turned_off");
  frame = observe(1300,"sink","turned_on");
  expect(shown()).toBe("off");
  expect(frame.televisionPower?.get(television)?.transition.power).toBe("on");
  frame = relay(1400);
  expect(shown()).toBe("on");
  frame = liveResidentMessage(frame,{type:"hello",home:"mokryeon_180b",devices:1,provider:null,hub:""});
  expect(shown()).toBeNull();
});
