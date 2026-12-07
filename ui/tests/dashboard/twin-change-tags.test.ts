import { describe, expect, it } from "vitest";
import { sceneChanges, updateSceneChanges } from "../../src/dashboard/scene-graph";
import { routeArrowPath } from "../../src/dashboard/route-arrow";
import { placeChangeTag } from "../../src/dashboard/twin-change-layout";

const placement = {subject:"cup_1", relation:"placed_on", object:"dining_table", place:"kitchen"};
const holding = {subject:"person_1", relation:"holding", object:"cup_1", place:"kitchen"};
const television = {subject:"tv_1", relation:"turned_on", object:"none", place:"living_room"};

describe("world-anchored twin changes", () => {
  it("retains a change over repeated observations, expires it, and preserves exact node identities", () => {
    const first = updateSceneChanges(undefined, 1000, [placement, {...placement, subject:"cup_2"}, television]);
    const repeated = updateSceneChanges(first, 2000, [placement, {...placement, subject:"cup_2"}, television]);
    expect(sceneChanges([repeated], 4000).map(({row, since}) => [row.subject, since])).toEqual([
      ["cup_1", 1000], ["cup_2", 1000], ["tv_1", 1000],
    ]);
    expect(sceneChanges([repeated], 11000)).toEqual([]);
    const moved = updateSceneChanges(repeated, 12000, [holding, television]);
    expect(sceneChanges([moved], 12000).map(({row}) => [row.subject, row.relation, row.object]))
      .toEqual([["person_1", "holding", "cup_1"]]);
    expect(sceneChanges([moved], 11000)).toEqual([]);
  });

  it("keeps a substantive relation ahead of a newer room-only observation", () => {
    const first = updateSceneChanges(undefined, 1000, [placement]);
    const repeated = updateSceneChanges(first, 2000, [{subject:"chair", relation:"kitchen", object:"none", place:"kitchen"}, placement]);
    expect(sceneChanges([repeated], 2000).map(({row}) => row.subject)).toEqual(["cup_1","chair"]);
  });

  it("gives the tag a clear leader outside Vision and hides fully obscured targets", () => {
    const vision = {x0:12, y0:12, x1:174, y1:104};
    const size = {width:500, height:250};
    expect(placeChangeTag({x:90, y:80}, {width:130,height:26}, size, [vision])).toBeNull();
    const tag = placeChangeTag({x:140,y:115}, {width:130,height:26}, size, [vision]);
    expect(tag).not.toBeNull();
    expect(tag?.y0).toBeGreaterThan(vision.y1);
  });

  it("uses the last distinct part of the visible route to point the arrow", () => {
    expect(routeArrowPath([{x:0,y:0},{x:20,y:0},{x:20,y:20},{x:20,y:20}]))
      .toBe("M0,0L20,0L20,20M15,10L20,20L25,10");
    expect(routeArrowPath([{x:10,y:20},{x:10,y:20}])).toBe("");
  });
});
