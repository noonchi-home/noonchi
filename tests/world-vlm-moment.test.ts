// 마시기·따르기 사건은 장면 VLM 답으로 낸다(Task 8, 2026-11-18): 그 답의 컵 번호에 단 순간 값 drank(마심)·poured(따름)가 그 컵의 확인된 내용물을 다시 연다.
// 사람의 「마시는 중」(하는 일)은 VLM 장면 사실로 그대로 나오고, 그것만으로는 내용물을 다시 열지 않는다(다른 에이전트가 마시는 걸 보면 목표를 세운다).
import { SceneGraphReader } from "../src/world/index.js";
import { describe, expect, it } from "vitest";
import type { SceneObservation } from "../src/contract/observe.js";
import type { WorldChange } from "../src/contract/world.js";
import type { SceneState } from "../src/observe/scene.js";
import { SCENE_PROMPT } from "../src/observe/scene.js";
import { WorldState } from "../src/world/state/world.js";
import { AWAY_VIEW, LOOK_SIZE, LOOK_VIEW, engineFrame } from "./helpers/camera.js";
import { det } from "./helpers/detectors.js";
import { ManualCupFeed } from "../src/server/home/manual-cup.js";
import { ManualLearning } from "../src/brain/manual/store.js";
import type { HomeCore } from "../src/server/home/core.js";
import type { ManualEvidence } from "../src/contract/manual-learning.js";

const ws = () => new WorldState({ evidenceStepMs: 1000, surfaces: () => [], floorAt: () => 0, roomAt: () => ({ id: "kitchen", label: "주방" }), devices: () => [] });
const look = { view: LOOK_VIEW, ...LOOK_SIZE, eye: [0, 0] as [number, number] };
const CUP = { id: "v1", cls: "cup" as const, box: { x: 230 / 480, y: 170 / 360, w: 20 / 480, h: 10 / 360 }, det: null };
/** 컵 하나(v1)를 답하고 그 컵·사람(d1)에 사실을 단 장면 답. */
const scene = (facts: [string, SceneState][] = []): SceneObservation => ({ objects: [CUP], observations: facts.map(([object_id, state]) => ({ object_id, state })) });
/** VLM 답 하나: 가장 새 사진 at, 그 답이 본 가장 옛 사진 from(최근 5장, 8초 앞). 사람 감지 d1은 사람이다. */
const answer = (w: WorldState, at: number, facts: [string, SceneState][] = [], from = at - 8000): WorldChange[] =>
  w.applyScene(`e${at}`, at, scene(facts), new Map([["d1", "person"]]), look, from);
const again = (changes: WorldChange[]) => changes.filter((c) => c.text.includes("내용물 다시 확인")).map((c) => c.text);
/** 확인된 컵(1·2초)에 내용물 있음 세 장(3·5·8초)으로 확인 값을 둔다. */
const filled = () => {
  const w = ws();
  answer(w, 1000, [], 1000);
  answer(w, 2000, [], 1000);
  for (const t of [3000, 5000, 8000]) answer(w, t, [["v1", "has_contents"]]);
  expect(w.view(8000).objects[0]?.facts.contents).toMatchObject({ value: "has_contents", certainty: "confirmed" });
  return w;
};

describe("마시기·따르기 사건(VLM 순간 값)", () => {
  it("이웃한 세 답(구간이 겹침)이 같은 컵 마심을 답하면 내용물 다시 열기는 한 번이다", () => {
    const w = filled();
    const lines = [10000, 12000, 14000].flatMap((t) => again(answer(w, t, [["v1", "drank"]])));
    expect(lines).toEqual(["컵 cup_1 마심 · 내용물 다시 확인"]);
    expect(w.view(14000).objects[0]?.facts.contents?.certainty).not.toBe("confirmed");
  });

  it("구간이 떨어진 두 번째 마심은 또 한 번 연다", () => {
    const w = filled();
    expect(again(answer(w, 10000, [["v1", "drank"]]))).toHaveLength(1);
    for (const t of [16000, 18000, 21000]) answer(w, t, [["v1", "has_contents"]], t - 2000);
    expect(w.view(21000).objects[0]?.facts.contents).toMatchObject({ value: "has_contents", certainty: "confirmed" });
    // 앞 사건 구간 [2초, 10초]과 겹치지 않는다
    expect(again(answer(w, 30000, [["v1", "drank"]]))).toEqual(["컵 cup_1 마심 · 내용물 다시 확인"]);
  });

  it("따름도 연다(「따름」)", () => {
    const w = filled();
    expect(again(answer(w, 10000, [["v1", "poured"]]))).toEqual(["컵 cup_1 따름 · 내용물 다시 확인"]);
    expect(w.view(10000).objects.find(o => o.id === "cup_1")).toMatchObject({last_use:{kind:"poured",from_ms:2000,at_ms:10000}});
  });

  it.each([
    ["d1", "resident"], ["camera_holder", "performer"], ["unknown", undefined], ["d2", undefined],
  ] as const)("같은 컵을 싱크대에 놓은 손이 %s인 전체 사진의 조작자를 보존한다", (by, actor) => {
    const w = filled();
    const photo = scene([["v1","in_sink"]]);
    photo.household = {seats:"unknown", dining_food:"unknown",people:[{id:"d1",attention:"unknown"}],
      cup_handling:{cup:"v1",by,action:"place_in_sink"}};
    w.applyScene("release", 10_000, photo, new Map([["d1","person"]]), look);
    expect(w.view(10_000).objects[0]?.handling?.actor).toBe(actor);
  });

  it.each([
    {by:"previous_carrier",from:9000,place:"in_sink",expected:"place_in_sink"},
    {by:"previous_carrier",from:11000,place:"in_sink",expected:"carry"},
    {by:"previous_carrier",from:9000,place:"on_table",expected:"carry"},
    {by:null,from:9000,place:"in_sink",expected:"carry"},
  ] as const)("창 안의 같은 컵 운반자와 실제 싱크 방출을 따로 확인한다 %#", ({by,from,place,expected}) => {
    const w = filled();
    const carry = scene([["v1","in_hand"]]);
    carry.household = {seats:"unknown",dining_food:"unknown",people:[{id:"d1",attention:"unknown"}],
      cup_handling:{cup:"v1",by:"d1",action:"carry"}};
    w.applyScene("carry",10_000,carry,new Map([["d1","person"]]),look);
    const f = engineFrame("last",12_000);
    const {ids} = w.applyDetections(f,[det("sink",0.9,[100,80,160,100])]);
    const end = scene([["v1",place]]);
    end.household = {seats:"unknown",dining_food:"unknown",people:[],
      cup_handling:by ? {cup:"v1",by,action:"place_in_sink"} : null};
    w.applyScene(f.id,f.capturedAtMs,end,ids,look,from);
    const result = w.view(12_000).objects[0]?.handling;
    expect(result?.action).toBe(expected);
    expect(result?.prior_carry_ms).toBe(expected === "place_in_sink" ? 10_000 : undefined);
  });

  it.each(["same","different file","different playback","no hand","different frame","two people"] as const)(
    "위치를 모르는 구역에서도 같은 사람의 손·같은 컵·같은 촬영 실행의 근거만 원장에 싣는다 %s", mode => {
      const manual = new ManualLearning(":memory:","scope","home");
      const photo = 9000, carry = 10_000, release = 12_000;
      let now = photo;
      const core = {manual,epoch:{boot:"boot"}, nowMs:() => now, goalFacts:{meal:{zone:null,surfaces:[],dining:[]}},
        phone:{cameraInput:(_ref:string, at:number) => ({source:"video",evidence:{medium:"video",offsetMs:at,
          ref:mode === "different file" && at === carry ? "other" : "clip"}}),
          videoRun:(e:ManualEvidence) => mode === "different playback" && e.offsetMs === carry ? "earlier" : "current"}};
      const feed = new ManualCupFeed(core as unknown as HomeCore);
      feed.reset("clip",8000);
      const view = filled().view(photo);
      const cup = view.objects[0]!;
      cup.last_seen_ms = photo;
      cup.facts.place = {value:"in_hand",at_ms:mode === "different frame" ? photo-1 : photo,since_ms:photo,certainty:"inferred"};
      view.person.visible = true;
      view.person.count = mode === "two people" ? 2 : 1;
      view.person.holding = mode === "no hand" ? [] : [cup.id];
      view.person.facts.activity = {value:"drinking",at_ms:photo,since_ms:photo-1000,certainty:"confirmed"};
      view.household_photo = {id:"frame",at_ms:photo,serial:1,proof:{camera:LOOK_VIEW,seats:"unknown",person_count:view.person.count,dining_food:"unknown",person:null}};
      try {
        feed.see(view);
        const watched = mode === "same" || mode === "different file" || mode === "different playback";
        expect(manual.snapshot().entries.some(e => e.observation?.signal === "drinking")).toBe(watched);
        now = release;
        cup.last_seen_ms = release;
        cup.handling = {action:"place_in_sink",actor:"resident",at_ms:release,prior_carry_ms:carry};
        feed.see(view);
        feed.see(view);
        const carries = manual.snapshot().entries.flatMap(e => e.observation?.signal === "cup_carried_by_resident" ? [e.observation] : []);
        expect(carries.map(o => [o.target,o.actor,o.evidence.offsetMs])).toEqual(mode === "same" ? [[cup.id,"resident",carry]] : []);
        const placements = manual.snapshot().entries.flatMap(e => e.observation?.signal === "cup_in_sink" ? [e.observation] : []);
        expect(placements.map(o => [o.target,o.actor,o.evidence.offsetMs])).toEqual(mode === "same" ? [[cup.id,"resident",release]] : []);
      } finally {manual.close();}
    });

  it.each(["in_sink later","in_hand still","performer"] as const)(
    "보이는 주민이 싱크대에 놓고 그 뒤 사진까지 싱크대 안(추정)이면 영상 끝 전에도 싱크대에 넣음을 싣는다(실제 03: 48.5초 놓음, 50.5초 끝) %s", mode => {
      const manual = new ManualLearning(":memory:","scope","home");
      const photo = 9000, release = 12_000, later = 14_000;
      let now = photo;
      const core = {manual,epoch:{boot:"boot"}, nowMs:() => now, goalFacts:{meal:{zone:null,surfaces:[],dining:[]}},
        phone:{cameraInput:(_ref:string, at:number) => ({source:"video",evidence:{medium:"video",offsetMs:at,ref:"clip"}}),
          videoRun:() => "current"}};
      const feed = new ManualCupFeed(core as unknown as HomeCore);
      feed.reset("clip",8000);
      const view = filled().view(photo);
      const cup = view.objects[0]!;
      cup.last_seen_ms = photo;
      cup.facts.place = {value:"in_hand",at_ms:photo,since_ms:photo,certainty:"inferred"};
      view.person.visible = true;
      view.person.count = 1;
      view.person.holding = [cup.id];
      view.person.facts.activity = {value:"drinking",at_ms:photo,since_ms:photo-1000,certainty:"confirmed"};
      view.household_photo = {id:"frame",at_ms:photo,serial:1,proof:{camera:LOOK_VIEW,seats:"unknown",person_count:1,dining_food:"unknown",person:null}};
      try {
        feed.see(view);
        now = later;
        cup.last_seen_ms = later;
        view.person.holding = [];
        cup.handling = {action:"place_in_sink",actor:mode === "performer" ? "performer" : "resident",at_ms:release};
        cup.facts.place = mode === "in_hand still" ? {value:"in_hand",at_ms:photo,since_ms:photo,certainty:"confirmed"}
          : {value:"in_sink",at_ms:later,since_ms:later,certainty:"inferred"};
        feed.see(view);
        const placements = manual.snapshot().entries.flatMap(e => e.observation?.signal === "cup_in_sink" ? [e.observation] : []);
        expect(placements.map(o => [o.target,o.actor,o.evidence.offsetMs])).toEqual(mode === "in_sink later" ? [[cup.id,"resident",release]] : []);
      } finally {manual.close();}
    });

  it.each(["resident","performer","no sink","other cup"] as const)(
    "직접 내려놓은 손은 같은 컵의 운반과 현재 싱크 확인이 함께 있을 때만 운반 촬영을 참조한다 %s", mode => {
      const w = filled();
      const carry = scene([["v1","in_hand"]]);
      carry.household = {seats:"unknown",dining_food:"unknown",people:[{id:"d1",attention:"unknown"}],
        cup_handling:{cup:"v1",by:"d1",action:"carry"}};
      w.applyScene("carry",10_000,carry,new Map([["d1","person"]]),look);
      const person = det("person",0.95,[50,30,80,240]);
      const {ids} = w.applyDetections(engineFrame("release",12_000),mode === "no sink" ? [person] : [person,det("sink",0.95,[10,80,150,80])]);
      const end = scene([["v1","in_sink"]]);
      end.household = {...carry.household,cup_handling:{cup:mode === "other cup" ? "unmatched" : "v1",
        by:mode === "performer" ? "camera_holder" : "d1",action:"place_in_sink"}};
      w.applyScene("release",12_000,end,ids,look,9000);
      expect(w.view(12_000).objects[0]?.handling?.prior_carry_ms).toBe(mode === "resident" ? 10_000 : undefined);
    });

  it.each(["linked","no actor","no sip","other activity"] as const)(
    "한 사진의 사람 음수와 유일하게 든 같은 컵의 마심이 각각 명시되어야 한 번의 판독으로 원본 음수를 확인한다 %s", mode => {
      const w = filled();
      const person = det("person",0.95,[50,30,80,240]);
      w.applyDetections(engineFrame("p",9000),[person]);
      const {ids} = w.applyDetections(engineFrame("sip",10_000),[person]);
      const s = scene([["v1","in_hand"]]);
      s.household = {people:[{id:"d1",attention:"unknown"}],seats:"unknown",dining_food:"unknown"};
      if (mode !== "no actor") s.observations.push({object_id:"d1",state:"drinking"});
      if (mode !== "no sip") s.observations.push({object_id:"v1",state:"drank"});
      if (mode === "other activity") s.observations.push({object_id:"d1",state:"walking"});
      w.applyScene("sip",10_000,s,ids,{...look,fresh:true,person_ids:["d1"]});
      expect(w.view(10_000).household_photo?.proof?.drinking_cup).toBe(mode === "linked" ? "cup_1" : undefined);
    });

  it.each(["named","unconfirmed cup","unknown cup","other hand","on table","two people","null"] as const)(
    "현재 사진의 사람·컵 음수 관계만 해당 컵의 원본 시각에 기록하고 일반 상태는 유지한다 %s", mode => {
      const w = mode === "unconfirmed cup" ? ws() : filled(), at = 10_000;
      const person = det("person",0.95,[50,30,80,240]);
      w.applyDetections(engineFrame("p",9000),[person]);
      const {ids} = w.applyDetections(engineFrame("sip",at),[person]);
      const s = scene(mode === "on table" ? [["v1","on_table"]] : []);
      s.household = {people:[{id:"d1",attention:"unknown"}],seats:"unknown",dining_food:"unknown",
        cup_drinking:mode === "null" ? null : {cup:mode === "unknown cup" ? "v3" : "v1",by:mode === "other hand" ? "camera_holder" : "d1"}};
      const people = mode === "two people" ? ["d1","d3"] : ["d1"];
      w.applyScene("sip",at,s,ids,{...look,fresh:true,person_ids:people});
      const view = w.view(at);
      expect(view.person.facts.activity?.value).not.toBe("drinking");
      expect(view.household_photo?.proof?.drinking_cup).toBe(mode === "named" ? "cup_1" : null);
      const manual = new ManualLearning(":memory:","scope","home");
      try {
        const core = {manual,nowMs:()=>at,epoch:{boot:"boot"},goalFacts:{meal:{zone:null,surfaces:[],dining:[]}},
          phone:{cameraInput:(_ref:string,t:number)=>({source:"video",evidence:{medium:"video",ref:"clip",offsetMs:t}}),videoRun:()=>"run"}};
        const feed = new ManualCupFeed(core as unknown as HomeCore);
        feed.reset("clip",8000);
        feed.see(view); feed.see(view);
        expect(manual.snapshot().entries.flatMap(e => e.observation?.signal === "drinking"
          ? [[e.observation.target,e.observation.actor,e.observation.evidence.offsetMs,e.videoRun]] : []))
          .toEqual(mode === "named" ? [["cup_1","resident",at,"run"]] : []);
      } finally { manual.close(); }
    });

  it("사람의 마시는 중은 VLM 장면 사실로 그대로 나오고, 그것만으로는 내용물을 다시 열지 않는다", () => {
    const w = filled();
    const lines = [10000, 12000].flatMap((t) => again(answer(w, t, [["d1", "drinking"]])));
    expect(lines).toEqual([]);
    expect(w.view(12000).person.facts.activity?.value).toBe("drinking");
    expect(w.view(12000).objects[0]?.facts.contents).toMatchObject({ value: "has_contents", certainty: "confirmed" });
  });

  it.each(["same cup","conflicting place","second held object","second person"] as const)(
    "컵에 붙은 음수와 손에 있음이 한 사진의 단독 사용자·컵으로 확인될 때만 역사 관찰로 낸다 %s", mode => {
      const w = filled();
      const person = det("person",0.95,[50,30,80,240]);
      w.applyDetections(engineFrame("p",9000),[person]);
      const start = w.applyDetections(engineFrame("first",10000),[person]);
      w.applyScene("first",10000,scene([["d1","drinking"]]),start.ids,look);
      const last = w.applyDetections(engineFrame("last",12000),[person]);
      const end = scene([["v1","drinking"],["v1","in_hand"]]);
      end.household = {people:[{id:"d1",attention:"unknown"}],seats:"unknown",dining_food:"unknown"};
      if (mode === "conflicting place") end.observations.push({object_id:"v1",state:"on_table"});
      if (mode === "second person") end.household.people.push({id:"d3",attention:"unknown"});
      if (mode === "second held object") {
        end.objects!.push({...CUP,id:"v2",cls:"bottle",box:{x:0.04,y:0.3,w:0.05,h:0.1}});
        end.observations.push({object_id:"v2",state:"in_hand"});
      }
      w.applyScene("last",12000,end,last.ids,{...look,fresh:true,person_ids:["d1"]});
      expect(w.householdNow()?.proof?.drinking_cup).toBe(mode === "same cup" ? "cup_1" : undefined);
      expect(w.view(12000).objects[0]!.facts.place?.value).not.toBe("in_hand");
    });

  it("이은 물건이 없는 번호의 마심은 사건이 아니다", () => {
    const w = filled();
    expect(again(answer(w, 10000, [["v9", "drank"]]))).toEqual([]);
  });

  it("마심 순간 값은 VLM에 묻지 않고 읽기 층이 입에 댄 컵에 단다. 따름 관계는 온톨로지에 없어 따름 값은 없다", () => {
    expect(SCENE_PROMPT).not.toMatch(/drank|poured/);
    const read = new SceneGraphReader().read({ frameId: "f1", at: 1000, width: 480, height: 360,
      dets: [{ id: "d1", class: "person", box: [100, 50, 120, 300] }, { id: "d2", class: "cup", box: [200, 150, 30, 30] }, { id: "d3", class: "cup", box: [300, 200, 30, 30] }],
      graph: { relations: [{ subject: "d1", relation: "holding", object: "d2", place: "living_room" }, { subject: "d1", relation: "mouth_on", object: "d2", place: "living_room" },
        { subject: "d1", relation: "holding", object: "bottle_1", place: "living_room" }, { subject: "d3", relation: "placed_on", object: "dining_table", place: "living_room" }] } });
    const said = (id: string) => read.observations.filter((o) => o.object_id === id).map((o) => o.state);
    expect(said("d2")).toContain("drank");
    expect(said("d3")).not.toContain("poured");
    expect(said("d1")).not.toContain("drank");
  });

  // Codex P2(caf638f): 늦게 도착한 옛 마심 답이 더 새 사진으로 확인한 내용물을 다시 열었다
  it("확인 근거(가장 새 확인 사진)보다 옛 마심은 늦게 와도 열지 않는다", () => {
    const w = filled();
    expect(again(answer(w, 6000, [["v1", "drank"]], 0))).toEqual([]);
    expect(w.view(8000).objects[0]?.facts.contents).toMatchObject({ value: "has_contents", certainty: "confirmed" });
  });

  // Codex P2(caf638f): 겹친 구간을 끝없이 늘려 8초 안에 되풀이된 다른 마심까지 한 사건이 돼, 그 사이 확인된 내용물이 다음 마심에 다시 열리지 않았다
  it("사건 사이에 내용물이 확인됐으면 구간이 겹쳐도 새 사건이다", () => {
    const w = filled();
    expect(again(answer(w, 10000, [["v1", "drank"]]))).toHaveLength(1);
    for (const t of [11000, 13000, 15500]) answer(w, t, [["v1", "has_contents"]], t - 1000);
    expect(w.view(15500).objects[0]?.facts.contents).toMatchObject({ value: "has_contents", certainty: "confirmed" });
    // 앞 사건 구간 [2초, 10초]과 겹친다
    expect(again(answer(w, 16000, [["v1", "drank"]]))).toEqual(["컵 cup_1 마심 · 내용물 다시 확인"]);
  });

  it("한 사건 구간은 16초까지만 늘린다: 마심 답이 이어지면 16초를 넘는 답부터 새 사건으로 다시 연다", () => {
    const w = filled();
    const gens: number[] = [];
    for (let t = 10000; t <= 30000; t += 2000) {
      answer(w, t, [["v1", "drank"]]);
      gens.push(w.view(t).objects[0]!.contents_gen!);
    }
    // 사건: [2, 10]초에서 열고, [12, 20]초·[22, 30]초 답에서 다시 연다
    expect(new Set(gens).size).toBe(3);
  });
});

// Codex P2(caf638f): 잇기(relink)가 내용물 상태는 옮겼지만 물건 id별 사건 기록은 옮기지 않아, 합친 뒤 같은 마심을 새 id로 답하면 새 사건이 됐다
it("잇기는 마시기·따르기 사건 기록도 대상 id로 옮긴다: 합친 뒤 같은 마심(구간 겹침)은 다시 열지 않는다", () => {
  const w = ws();
  const bottle = (facts: [string, SceneState][] = []): SceneObservation => ({ objects: [{ ...CUP, cls: "bottle" }], observations: facts.map(([object_id, state]) => ({ object_id, state })) });
  // 병 bottle_1(1·2초 확정)에 내용물 있음 확인(3·5·8초), 10초 답에서 마심
  for (const t of [1000, 2000]) w.applyScene(`e${t}`, t, bottle(), new Map(), look, t);
  for (const t of [3000, 5000, 8000]) w.applyScene(`e${t}`, t, bottle([["v1", "has_contents"]]), new Map(), look, t - 2000);
  // 다른 자리에 대상 컵 cup_2(AWAY 카메라라 같은 자리가 아니다)
  w.applyScene("a1", 8500, { ...scene(), objects: [{ ...CUP, box: { x: 300 / 480, y: 150 / 360, w: 20 / 480, h: 10 / 360 } }] }, new Map(), { ...look, view: AWAY_VIEW }, 8500);
  w.applyScene("a2", 9000, { ...scene(), objects: [{ ...CUP, box: { x: 300 / 480, y: 150 / 360, w: 20 / 480, h: 10 / 360 } }] }, new Map(), { ...look, view: AWAY_VIEW }, 9000);
  const first = w.applyScene("e10000", 10000, bottle([["v1", "drank"]]), new Map(), look, 2000);
  expect(again(first)).toHaveLength(1);
  const cup = w.view(10000).objects.find((o) => o.cls === "cup")!;
  expect(w.relink("bottle_1", cup.id, 10000)).toBe(true);
  const gen = w.view(10000).objects.find((o) => o.id === cup.id)!.contents_gen;
  // 합친 뒤 같은 마심(앞 사건 구간과 겹침, 그 사이 확인 없음)을 대상 id로 답한다: 같은 사건이라 다시 열지 않는다(세대 그대로)
  w.applyScene("e12000", 12000, { objects: [], observations: [{ object_id: "d1", state: "drank" }] }, new Map([["d1", cup.id]]), look, 4000);
  expect(w.view(12000).objects.find((o) => o.id === cup.id)!.contents_gen).toBe(gen);
});

