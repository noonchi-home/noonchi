import { BoxGeometry, Mesh, OrthographicCamera } from "three";
import { expect, it } from "vitest";
import { cameraForActivity } from "../../src/dashboard/activity-camera";
import { BAKE_VIEWS, residentPlacement, type TwinEngine } from "../../src/twin";
import { placeCamera, projectThree, between } from "../../src/twin/3d/view";

const view = BAKE_VIEWS.mokryeon_180b!;
const box = {width:820,height:560};
const table = new Mesh(new BoxGeometry(.79,.75,1.44));
table.position.set(9.961,.375,3.924);
const engine: Pick<TwinEngine,"find"|"anchor"> = {
  find: id => id === "table" ? table : null,
  anchor: (id,surface) => id === "table" && surface === "top" ? [9.961,.75,3.924] : null,
};
const resident = {id:"table",posture:"standing" as const,label:"식탁",floor:[9.235,3.995] as const,faceSupport:true};
const whole = {x0:180,y0:260,x1:1680,y1:1290};

it("fits the active table and standing person and preserves the robot's right side", () => {
  const evidence = {activity:{id:"table",withResident:true},resident};
  const shot = cameraForActivity({engine,view,box,whole,evidence,yaw:96.08})!;
  const camera = new OrthographicCamera();
  placeCamera(camera,view,shot,box);
  const robot = projectThree(camera,box,[10.8,0,2.7]);
  const feet = projectThree(camera,box,[9.235,0,3.995]);
  const head = projectThree(camera,box,[9.235,1.82,3.995]);
  expect(feet.x).toBeGreaterThan(robot.x);
  expect(head.y).toBeGreaterThan(18);
  expect(head.x).toBeLessThan(box.width-box.width*.24-12);
  expect(feet.y).toBeLessThan(box.height-20);
  expect(feet.y-head.y).toBeGreaterThan(box.height*.4);
  const fallback = cameraForActivity({engine,view,box,whole,evidence})!;
  expect(fallback.azimuth).toBeUndefined();
  const middle = between(fallback,shot,box,.5,view);
  expect(middle.azimuth).toBeGreaterThan(view.azimuth);
  expect(middle.azimuth).toBeLessThan(shot.azimuth!);
});

it("faces an observed table from the representative side and gives measured floor coordinates priority", () => {
  const placement = residentPlacement(engine,resident,null);
  expect(placement).toMatchObject({kind:"standing",at:[9.235,0,3.995],heading:Math.atan2(9.961-9.235,3.924-3.995)});
  expect(residentPlacement(engine,resident,[10.6,4.1])).toMatchObject({kind:"standing",at:[10.6,0,4.1]});
});
