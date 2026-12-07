import { act, render } from "@testing-library/react";
import { OrthographicCamera } from "three";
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
