import type { SceneRelation } from "../../../src/contract/observe";
import { GRAPH_ACTOR } from "../../../src/world/vocab";
import { TAKE09_FILM } from "../../src/twin/3d/resident-replay";
import { act, render } from "@testing-library/react";
import { BoxGeometry, Group, Mesh, OrthographicCamera } from "three";
import { expect, it, vi } from "vitest";
import { TwinChanges } from "../../src/dashboard/TwinChanges";
import { VISION_SETTLE_MS } from "../../src/dashboard/vision-dock";
import { sceneChanges, updateSceneChanges } from "../../src/dashboard/scene-graph";
import type { TwinEngine } from "../../src/twin";
import { projectThree } from "../../src/twin/3d/view";
import { HOME, TABLE } from "./cup-run";
import { liveTwinSignals, recordedTwinSignals, updateLiveTwinPower } from "../../src/dashboard/twin-signals";

it.each([true,false])("keeps the cup card off the resident's face with a posture card present=%s", withPosture => {
  const box = {width:1159,height:904};
  const pixelsPerMetre = 180;
  const camera = new OrthographicCamera(-box.width/360,box.width/360,box.height/360,-box.height/360,1,100);
  camera.position.z = 10;
  camera.updateMatrixWorld(true);
  const at = (x: number,y: number): [number,number,number] =>
    [(x-box.width/2)/pixelsPerMetre,(box.height/2-y)/pixelsPerMetre,0];
  const engine = {camera,contactPoints:()=>[[0,0,0]],cupRimAnchor:()=>at(774,579),residentAnchor:()=>at(714,492)} as unknown as TwinEngine;
  const cup = {subject:"cup",relation:"placed_on",object:"dining_table",place:"kitchen"};
  const posture = {subject:"person",relation:"standing_at",object:"chair",place:"kitchen"};
  const changes = sceneChanges([updateSceneChanges(undefined,10200,withPosture ? [posture,cup] : [cup])],10200);
  const readBounds = vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (!this.matches("[data-twin-change]")) return new DOMRect(0,0,box.width,box.height);
    const transform = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(this.style.transform);
    return new DOMRect(Number(transform?.[1] ?? 0),Number(transform?.[2] ?? 0),209,55);
  });
  try {
    const view = render(<TwinChanges changes={changes} engine={engine} home={HOME} box={box}
      evidence={{cups:[{id:TABLE,subject:"cup",support:"dining_table",surface:"top",capturedAt:10200,
        fact:{kind:"relation",relation:cup}}]}}/>);
    const label = view.container.querySelector<HTMLElement>('[data-anchor="cup"]');
    expect(label).toBeVisible();
    if (withPosture) expect(view.container.querySelector('[data-anchor="person"]')).toBeVisible();
    const bounds = label!.getBoundingClientRect();
    expect(bounds.right <= 694 || bounds.left >= 734 || bounds.bottom <= 492).toBe(true);
    expect(bounds.bottom).toBeLessThan(579);
  } finally {
    readBounds.mockRestore();
  }
});

it("keeps the cup card off CLOiD's face, so its eyes stay in view when the camera faces it", () => {
  const box = {width:1159,height:904};
  const pixelsPerMetre = 180;
  const camera = new OrthographicCamera(-box.width/360,box.width/360,box.height/360,-box.height/360,1,100);
  camera.position.z = 10;
  camera.updateMatrixWorld(true);
  const at = (x: number,y: number): [number,number,number] =>
    [(x-box.width/2)/pixelsPerMetre,(box.height/2-y)/pixelsPerMetre,0];
  // CLOiD's head is where the card for the cup would otherwise go: above the cup, a little to the left.
  const engine = {camera,contactPoints:()=>[[0,0,0]],cupRimAnchor:()=>at(774,579),residentAnchor:()=>null,
    cloidAnchor:()=>at(714,492)} as unknown as TwinEngine;
  const cup = {subject:"cup",relation:"placed_on",object:"dining_table",place:"kitchen"};
  const changes = sceneChanges([updateSceneChanges(undefined,10200,[cup])],10200);
  const readBounds = vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (!this.matches("[data-twin-change]")) return new DOMRect(0,0,box.width,box.height);
    const transform = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(this.style.transform);
    return new DOMRect(Number(transform?.[1] ?? 0),Number(transform?.[2] ?? 0),209,55);
  });
  try {
    const view = render(<TwinChanges changes={changes} engine={engine} home={HOME} box={box}
      evidence={{cups:[{id:TABLE,subject:"cup",support:"dining_table",surface:"top",capturedAt:10200,
        fact:{kind:"relation",relation:cup}}]}}/>);
    const label = view.container.querySelector<HTMLElement>('[data-anchor="cup"]');
    expect(label).toBeVisible();
    const bounds = label!.getBoundingClientRect();
    // The head is .32 m wide and .3 m high: 58 by 54 px here.
    expect(bounds.right <= 714 - 29 || bounds.left >= 714 + 29 || bounds.bottom <= 492 || bounds.top >= 492 + 54).toBe(true);
  } finally {
    readBounds.mockRestore();
  }
});

it.each(["live","replay"] as const)("anchors the %s TV readback to the upper edge and keeps its graph values", mode => {
  const box = {width:390,height:270};
  const camera = new OrthographicCamera(-5,5,3,-3,1,100);
  camera.position.set(0,7,10);
  camera.lookAt(0,0,0);
  camera.updateMatrixWorld(true);
  const [device] = [...HOME.objects].find(([,object]) => object.type === "tv")!;
  const upperEdge: [number,number,number] = [2,1.34,0];
  const crown: [number,number,number] = [-2,1.65,0];
  const anchor: TwinEngine["anchor"] = (_,surface) => surface === "screen-top" ? upperEdge : [2,.94,0];
  const engine = {camera,anchor,cloidAnchor:()=>crown} as unknown as TwinEngine;
  const now = 1600;
  const source = "relay";
  const stamp = new Date(1000).toISOString();
  const power = updateLiveTwinPower(undefined,{id:device,online:true,twin:{power:"on"},matter:{},updatedAt:stamp,
    readback:{source,deviceId:device,at:stamp}});
  const signals = mode === "live" ? liveTwinSignals(power,[],new Set([device]),now) : recordedTwinSignals([
    {key:"power",seq:0,atMs:1000,playback:{url:"review",seconds:1},
      delivery:{id:0,seq:0,session:"session",event:"node_delivery",topic:"/device/changes",from:"devices",to:"world",
        issued_ms:1000,received_ms:1000,message:"",device_id:device,status:"confirmed",power:"on",state_source:source}},
    {key:"command",seq:1,atMs:1500,playback:{url:"review",seconds:1.5},
      delivery:{id:1,seq:1,session:"session",event:"node_delivery",topic:"/device/command",from:"act",to:"devices",
        issued_ms:1500,received_ms:1500,message:"TV 끄기 요청",device_id:device,status:"requested"}},
  ],device);
  const readBounds = vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockImplementation(function (this:HTMLElement) {
    return this.matches("[data-twin-change]") ? new DOMRect(0,0,150,34) : new DOMRect(0,0,box.width,box.height);
  });
  try {
    const view = render(<TwinChanges changes={[]} signals={signals} engine={engine} home={HOME} box={box} evidence={null}/>);
    const tag = view.container.querySelector('[data-twin-kind="power"]');
    expect(tag).toBeVisible();
    expect([...tag!.querySelectorAll("[data-graph-chips] > *")].map(chip=>chip.textContent)).toEqual([device,"power","=","on"]);
    expect(tag).toHaveTextContent("중계기 신호");
    const point = view.container.querySelector('[data-change-point][style*="visible"]');
    expect(Number(point?.getAttribute("cx"))).toBeCloseTo(projectThree(camera,box,upperEdge).x);
    expect(Number(point?.getAttribute("cy"))).toBeCloseTo(projectThree(camera,box,upperEdge).y);
    const command = view.container.querySelector('[data-twin-kind="device-command"]');
    if (mode === "replay") {
      expect(command).toBeVisible();
      expect(command).toHaveAttribute("data-anchor","cloid");
      expect([...command!.querySelectorAll("[data-graph-chips] > *")].map(chip=>chip.textContent)).toEqual(["act","turn_off",device]);
      expect(command).toHaveTextContent("기기 노드");
    }
  } finally {
    readBounds.mockRestore();
  }
});

it("links an observed placement to the rendered mug rim and projects again after the camera turns", () => {
  const box = {width:500,height:300};
  const camera = new OrthographicCamera(-5,5,3,-3,1,100);
  const turn = (x: number) => {
    camera.position.set(x,7,10);
    camera.lookAt(0,0,0);
    camera.updateMatrixWorld(true);
  };
  turn(0);
  const onDraw = vi.fn<(draw: () => void) => () => void>(() => () => {});
  const base: [number,number,number] = [1,0.75,2];
  const rim: [number,number,number] = [base[0],base[1]+.079,base[2]-.031];
  const engine = {camera, onDraw, contactPoints:()=>[base], anchor:() => null, cupRimAnchor:()=>rim} as unknown as TwinEngine;
  const change = {subject:"cup_1", relation:"placed_on", object:"dining_table", place:"kitchen"};
  const changes = sceneChanges([updateSceneChanges(undefined,1000,[change])],1500);
  const rect = vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockImplementation(function (this:HTMLElement) {
    if (this.matches("[data-twin-change]")) return new DOMRect(0,0,120,24);
    if (this.matches(".monitor-vision")) return new DOMRect(12,12,115,64);
    return new DOMRect(0,0,box.width,box.height);
  });
  try {
    const view = render(<div className="monitor-twin">
      <TwinChanges changes={changes} engine={engine} home={HOME} box={box}
        evidence={{cups:[{id:TABLE,subject:change.subject,support:"dining_table",surface:"top",capturedAt:1000,
          fact:{kind:"relation",relation:change}}]}} />
      <div className="monitor-vision" />
    </div>);
    const tag = view.container.querySelector("[data-twin-change]");
    const leader = view.container.querySelector("[data-change-leader]");
    expect(tag).toBeVisible();
    expect(tag).toHaveAttribute("data-anchor","cup_1");
    expect(tag).toHaveTextContent("컵");
    expect(tag).toHaveTextContent("위에 있다");
    expect(tag).toHaveTextContent("식탁");
    expect(Number(leader?.getAttribute("x1"))).toBeCloseTo(projectThree(camera,box,rim).x);
    expect(Number(leader?.getAttribute("y1"))).toBeCloseTo(projectThree(camera,box,rim).y);
    const before = Number(leader?.getAttribute("x1"));
    act(() => { turn(7); onDraw.mock.lastCall?.[0](); });
    expect(Number(leader?.getAttribute("x1"))).not.toBeCloseTo(before);
    expect(Number(leader?.getAttribute("x1"))).toBeCloseTo(projectThree(camera,box,rim).x);
    expect(Number(leader?.getAttribute("y1"))).toBeCloseTo(projectThree(camera,box,rim).y);
    view.rerender(<TwinChanges changes={[]} engine={engine} evidence={null} home={HOME} box={box}/>);
    expect(view.container.querySelector("[data-twin-change]")).toBeNull();
  } finally {
    rect.mockRestore();
  }
});

it("keeps reviewed cup anchors and shows the observed person posture even when the avatar disagrees", () => {
  const box = {width:500,height:300};
  const camera = new OrthographicCamera(-5,5,3,-3,1,100);
  camera.position.set(0,7,10);
  camera.lookAt(0,0,0);
  camera.updateMatrixWorld(true);
  const table: [number,number,number] = [1,.75,1];
  const sink: [number,number,number] = [-1.5,.7,1];
  const grip: [number,number,number] = [.5,1.05,2];
  const seat: [number,number,number] = [2,.45,-.5];
  const model = new Group();
  const engine = {camera, find:() => model, anchor:(_, surface) => surface === "seat" ? seat : null,
    contactPoints:id => [id === TABLE ? table : sink], cupGrip:() => grip,
    residentAnchor:() => [2,1,-.5],
    cupRimAnchor:(): [number,number,number] => [1,.85,1],
  } satisfies Pick<TwinEngine,"camera"|"find"|"anchor"|"contactPoints"|"cupGrip"|"residentAnchor"> & {cupRimAnchor:()=>[number,number,number]};
  const placed = {subject:"cup",relation:"placed_on",object:"dining_table",place:"kitchen"};
  const held = {subject:"person_1",relation:"holding",object:"cup_1",place:"kitchen"};
  const cloid = {...held,subject:GRAPH_ACTOR.id};
  const standing = {subject:"person_1",relation:"standing_at",object:"chair",place:"kitchen"};
  const sitting = {...standing,relation:"sitting_on"};
  const inside = {subject:"cup",relation:"inside",object:"sink",place:"kitchen"};
  const room = {subject:"sink",relation:"kitchen",object:"none",place:"kitchen"};
  const sceneAt = (ms: number, ...rows: SceneRelation[]) => {
    const base = ms >= 75233 ? sink : ms >= 59550 ? grip : table;
    engine.cupRimAnchor = () => [base[0],base[1]+.096,base[2]];
    return <TwinChanges changes={sceneChanges([updateSceneChanges(undefined,ms,rows)],ms)}
      engine={engine as unknown as TwinEngine} home={HOME} box={box}
      evidence={{residentReplay:{home:"mokryeon_180b",film:TAKE09_FILM,ms}}}/>;
  };
  const rect = vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockImplementation(function (this:HTMLElement) {
    return this.matches("[data-twin-change]") ? new DOMRect(0,0,120,24) : new DOMRect(0,0,box.width,box.height);
  });
  try {
    const view = render(sceneAt(8300, held, placed, {...placed,subject:"cup_1"}, room));
    const tags = () => [...view.container.querySelectorAll<HTMLElement>("[data-twin-change]")]
      .filter(tag => tag.style.visibility === "visible");
    const checkOnlyCup = (relation: string, at: [number,number,number]) => {
      expect(tags()).toHaveLength(1);
      expect(tags()[0]).toHaveTextContent(relation);
      expect(tags()[0]).toHaveAttribute("data-anchor","cup_1");
      const leader = [...view.container.querySelectorAll<SVGLineElement>("[data-change-leader]")]
        .find(line => line.style.visibility === "visible");
      const point = projectThree(camera,box,[at[0],at[1]+.096,at[2]]);
      expect(Number(leader?.getAttribute("x1"))).toBeCloseTo(point.x);
      expect(Number(leader?.getAttribute("y1"))).toBeCloseTo(point.y);
    };
    checkOnlyCup("위에 있다",table);
    view.rerender(sceneAt(25000, held, placed));
    checkOnlyCup("위에 있다",table);
    view.rerender(sceneAt(11300, standing, placed));
    const person = () => tags().find(tag => tag.dataset.anchor === "person_1");
    expect(person()).toHaveTextContent("의자 옆에 서 있다");
    const chips = () => [...person()!.querySelectorAll("[data-graph-chips] > *")].map(chip=>chip.textContent);
    expect(chips()).toEqual(["person_1","standing_at","chair"]);
    view.rerender(sceneAt(28200, {...standing,object:"floor"}));
    expect(person()).toHaveTextContent("바닥에 서 있다");
    expect(chips()).toEqual(["person_1","standing_at","floor"]);
    view.rerender(sceneAt(28372, {...standing,object:"dining_table"}));
    expect(chips()).toEqual(["person_1","standing_at","dining_table"]);
    view.rerender(sceneAt(28500, {...sitting,object:"couch"}));
    expect(person()).toHaveTextContent("소파에 앉아 있다");
    expect(tags()).toHaveLength(1);
    view.rerender(sceneAt(60000, placed, held, cloid, room));
    checkOnlyCup("들고 있다",grip);
    expect(tags()[0]).toHaveTextContent("CLOiD");
    expect(tags()[0]).toHaveAttribute("data-twin-change",expect.stringContaining(GRAPH_ACTOR.id));
    view.rerender(sceneAt(77780, cloid, placed, inside, room));
    checkOnlyCup("안에 있다",sink);
    view.rerender(sceneAt(80000, room));
    expect(tags()).toHaveLength(0);
  } finally {
    rect.mockRestore();
  }
});

/** The time the Vision panel sees (ms): it moves only after something has stayed under it for a moment. */
let dockClock = 0;
function settle(onDraw: {mock:{lastCall?:[() => void]}}) {
  dockClock += VISION_SETTLE_MS;
  act(() => { onDraw.mock.lastCall?.[0](); });
}

function dockStage(box: {width:number; height:number}) {
  dockClock = 0;
  const real = (name: string) => Object.getOwnPropertyDescriptor(HTMLElement.prototype,name)!;
  const saved = ["offsetWidth","offsetHeight","offsetLeft","offsetTop"].map(name => [name,real(name)] as const);
  const client = ["clientWidth","clientHeight"].map(name => [name,Object.getOwnPropertyDescriptor(Element.prototype,name)!] as const);
  const sizes: Record<string,number> = {offsetWidth:360,offsetHeight:202.5,offsetLeft:12,offsetTop:12};
  for (const [name] of saved) Object.defineProperty(HTMLElement.prototype,name,{configurable:true,
    get(this: HTMLElement) { return this.matches(".monitor-vision") ? sizes[name] : 0; }});
  Object.defineProperty(Element.prototype,"clientWidth",{configurable:true,get(this: Element) { return this.matches(".monitor-twin") ? box.width : 0; }});
  Object.defineProperty(Element.prototype,"clientHeight",{configurable:true,get(this: Element) { return this.matches(".monitor-twin") ? box.height : 0; }});
  const rect = vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockImplementation(function (this:HTMLElement) {
    return this.matches("[data-twin-change]") ? new DOMRect(0,0,120,24) : new DOMRect(0,0,box.width,box.height);
  });
  const clock = vi.spyOn(performance,"now").mockImplementation(() => dockClock);
  return () => {
    clock.mockRestore();
    rect.mockRestore();
    for (const [name,descriptor] of saved) Object.defineProperty(HTMLElement.prototype,name,descriptor);
    for (const [name,descriptor] of client) Object.defineProperty(Element.prototype,name,descriptor);
  };
}

it("moves the Vision panel off the robot to the top-right, with nothing to call out", () => {
  const box = {width:1159,height:784};
  const camera = new OrthographicCamera(-box.width/360,box.width/360,box.height/360,-box.height/360,1,100);
  camera.position.z = 10;
  camera.updateMatrixWorld(true);
  // In this flat view the floor (y = 0) is the middle row of the screen and 1 m is 180 px.
  const head = (x: number,y: number): [number,number,number] => [(x-box.width/2)/180,(box.height/2-y)/180,0];
  let robot = head(200,100);
  const onDraw = vi.fn<(draw: () => void) => () => void>(() => () => {});
  const engine = {camera,onDraw,cloidAnchor:() => robot,residentAnchor:() => null,requestRender:() => {}} as unknown as TwinEngine;
  const restore = dockStage(box);
  try {
    const view = render(<div className="monitor-twin">
      <TwinChanges changes={[]} engine={engine} evidence={null} home={HOME} box={box}/>
      <div className="monitor-vision" />
    </div>);
    const vision = view.container.querySelector<HTMLElement>(".monitor-vision")!;
    expect(vision.dataset.corner).toBe("top-left");
    settle(onDraw);
    expect(vision.dataset.corner).toBe("top-right");
    expect(vision.style.transform).toBe("translate(775px, 0px)");
    // The robot drives off: the panel has no reason to move again.
    robot = head(500,600);
    dockClock += 60_000;
    act(() => { onDraw.mock.lastCall?.[0](); });
    expect(vision.dataset.corner).toBe("top-right");
    view.unmount();
    expect(vision.style.transform).toBe("");
    expect(vision.dataset.corner).toBeUndefined();
  } finally {
    restore();
  }
});

it("shows a callout whose anchor the Vision panel was covering, by moving the panel away", () => {
  const box = {width:1159,height:784};
  const camera = new OrthographicCamera(-box.width/360,box.width/360,box.height/360,-box.height/360,1,100);
  camera.position.z = 10;
  camera.updateMatrixWorld(true);
  const rim: [number,number,number] = [(200-box.width/2)/180,(box.height/2-150)/180,0];
  const onDraw = vi.fn<(draw: () => void) => () => void>(() => () => {});
  const engine = {camera,onDraw,contactPoints:()=>[[0,0,0]],anchor:() => null,cupRimAnchor:() => rim,cloidAnchor:() => null,
    residentAnchor:() => null,requestRender:() => {}} as unknown as TwinEngine;
  const change = {subject:"cup_1", relation:"placed_on", object:"dining_table", place:"kitchen"};
  const changes = sceneChanges([updateSceneChanges(undefined,1000,[change])],1500);
  const restore = dockStage(box);
  try {
    const view = render(<div className="monitor-twin">
      <TwinChanges changes={changes} engine={engine} home={HOME} box={box}
        evidence={{cups:[{id:TABLE,subject:change.subject,support:"dining_table",surface:"top",capturedAt:1000,
          fact:{kind:"relation",relation:change}}]}} />
      <div className="monitor-vision" />
    </div>);
    settle(onDraw);
    expect(view.container.querySelector<HTMLElement>(".monitor-vision")!.dataset.corner).toBe("top-right");
    const tag = view.container.querySelector<HTMLElement>("[data-twin-change]");
    expect(tag).toBeVisible();
    expect(tag).toHaveAttribute("data-anchor","cup_1");
  } finally {
    restore();
  }
});

it("moves the Vision panel off the work the robot is facing, not only off the robot itself", () => {
  const box = {width:1159,height:784};
  const camera = new OrthographicCamera(-box.width/360,box.width/360,box.height/360,-box.height/360,1,100);
  // The floor (y = 0) is 180 px above the middle row here: the work surface in front of the robot lies under the panel's corner.
  camera.position.set(0,-1,10);
  camera.updateMatrixWorld(true);
  const across = (x: number) => (x-box.width/2)/180;
  const onDraw = vi.fn<(draw: () => void) => () => void>(() => () => {});
  const engine = {camera,onDraw,cloidAnchor:(): [number,number,number] => [across(600),1.2,0],cloidView:(): [number,number] => [across(200),0],
    residentAnchor:() => null,requestRender:() => {}} as unknown as TwinEngine;
  const restore = dockStage(box);
  try {
    const view = render(<div className="monitor-twin">
      <TwinChanges changes={[]} engine={engine} evidence={null} home={HOME} box={box}/>
      <div className="monitor-vision" />
    </div>);
    settle(onDraw);
    expect(view.container.querySelector<HTMLElement>(".monitor-vision")!.dataset.corner).toBe("top-right");
  } finally {
    restore();
  }
});

it("does not move the Vision panel for CLOiD's work or a callout whose anchor is out of the shot (09 at 33 s)", () => {
  const box = {width:1159,height:904};
  const camera = new OrthographicCamera(-box.width/360,box.width/360,box.height/360,-box.height/360,1,100);
  // The floor (y = 0) is 180 px above the middle row here.
  camera.position.set(0,-1,10);
  camera.updateMatrixWorld(true);
  const at = (x: number,y: number): [number,number,number] => [(x-box.width/2)/180,(box.height/2-y)/180-1,0];
  const onDraw = vi.fn<(draw: () => void) => () => void>(() => () => {});
  // The living shot after the cut: CLOiD stays at the table above and left of the shot, its view reaching into the top-left
  // corner, and the cup it looked at is just past the left edge.
  const engine = {camera,onDraw,contactPoints:()=>[[0,0,0]],anchor:() => null,cupRimAnchor:() => at(-5,60),
    cloidAnchor:() => at(-130,-40),cloidView:(): [number,number] => [at(0,0)[0],0],residentAnchor:() => null,
    find:() => null,requestRender:() => {}} as unknown as TwinEngine;
  const change = {subject:"cup_1", relation:"placed_on", object:"dining_table", place:"kitchen"};
  const changes = sceneChanges([updateSceneChanges(undefined,1000,[change])],1500);
  const restore = dockStage(box);
  try {
    const view = render(<div className="monitor-twin">
      <TwinChanges changes={changes} engine={engine} home={HOME} box={box}
        evidence={{cups:[{id:TABLE,subject:change.subject,support:"dining_table",surface:"top",capturedAt:1000,
          fact:{kind:"relation",relation:change}}]}} />
      <div className="monitor-vision" />
    </div>);
    settle(onDraw);
    settle(onDraw);
    expect(view.container.querySelector<HTMLElement>(".monitor-vision")!.dataset.corner).toBe("top-left");
  } finally {
    restore();
  }
});

it("does not move the Vision panel onto a TV screen to clear a resident who is only a little under it", () => {
  const box = {width:1159,height:904};
  const camera = new OrthographicCamera(-box.width/360,box.width/360,box.height/360,-box.height/360,1,100);
  camera.position.z = 10;
  camera.updateMatrixWorld(true);
  // In this flat view the floor (y = 0) is the middle row of the screen and 1 m is 180 px.
  const at = (x: number,y: number): [number,number,number] => [(x-box.width/2)/180,(box.height/2-y)/180,0];
  const tv = [...HOME.objects].find(([,object]) => object.type === "tv")![0];
  // The TV's picture lies under the top-right corner: 220 x 140 px around (990, 110).
  const screen = new Group();
  const panel = new Mesh(new BoxGeometry(220/180,140/180,.05));
  panel.name = `${tv}_panel`;
  panel.position.set(...at(990,110));
  screen.add(panel);
  const onDraw = vi.fn<(draw: () => void) => () => void>(() => () => {});
  const engine = {camera,onDraw,cloidAnchor:() => null,residentAnchor:() => at(390,150),find:(id: string) => id === tv ? screen : null,
    requestRender:() => {}} as unknown as TwinEngine;
  const restore = dockStage(box);
  try {
    const view = render(<div className="monitor-twin">
      <TwinChanges changes={[]} engine={engine} evidence={null} home={HOME} box={box}/>
      <div className="monitor-vision" />
    </div>);
    settle(onDraw);
    settle(onDraw);
    expect(view.container.querySelector<HTMLElement>(".monitor-vision")!.dataset.corner).toBe("top-left");
  } finally {
    restore();
  }
});

// 2026-12-09 사용자 결정(09 1분 19초): 장면이 바뀌면 비전은 2.5초를 기다리지 않고 바로 자리를 고른다.
it("moves the Vision panel off CLOiD as soon as the twin cuts to a shot that puts CLOiD under it", () => {
  const box = {width:1159,height:784};
  const camera = new OrthographicCamera(-box.width/360,box.width/360,box.height/360,-box.height/360,1,100);
  camera.position.z = 10;
  camera.updateMatrixWorld(true);
  let robot: [number,number,number] = [(700-box.width/2)/180,(box.height/2-500)/180,0];
  const onDraw = vi.fn<(draw: () => void) => () => void>(() => () => {});
  const engine = {camera,onDraw,cloidAnchor:() => robot,residentAnchor:() => null,requestRender:() => {}} as unknown as TwinEngine;
  let film = 70_000;
  const restore = dockStage(box);
  try {
    const twin = (view: {azimuth:number; elevation:number; cx:number; cy:number; scale:number}) => <div className="monitor-twin">
      <TwinChanges changes={[]} engine={engine} evidence={null} home={HOME} box={box} clock={() => film} view={view} moveMs={0}/>
      <div className="monitor-vision" />
    </div>;
    const view = render(twin({azimuth:-60,elevation:34,cx:500,cy:300,scale:2}));
    const vision = view.container.querySelector<HTMLElement>(".monitor-vision")!;
    // The drive shot: the camera turns, and CLOiD where the drive starts is under the top-left corner.
    robot = [(200-box.width/2)/180,(box.height/2-100)/180,0];
    film = 79_200;
    view.rerender(twin({azimuth:-100,elevation:40,cx:640,cy:520,scale:1.5}));
    act(() => { onDraw.mock.lastCall?.[0](); });
    expect(vision.dataset.corner).toBe("top-right");
  } finally {
    restore();
  }
});

it("counts the Vision panel's waits in the film's time when a replay supplies it, not in wall time", () => {
  const box = {width:1159,height:784};
  const camera = new OrthographicCamera(-box.width/360,box.width/360,box.height/360,-box.height/360,1,100);
  camera.position.z = 10;
  camera.updateMatrixWorld(true);
  const robot: [number,number,number] = [(200-box.width/2)/180,(box.height/2-100)/180,0];
  const onDraw = vi.fn<(draw: () => void) => () => void>(() => () => {});
  const engine = {camera,onDraw,cloidAnchor:() => robot,residentAnchor:() => null,requestRender:() => {}} as unknown as TwinEngine;
  let film = 20_000;
  const restore = dockStage(box);
  try {
    const view = render(<div className="monitor-twin">
      <TwinChanges changes={[]} engine={engine} evidence={null} home={HOME} box={box} clock={() => film}/>
      <div className="monitor-vision" />
    </div>);
    const vision = view.container.querySelector<HTMLElement>(".monitor-vision")!;
    // A replay played slowly: a long time passes on the wall, almost none in the film.
    settle(onDraw);
    settle(onDraw);
    expect(vision.dataset.corner).toBe("top-left");
    film += VISION_SETTLE_MS;
    act(() => { onDraw.mock.lastCall?.[0](); });
    expect(vision.dataset.corner).toBe("top-right");
  } finally {
    restore();
  }
});
