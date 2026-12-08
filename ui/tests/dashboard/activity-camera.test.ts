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
    expect(Math.hypot(sofa.x-tv.x,sofa.y-tv.y)).toBeGreaterThan(500);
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

it("uses four observable third-person bearings while keeping the sink wall and floor readable", () => {
  const route: [number,number][] = [[9.3,4.5],[9.3,2.7],[6.6,2.7],[6.6,.9]];
  const stations = [
    {focus:"table",route:[],robot:[9.3,4.5] as const},
    {focus:"sofa",route:[],robot:null},
    {focus:"sink",route,robot:route[1]},
    {focus:"sink",route:[],robot:[6.6,.9] as const},
  ].map(station => {
    const camera = new OrthographicCamera();
    placeCamera(camera,view,cameraForActivity({view,box,furniture,...station}),box);
    return camera;
  });
  const headings = stations.map(camera => camera.position.clone().setY(0).sub({x:view.target[0],y:0,z:-view.target[1]}).normalize());
  for (const [index,direction] of headings.entries()) for (const next of headings.slice(index+1)) {
    expect(direction.angleTo(next) * 180 / Math.PI).toBeGreaterThan(22);
  }
  const sinkCamera = stations[3]!;
  const sinkPoint = projectThree(sinkCamera,box,[6.15,.78,3.21]);
  const slope = -sinkCamera.getWorldDirection(sinkCamera.position.clone()).y;
  expect(slope).toBeGreaterThan(.82);
  expect(slope).toBeLessThan(.92);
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
  // The shot leaves the Vision panel's width free, so a wider panel loosens it: 360 px gives 1.28.
  expect(work.scale).toBeGreaterThan(wide.scale * 1.25);
  expect(work.elevation).toBeGreaterThan(53);
  expect(work.elevation).toBeLessThan(66);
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
