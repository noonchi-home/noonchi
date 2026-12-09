import { visionPanelSize } from "../../src/dashboard/vision-panel";
import { BoxGeometry, Mesh, OrthographicCamera } from "three";
import { expect, it } from "vitest";
import { activityFurniture, cameraForActivity } from "../../src/dashboard/activity-camera";
import { BAKE_VIEWS, residentPlacement, type TwinEngine } from "../../src/twin";
import { homeIndexOf } from "../../src/dashboard/home";
import { placeCamera, projectThree } from "../../src/twin/3d/view";

const view = BAKE_VIEWS.mokryeon_180b!;
const box = {width:820,height:560};
const table = new Mesh(new BoxGeometry(.79,.75,1.44));
table.position.set(9.961,.375,3.924);
const engine: Pick<TwinEngine,"find"|"anchor"> = {
  find: id => id === "table" ? table : null,
  anchor: (id,surface) => id === "table" && surface === "top" ? [9.961,.75,3.924] : null,
};
const resident = {id:"table",posture:"standing" as const,label:"식탁",floor:[9.235,3.995] as const,faceSupport:true};
const home = homeIndexOf({plan:{rooms:[]},objects:[
  {id:"table",type:"dining_table",plan:{position:[9.961,3.924]}},
  {id:"sofa",type:"sofa",room:"living",plan:{position:[7.3864,9.8138]}},
  {id:"tv",type:"tv",room:"living",plan:{position:[11.4412,9.9068]}},
  {id:"armchair",type:"armchair",room:"living",plan:{position:[8.6218,8.041]}},
  {id:"coffee",type:"coffee_table",room:"living",plan:{position:[9.2324,9.9616]}},
  {id:"sink",type:"sink_counter",plan:{position:[6.3,3.31]}},
]},view);
const furniture = activityFurniture(view,home,engine);

it.each([{width:1159,height:900}, {width:390,height:270}])("holds the same living view for the sofa, TV, and standby robot at %j", viewport => {
  const inputs = [
    {focus:"table",resident:[10.29,7.85]},
    {focus:"sofa",resident:[8.35,8.85]},
    {focus:"tv",resident:[7.5,9.81]},
    {focus:"coffee",resident:[10.31,8.85],robot:[10.8,2.7]},
  ] satisfies {focus:string;resident?:[number,number];robot?:[number,number]}[];
  const shots = inputs.map(input => cameraForActivity({view,box:viewport,furniture,route:[],...input}));
  const [shot] = shots;
  for (const next of shots) expect(next).toEqual(shot);
  if (!shot) throw new Error("Missing living shot");
  const standby = cameraForActivity({view,box:viewport,furniture,route:[],focus:"tv",robot:[7.8,7.2]});
  expect(cameraForActivity({view,box:viewport,furniture,route:[],focus:"tv",robot:[7.8,7.2],robotWorking:true})).toEqual(standby);
  const camera = new OrthographicCamera();
  placeCamera(camera,view,standby,viewport);
  // The baked TV screen faces negative world X.
  expect(camera.getWorldDirection(camera.position.clone()).x).toBeGreaterThan(.25);
  const visionWidth = visionPanelSize(viewport).width;
  const points = [
    [11.408,.525,9.19],[11.408,1.343,10.623],
    [7.386,.5,8.76],[7.386,.5,10.86],
    [7.5,1.3,9.81],[7.8,1.9,7.2],[7.8,0,7.2],
  ] satisfies [number,number,number][];
  for (const point of points) {
    const screen = projectThree(camera,viewport,point);
    expect(screen.x).toBeGreaterThan(12);
    expect(screen.x).toBeLessThan(viewport.width - 12);
    expect(screen.y).toBeGreaterThan(12);
    expect(screen.y).toBeLessThan(viewport.height - 12);
    expect(screen.x > visionWidth + 12 || screen.y > visionWidth * 9/16 + 12).toBe(true);
  }
  if (viewport.width > 1000) {
    placeCamera(camera,view,shot,viewport);
    const sofa = projectThree(camera,viewport,[7.386,.5,9.81]);
    const tv = projectThree(camera,viewport,[11.408,.94,9.91]);
    // From 34° up the sofa and the TV stand closer on the screen than from 51°.
    expect(Math.hypot(sofa.x-tv.x,sofa.y-tv.y)).toBeGreaterThan(460);
  }
});

it("fits the active table and standing person from the dining camera", () => {
  const shot = cameraForActivity({view,box,furniture,focus:"table",route:[],resident:resident.floor});
  const shared = cameraForActivity({view,box,furniture,focus:null,route:[]});
  const camera = new OrthographicCamera();
  placeCamera(camera,view,shot,box);
  const feet = projectThree(camera,box,[9.235,0,3.995]);
  const head = projectThree(camera,box,[9.235,1.82,3.995]);
  expect(head.y).toBeGreaterThan(18);
  expect(head.x).toBeGreaterThan(box.width*.24+12);
  expect(feet.y).toBeLessThan(box.height-20);
  expect(shot.scale).toBeGreaterThan(shared.scale * 1.35);
  expect(Math.abs(shot.azimuth! - view.azimuth)).toBeGreaterThan(20);
});

it("looks from the one south side, turning at most 80° between the route and the areas, with the sink wall and floor readable", () => {
  const route: [number,number][] = [[9.3,4.5],[9.3,2.7],[6.6,2.7],[6.6,.9]];
  const inputs = [
    {focus:"table",route:[],robot:null},
    {focus:"sofa",route:[],robot:null},
    {focus:"sink",route,robot:route[1]},
    {focus:"sink",route:[],robot:[6.6,.9] as const},
  ];
  const shots = inputs.map(station => cameraForActivity({view,box,furniture,...station}));
  expect(shots.map(({azimuth,elevation}) => [azimuth,elevation])).toEqual([[-110,34],[-140,34],[-100,40],[-60,34]]);
  const stations = shots.map(shot => {
    const camera = new OrthographicCamera();
    placeCamera(camera,view,shot,box);
    return camera;
  });
  // Before, the camera stood south, north-west and east of the home in turn, so the home kept turning round.
  const headings = stations.map(camera => camera.position.clone().setY(0).sub({x:view.target[0],y:0,z:-view.target[1]}).normalize());
  for (const [index,direction] of headings.entries()) for (const next of headings.slice(index+1)) {
    expect(direction.angleTo(next) * 180 / Math.PI).toBeLessThanOrEqual(80.5);
  }
  const sinkCamera = stations[3]!;
  const sinkPoint = projectThree(sinkCamera,box,[6.15,.78,3.21]);
  const slope = -sinkCamera.getWorldDirection(sinkCamera.position.clone()).y;
  // 34° up, as every area shot: CLOiD from the side and the front of the basin.
  expect(slope).toBeGreaterThan(.5);
  expect(slope).toBeLessThan(.62);
  expect(sinkPoint.x).toBeGreaterThan(220);
  expect(sinkPoint.y).toBeGreaterThan(20);
  expect(sinkPoint.y).toBeLessThan(box.height-20);
});

it.each([{width:820,height:560}, {width:390,height:270}])("keeps both route ends and the full robot visible at %j", viewport => {
  const route: [number, number][] = [[11,2.7],[9.1,3.7],[6.3,3.31]];
  const at = (robot: [number, number]) => cameraForActivity({view,box:viewport,furniture,focus:"sink",route,robot});
  const shot = at([11,2.7]);
  expect(at([9.1,3.7])).toEqual(shot);
  expect(at([6.3,3.31])).toEqual(shot);
  const camera = new OrthographicCamera();
  placeCamera(camera,view,shot,viewport);
  for (const [x,z] of route) for (const height of [0,1.9]) {
    const point = projectThree(camera,viewport,[x,height,z]);
    expect(point.x).toBeGreaterThan(16);
    expect(point.x).toBeLessThan(viewport.width - 16);
    expect(point.y).toBeGreaterThan(20);
    expect(point.y).toBeLessThan(viewport.height - 20);
  }
});

it("faces an observed table from the representative side and gives measured floor coordinates priority", () => {
  const placement = residentPlacement(engine,resident,null);
  expect(placement).toMatchObject({kind:"standing",at:[9.235,0,3.995],heading:Math.atan2(9.961-9.235,3.924-3.995)});
  expect(residentPlacement(engine,resident,[10.6,4.1])).toMatchObject({kind:"standing",at:[10.6,0,4.1]});
});

it.each([
  {id:"table",robot:[9.3,4.5] as const,surface:[9.96,.75,3.92] as const},
  {id:"sink",robot:[6.7,3.5] as const,surface:[6.15,.78,3.21] as const},
])("tightens the robot's $id work shot while keeping the actor and work surface in view", ({id,robot,surface}) => {
  const viewport = {width:1159,height:1180};
  const input = {view,box:viewport,furniture,focus:id,route:[],robot};
  const wide = cameraForActivity(input);
  const work = cameraForActivity({...input,robotWorking:true});
  // The shot leaves the Vision panel's width free, so a wider panel loosens it: the 450 px panel still gives more than 1.25.
  expect(work.scale).toBeGreaterThan(wide.scale * 1.25);
  expect(work.elevation).toBe(34);
  const camera = new OrthographicCamera();
  placeCamera(camera,view,work,viewport);
  const [x,y,z] = surface;
  for (const point of [
    [x,y,z],[robot[0],0,robot[1]],[robot[0],1.8,robot[1]],
  ] satisfies [number,number,number][]) {
    const screen = projectThree(camera,viewport,point);
    expect(screen.x).toBeGreaterThan(240);
    expect(screen.x).toBeLessThan(viewport.width - 16);
    expect(screen.y).toBeGreaterThan(20);
    expect(screen.y).toBeLessThan(viewport.height - 20);
  }
});

const shotOf = (input: Parameters<typeof cameraForActivity>[0]) => {
  const shot = cameraForActivity(input);
  const camera = new OrthographicCamera();
  placeCamera(camera,input.view,shot,input.box);
  return {shot,at:(x: number,height: number,z: number) => projectThree(camera,input.box,[x,height,z])};
};

type Screen = {x: number; y: number};
/** The screen corners of the space an actor takes up, as the camera frames it. */
const standing = (at: (x: number,height: number,z: number) => Screen,[x,z]: readonly [number,number]) =>
  [-.55,.55].flatMap(dx => [-.55,.55].flatMap(dz => [0,1.9].map(height => at(x + dx,height,z + dz))));
const middleOf = (points: readonly Screen[]) => ({
  x:(Math.min(...points.map(p => p.x)) + Math.max(...points.map(p => p.x))) / 2,
  y:(Math.min(...points.map(p => p.y)) + Math.max(...points.map(p => p.y))) / 2,
});
/** True when the Vision panel covers none of the points from one of its two places, the top-left or the top-right corner. */
const leavesCorner = (points: readonly Screen[],viewport: {width: number; height: number}) => {
  const vision = visionPanelSize(viewport);
  const below = (p: Screen) => p.y > vision.height + 24;
  return points.every(p => below(p) || p.x > vision.width + 24) || points.every(p => below(p) || p.x < viewport.width - vision.width - 24);
};

it.each([
  {robot:[11.9,3.9] as const},
  {robot:[9.9,1.6] as const},
])("faces CLOiD across the table, so its eyes and the person at the table are both in the shot (robot at $robot)", ({robot}) => {
  const viewport = {width:1159,height:784};
  const {shot,at} = shotOf({view,box:viewport,furniture,focus:"table",route:[],resident:resident.floor,robot});
  const cloid = at(robot[0],0,robot[1]);
  const person = at(resident.floor[0],0,resident.floor[1]);
  const middle = at(9.961,0,3.924);
  // CLOiD looks at the table. The table is nearer the camera than CLOiD is, so CLOiD's front is turned to the camera.
  expect(middle.y).toBeGreaterThan(cloid.y + 40);
  expect(Math.abs(middle.x - cloid.x)).toBeLessThan((middle.y - cloid.y) * 1.6);
  expect(person.y).toBeGreaterThan(cloid.y + 40);
  for (const point of [cloid,at(robot[0],1.5,robot[1]),person,at(resident.floor[0],1.3,resident.floor[1]),at(9.961,.75,3.924)]) {
    expect(point.x).toBeGreaterThan(16);
    expect(point.x).toBeLessThan(viewport.width - 16);
    expect(point.y).toBeGreaterThan(20);
    expect(point.y).toBeLessThan(viewport.height - 20);
  }
  // Not from straight in front: a person across the table would stand between the camera and CLOiD.
  expect(Math.abs(cloid.x - middle.x)).toBeGreaterThan(60);
  expect(shot.elevation).toBe(34);
});

it("keeps the same dining shot while the resident walks in, sits down and leaves", () => {
  const input = {view,box:{width:1159,height:784},furniture,focus:"table",route:[],robot:[9.9,1.6] as const};
  const empty = cameraForActivity(input);
  // Before, the camera turned 70 degrees to show the front of whoever sat beside CLOiD's line of sight.
  for (const seat of [[9.235,3.995],[10.687,3.995],[9.961,5.0]] as const) {
    const shot = cameraForActivity({...input,resident:seat});
    expect(shot.azimuth).toBe(empty.azimuth);
    expect(shot.elevation).toBe(empty.elevation);
  }
});

it("keeps the dining view from the south while it already faces CLOiD, and otherwise turns to the side nearer the route view", () => {
  const at = (robot: readonly [number,number]) => cameraForActivity({view,box:{width:1159,height:784},furniture,focus:"table",route:[],robot});
  // From the standby at [10.8, 2.7] CLOiD's front is at -124 degrees, 14 from the dining view.
  expect(at([10.8,2.7]).azimuth).toBe(-110);
  // East of the table CLOiD's front is at -179: the two sides are -144 and 146, the route view -100.
  expect(at([11.9,3.9]).azimuth).toBe(-150);
});

it("shows the whole home from the route side when nothing in particular is going on", () => {
  const viewport = {width:1159,height:784};
  const {shot,at} = shotOf({view,box:viewport,furniture,focus:null,route:[]});
  expect(shot).toMatchObject({azimuth:-100,elevation:40});
  for (const [x,z] of [[9.961,3.924],[6.3,3.31],[7.3864,9.8138],[11.4412,9.9068]] as const) {
    const point = at(x,0,z);
    expect(point.x).toBeGreaterThan(16);
    expect(point.x).toBeLessThan(viewport.width - 16);
    expect(point.y).toBeGreaterThan(20);
    expect(point.y).toBeLessThan(viewport.height - 20);
  }
});

it("puts what is going on in the middle of the twin and leaves a top corner free for the Vision panel", () => {
  const viewport = {width:1180,height:915};
  const route: [number,number][] = [[9.3,4.5],[9.3,2.7],[6.6,2.7],[6.6,.9]];
  const drive = shotOf({view,box:viewport,furniture,focus:null,route,robot:route[0]!});
  const driven = route.flatMap(point => standing(drive.at,point));
  expect(middleOf(driven).x).toBeCloseTo(viewport.width / 2,0);
  expect(middleOf(driven).y).toBeCloseTo(viewport.height / 2,0);
  expect(leavesCorner(driven,viewport)).toBe(true);

  const robot = [11.9,3.9] as const;
  const dining = shotOf({view,box:viewport,furniture,focus:"table",route:[],resident:resident.floor,robot});
  // The dining area: the table and .48 m around it, as high as a person.
  const area = [9.086,10.836].flatMap(x => [2.724,5.124].flatMap(z => [0,1.9].map(height => dining.at(x,height,z))));
  const scene = [...area,...standing(dining.at,robot)];
  expect(middleOf(scene).x).toBeCloseTo(viewport.width / 2,0);
  expect(middleOf(scene).y).toBeCloseTo(viewport.height / 2,0);
  expect(leavesCorner([...standing(dining.at,robot),...standing(dining.at,resident.floor)],viewport)).toBe(true);
});

// 2026-12-09 사용자 지적(09 1분 20초): 돌아가는 길을 비전 옆에 붙여 두어 화면 왼쪽을 안 쓰는 방이 채웠다.
it("puts CLOiD's drive back to its standby spot in the middle of the twin, not beside the Vision panel (09 at 80 s)", () => {
  const viewport = {width:1158.625,height:904};
  // The walk 09 registers from the sink to the standby spot, from where the drive to the sink ended.
  const route: [number,number][] = [[6.6,.9],[6.6,.9],[7.35,.9],[7.35,2.7],[9.3,2.7],[9.3,7.2],[7.8,7.2]];
  const {shot,at} = shotOf({view,box:viewport,furniture,focus:null,route,robot:route[0]!,resident:[7.39,9.81]});
  const driven = route.flatMap(point => standing(at,point));
  expect(middleOf(driven).x).toBeCloseTo(viewport.width / 2,0);
  expect(middleOf(driven).y).toBeCloseTo(viewport.height / 2,0);
  // No smaller than the shot beside the panel was (1.42).
  expect(shot.scale).toBeGreaterThan(1.42);
  // CLOiD where the drive starts and where it ends leaves a top corner free; the line between may pass under the panel.
  expect(leavesCorner([...standing(at,route[0]!),...standing(at,route.at(-1)!)],viewport)).toBe(true);
});

it("keeps the dining shot still while CLOiD shifts a little, and keeps its own work shot", () => {
  const input = {view,box,furniture,focus:"table",route:[],resident:resident.floor};
  const shot = cameraForActivity({...input,robot:[11.9,3.9]});
  expect(cameraForActivity({...input,robot:[11.93,3.86]}).azimuth).toBe(shot.azimuth);
  const work = cameraForActivity({...input,robot:[9.3,4.5],robotWorking:true});
  expect(work.azimuth).toBe(-110);
});

it("frames a route without a resident who is far from it, and keeps one who stands beside it", () => {
  const viewport = {width:1159,height:784};
  const route: [number,number][] = [[9.3,2.7],[9.3,4.5]];
  const input = {view,box:viewport,furniture,focus:"table",route,robot:route[0]!};
  const alone = cameraForActivity(input);
  // On the sofa, five metres from the route: showing them would show half the home.
  expect(cameraForActivity({...input,resident:[7.5,9.81]})).toEqual(alone);
  const {at} = shotOf({...input,resident:[10.3,4.4]});
  const beside = at(10.3,0,4.4);
  expect(beside.x).toBeGreaterThan(16);
  expect(beside.x).toBeLessThan(viewport.width - 16);
  expect(beside.y).toBeGreaterThan(20);
  expect(beside.y).toBeLessThan(viewport.height - 20);
});

it("keeps the one route bearing for every route, so the home stays the same way up while the robot drives", () => {
  const viewport = {width:1159,height:784};
  const routes: [number,number][][] = [
    [[10.8,2.7],[9.3,2.7],[9.3,4.5]],
    [[9.3,4.5],[9.3,2.7],[6.6,2.7],[6.6,.9]],
    [[6.6,.9],[6.6,2.7],[9.3,2.7],[9.3,7.2],[7.8,7.2]],
  ];
  for (const route of routes) {
    const {shot,at} = shotOf({view,box:viewport,furniture,focus:null,route,robot:route[0]!});
    expect(shot).toMatchObject({azimuth:-100,elevation:40});
    for (const [x,z] of route) for (const height of [0,1.9]) {
      const point = at(x,height,z);
      expect(point.x).toBeGreaterThan(16);
      expect(point.x).toBeLessThan(viewport.width - 16);
      expect(point.y).toBeGreaterThan(20);
      expect(point.y).toBeLessThan(viewport.height - 20);
    }
    // CLOiD where the drive starts and ends leaves a top corner free. A long drive keeps the middle, so its line may pass under the panel.
    expect(leavesCorner([route[0]!,route.at(-1)!].flatMap(([x,z]) => [at(x,0,z),at(x,1.9,z)]),viewport)).toBe(true);
  }
});

it("fills the screen with a short route and where it leads, not with half the home", () => {
  const viewport = {width:1159,height:784};
  const route: [number,number][] = [[10.8,2.7],[10.2,3.4],[9.3,4.5]];
  const {shot,at} = shotOf({view,box:viewport,furniture,focus:"table",route,robot:route[0]!});
  // The home is drawn at 93 px a metre: before, this 2.3 m drive was shown 8.3 m wide.
  const metres = viewport.width / (shot.scale * view.width / view.orthoScale);
  expect(metres).toBeLessThan(6.2);
  expect(metres).toBeGreaterThan(4.5);
  // Both ends of the drive, the whole robot and the table it drives to.
  const seen = ([
    [10.8,0,2.7],[10.8,1.9,2.7],[9.3,0,4.5],[9.3,1.9,4.5],[9.961,.75,3.924],[9.961,.75,4.6],[10.3,.75,3.924],
  ] satisfies [number,number,number][]).map(([x,height,z]) => at(x,height,z));
  for (const point of seen) {
    expect(point.x).toBeGreaterThan(16);
    expect(point.x).toBeLessThan(viewport.width - 16);
    expect(point.y).toBeGreaterThan(20);
    expect(point.y).toBeLessThan(viewport.height - 20);
  }
  expect(leavesCorner(seen.slice(0,4),viewport)).toBe(true);
});
