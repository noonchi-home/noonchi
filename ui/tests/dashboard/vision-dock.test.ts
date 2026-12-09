import { expect, it } from "vitest";
import { VISION_DWELL_MS, VISION_SETTLE_MS, VisionDock, cornerBox, standingBox } from "../../src/dashboard/vision-dock";

const stage = {width:1159,height:784};
const home = {x0:12,y0:12,x1:372,y1:214.5};
const robot = (x: number, y: number) => ({x0:x-30,y0:y-90,x1:x+30,y1:y+10,weight:3});
const person = (x: number, y: number) => ({x0:x-25,y0:y-110,x1:x+25,y1:y+10,weight:2});

it("has two places only: its own top-left corner and the mirrored top-right one", () => {
  expect(cornerBox("top-left",home,stage)).toEqual(home);
  expect(cornerBox("top-right",home,stage)).toEqual({x0:1159-372,y0:12,x1:1159-12,y1:214.5});
  // @ts-expect-error The panel never goes to the bottom of the twin.
  cornerBox("bottom-left",home,stage);
});

it("stays where it is while nothing important is under it", () => {
  const dock = new VisionDock();
  expect(dock.place(0,home,stage,[robot(700,400),person(900,600)])).toBeNull();
  expect(dock.corner).toBe("top-left");
  // Close by, but not under the panel.
  expect(dock.place(10,home,stage,[robot(430,150)])).toBeNull();
  expect(dock.corner).toBe("top-left");
});

it("moves to the top-right once the robot has stayed under it, and does not go back while that side stays clear", () => {
  const dock = new VisionDock();
  expect(dock.place(0,home,stage,[robot(200,150)])).toBe(VISION_SETTLE_MS);
  expect(dock.corner).toBe("top-left");
  expect(dock.place(VISION_SETTLE_MS,home,stage,[robot(200,150)])).toBeNull();
  expect(dock.corner).toBe("top-right");
  // The robot leaves the first corner: no reason to move again.
  dock.place(60_000,home,stage,[robot(700,400)]);
  expect(dock.corner).toBe("top-right");
});

it("does not move for something that only passes under it, such as a camera move sweeping the scene past", () => {
  const dock = new VisionDock();
  dock.place(0,home,stage,[robot(200,150)]);
  expect(dock.place(VISION_SETTLE_MS - 100,home,stage,[robot(700,400)])).toBeNull();
  // Covered again later: the wait starts over.
  expect(dock.place(VISION_SETTLE_MS + 50,home,stage,[robot(200,150)])).toBe(VISION_SETTLE_MS);
  expect(dock.corner).toBe("top-left");
});

// 2026-12-09 사용자 결정: 장면이 바뀔 때는 2.5초를 기다리지 않는다(09 1분 19초, 돌아가는 길 장면에서 출발한 CLOiD를 가렸다).
it("chooses its corner as soon as the camera reaches a new shot, and waits the usual time within a shot", () => {
  const dock = new VisionDock();
  const first = {id:1,moveMs:640};
  expect(dock.place(0,home,stage,[robot(700,400)],first)).toBeNull();
  // The new shot puts the robot under the panel: once the camera has arrived (640 ms), the panel moves.
  const drive = {id:2,moveMs:640};
  expect(dock.place(10_000,home,stage,[robot(200,150)],drive)).toBe(640);
  expect(dock.corner).toBe("top-left");
  expect(dock.place(10_640,home,stage,[robot(200,150)],drive)).toBeNull();
  expect(dock.corner).toBe("top-right");
  // Later in the same shot the robot drives under the panel: the usual wait.
  expect(dock.place(20_000,home,stage,[robot(950,150)],drive)).toBe(VISION_SETTLE_MS);
  expect(dock.corner).toBe("top-right");
});

it("moves at once at a cut that does not move the camera, and waits the usual time when the new shot covers only later", () => {
  const dock = new VisionDock();
  dock.place(0,home,stage,[robot(700,400)],{id:1,moveMs:0});
  expect(dock.place(5_000,home,stage,[robot(200,150)],{id:2,moveMs:0})).toBeNull();
  expect(dock.corner).toBe("top-right");
  const later = new VisionDock();
  later.place(0,home,stage,[robot(700,400)],{id:1,moveMs:0});
  later.place(5_000,home,stage,[robot(700,400)],{id:2,moveMs:0});
  expect(later.place(6_000,home,stage,[robot(200,150)],{id:2,moveMs:0})).toBe(VISION_SETTLE_MS);
  expect(later.corner).toBe("top-left");
});

it("holds a side for a while after moving, then asks to be checked again", () => {
  const dock = new VisionDock();
  dock.place(0,home,stage,[robot(200,150)]);
  dock.place(VISION_SETTLE_MS,home,stage,[robot(200,150)]);
  expect(dock.corner).toBe("top-right");
  const back = [robot(950,150)];
  expect(dock.place(VISION_SETTLE_MS + 300,home,stage,back)).toBe(VISION_DWELL_MS - 300);
  expect(dock.corner).toBe("top-right");
  expect(dock.place(VISION_SETTLE_MS + VISION_DWELL_MS,home,stage,back)).toBeNull();
  expect(dock.corner).toBe("top-left");
});

it("stays put when the other side would cover about as much, and when something stands right next to that side", () => {
  const dock = new VisionDock();
  const both = [robot(200,150),robot(950,150)];
  dock.place(0,home,stage,both);
  dock.place(VISION_SETTLE_MS,home,stage,both);
  expect(dock.corner).toBe("top-left");
  const near = new VisionDock();
  // The person stands at the edge of the top-right place: moving there would be covering them a step later.
  const beside = [robot(200,150),person(800,150)];
  near.place(0,home,stage,beside);
  near.place(VISION_SETTLE_MS,home,stage,beside);
  expect(near.corner).toBe("top-left");
});

it("moves to the side that covers clearly less when both cover something", () => {
  const dock = new VisionDock();
  const uneven = [robot(200,150),{x0:1100,y0:20,x1:1120,y1:40,weight:1}];
  dock.place(0,home,stage,uneven);
  dock.place(VISION_SETTLE_MS,home,stage,uneven);
  expect(dock.corner).toBe("top-right");
});

it("never moves onto a TV picture, however much its own corner covers (09 at 33 s with the 450 px panel)", () => {
  // Logged in 09 at 33 s: a sliver of CLOiD, its work and the cup callout under the left corner; the TV just under the right one.
  const big = {x0:12,y0:12,x1:462,y1:265};
  const wide = {width:1159,height:904};
  const tv = {x0:930,y0:237,x1:1122,y1:445,weight:2,never:true};
  const scene = [{x0:-63,y0:-129,x1:91,y1:119,weight:3},{x0:-16,y0:-28,x1:201,y1:221,weight:1},{x0:657,y0:260,x1:802,y1:554,weight:2},
    tv,{x0:633,y0:194,x1:826,y1:287,weight:2},{x0:21,y0:42,x1:231,y1:135,weight:2}];
  const dock = new VisionDock();
  dock.place(0,big,wide,scene);
  dock.place(VISION_SETTLE_MS,big,wide,scene);
  expect(dock.corner).toBe("top-left");
  // The same scene with the TV elsewhere: the panel does move.
  const away = new VisionDock();
  const moved = scene.map(subject => subject === tv ? {...tv,y0:500,y1:700} : subject);
  away.place(0,big,wide,moved);
  away.place(VISION_SETTLE_MS,big,wide,moved);
  expect(away.corner).toBe("top-right");
});

it("goes back to its own corner when the clock goes back, so a rewound replay starts as a fresh one does", () => {
  const dock = new VisionDock();
  dock.place(50_000,home,stage,[robot(200,150)]);
  dock.place(50_000 + VISION_SETTLE_MS,home,stage,[robot(200,150)]);
  expect(dock.corner).toBe("top-right");
  // Rewound to the start, with nothing under either side: back on the left, as when the replay is first opened.
  expect(dock.place(1000,home,stage,[robot(700,400)])).toBeNull();
  expect(dock.corner).toBe("top-left");
  // The dwell from before the rewind does not hold it there: covered, it moves after the settle wait alone.
  expect(dock.place(2000,home,stage,[robot(200,150)])).toBe(VISION_SETTLE_MS);
  expect(dock.place(2000 + VISION_SETTLE_MS,home,stage,[robot(200,150)])).toBeNull();
  expect(dock.corner).toBe("top-right");
});

it("boxes someone standing on the floor as wide as the base at the floor and only as wide as the head at the top", () => {
  // A tilted view: 100 px a metre, and a metre away from the camera is 50 px up the screen.
  const project = ([x,y,z]: readonly [number,number,number]) => ({x:x*100, y:300 - y*100 + z*50});
  const body = standingBox(project,[2,1.2,1],.3,.1);
  expect([body.x0,body.y0,body.x1,body.y1].map(n => Math.round(n * 1000) / 1000)).toEqual([170,225,230,365]);
  // The same body boxed at its base width all the way up would reach 10 px higher, over things it does not cover.
  expect(standingBox(project,[2,1.2,1],.3,.3).y0).toBeCloseTo(215);
});
