import type { SceneRelation } from "../../../src/contract/observe";
import { GRAPH_ACTOR } from "../../../src/world/vocab";
import { TAKE09_FILM } from "../../src/twin/3d/resident-replay";
import { act, render } from "@testing-library/react";
import { Group, OrthographicCamera } from "three";
import { expect, it, vi } from "vitest";
import { TwinChanges } from "../../src/dashboard/TwinChanges";
import { sceneChanges, updateSceneChanges } from "../../src/dashboard/scene-graph";
import type { TwinEngine } from "../../src/twin";
import { projectThree } from "../../src/twin/3d/view";
import { HOME, TABLE } from "./cup-run";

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
  const engine = {camera, onDraw, contactPoints:()=>[base], anchor:() => null} as unknown as TwinEngine;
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
    const rim: [number,number,number] = [base[0],base[1]+.096,base[2]];
    expect(Number(leader?.getAttribute("x1"))).toBeCloseTo(projectThree(camera,box,rim).x);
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
  } satisfies Pick<TwinEngine,"camera"|"find"|"anchor"|"contactPoints"|"cupGrip"|"residentAnchor">;
  const placed = {subject:"cup",relation:"placed_on",object:"dining_table",place:"kitchen"};
  const held = {subject:"person_1",relation:"holding",object:"cup_1",place:"kitchen"};
  const cloid = {...held,subject:GRAPH_ACTOR.id};
  const standing = {subject:"person_1",relation:"standing_at",object:"chair",place:"kitchen"};
  const sitting = {...standing,relation:"sitting_on"};
  const inside = {subject:"cup",relation:"inside",object:"sink",place:"kitchen"};
  const room = {subject:"sink",relation:"kitchen",object:"none",place:"kitchen"};
  const sceneAt = (ms: number, ...rows: SceneRelation[]) =>
    <TwinChanges changes={sceneChanges([updateSceneChanges(undefined,ms,rows)],ms)}
      engine={engine as unknown as TwinEngine} home={HOME} box={box}
      evidence={{residentReplay:{home:"mokryeon_180b",film:TAKE09_FILM,ms}}}/>;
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
    const tail = view.container.querySelector("polyline[data-change-tail][style*='visible']");
    expect(tail).toBeInTheDocument();
    view.rerender(sceneAt(28200, {...standing,object:"floor"}));
    expect(person()).toHaveTextContent("바닥에 서 있다");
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
