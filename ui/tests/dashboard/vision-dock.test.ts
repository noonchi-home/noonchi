import { expect, it } from "vitest";
import { VISION_DWELL_MS, VisionDock, cornerBox, standingBox } from "../../src/dashboard/vision-dock";

const stage = {width:1159,height:784};
const home = {x0:12,y0:12,x1:372,y1:214.5};
const robot = (x: number, y: number) => ({x0:x-30,y0:y-90,x1:x+30,y1:y+10,weight:3});
const person = (x: number, y: number) => ({x0:x-25,y0:y-110,x1:x+25,y1:y+10,weight:2});

it("mirrors the panel's own corner into the other three, keeping its margins", () => {
  expect(cornerBox("top-left",home,stage)).toEqual(home);
  expect(cornerBox("top-right",home,stage)).toEqual({x0:1159-372,y0:12,x1:1159-12,y1:214.5});
  expect(cornerBox("bottom-left",home,stage)).toEqual({x0:12,y0:784-214.5,x1:372,y1:784-12});
  expect(cornerBox("bottom-right",home,stage)).toEqual({x0:1159-372,y0:784-214.5,x1:1159-12,y1:784-12});
});

it("stays where it is while nothing important is under it", () => {
  const dock = new VisionDock();
  expect(dock.place(0,home,stage,[robot(700,400),person(900,600)])).toBeNull();
  expect(dock.corner).toBe("top-left");
  // Close by, but not under the panel.
  expect(dock.place(10,home,stage,[robot(430,150)])).toBeNull();
  expect(dock.corner).toBe("top-left");
});

it("moves off the robot to the first free corner, and does not go back while that one stays clear", () => {
  const dock = new VisionDock();
  dock.place(0,home,stage,[robot(200,150)]);
  expect(dock.corner).toBe("bottom-left");
  // The robot leaves the first corner: no reason to move again.
  dock.place(10_000,home,stage,[robot(700,400)]);
  expect(dock.corner).toBe("bottom-left");
});

it("skips corners that hold the person or a callout, and corners something stands right next to", () => {
  const dock = new VisionDock();
  dock.place(0,home,stage,[robot(200,150),person(200,700)]);
  expect(dock.corner).toBe("top-right");
  const other = new VisionDock();
  // The person stands just outside the bottom-left corner: moving there would be covering them again a step later.
  other.place(0,home,stage,[robot(200,150),person(400,640)]);
  expect(other.corner).toBe("top-right");
});

it("holds a corner for a moment after moving, then asks to be checked again", () => {
  const dock = new VisionDock();
  dock.place(1000,home,stage,[robot(200,150)]);
  expect(dock.corner).toBe("bottom-left");
  const wait = dock.place(1300,home,stage,[robot(200,700)]);
  expect(dock.corner).toBe("bottom-left");
  expect(wait).toBe(VISION_DWELL_MS - 300);
  expect(dock.place(1000 + VISION_DWELL_MS,home,stage,[robot(200,700)])).toBeNull();
  expect(dock.corner).toBe("top-left");
});

it("takes the corner that covers the least when every corner covers something, and keeps its place on a tie", () => {
  const dock = new VisionDock();
  const everywhere = [robot(200,150),{x0:0,y0:560,x1:1159,y1:784,weight:1},{x0:900,y0:20,x1:930,y1:60,weight:2}];
  dock.place(0,home,stage,everywhere);
  expect(dock.corner).toBe("top-right");
  const still = new VisionDock();
  still.place(0,home,stage,[{x0:0,y0:0,x1:1159,y1:784,weight:1}]);
  expect(still.corner).toBe("top-left");
});

it("boxes someone standing on the floor as wide as the base at the floor and only as wide as the head at the top", () => {
  // A tilted view: 100 px a metre, and a metre away from the camera is 50 px up the screen.
  const project = ([x,y,z]: readonly [number,number,number]) => ({x:x*100, y:300 - y*100 + z*50});
  const body = standingBox(project,[2,1.2,1],.3,.1);
  expect([body.x0,body.y0,body.x1,body.y1].map(n => Math.round(n * 1000) / 1000)).toEqual([170,225,230,365]);
  // The same body boxed at its base width all the way up would reach 10 px higher, over things it does not cover.
  expect(standingBox(project,[2,1.2,1],.3,.3).y0).toBeCloseTo(215);
});
