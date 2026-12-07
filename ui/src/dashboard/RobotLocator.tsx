import { useMemo } from "react";
import type { EyePose } from "../../../src/contract/events";
import type { XZ } from "../../../src/contract/plan";
import { LineDrawSvg } from "../components/ui/line-draw-svg";
import { Status, StatusLabel } from "../components/ui/status";
import { fanRim, pathOf } from "../twin";
import { boundsOf } from "./camera";
import type { HomeIndex } from "./home";

const width = 128, height = 82, padding = 7;

/** The same registered X/Z coordinates drive the floor marker and the perspective camera. */
export function RobotLocator({home, eye, residentRoom}: {home: HomeIndex; eye: EyePose; residentRoom?: string | null}) {
  const floor = useMemo(() => {
    const bounds = boundsOf(home.rooms.flatMap(room => room.polygon));
    if (!bounds || bounds.x0 === bounds.x1 || bounds.y0 === bounds.y1) return null;
    const scale = Math.min((width - 2 * padding) / (bounds.x1 - bounds.x0), (height - 2 * padding) / (bounds.y1 - bounds.y0));
    const project = ([x,z]: XZ): XZ => [
      width / 2 + scale * (x - (bounds.x0 + bounds.x1) / 2),
      height / 2 + scale * (z - (bounds.y0 + bounds.y1) / 2),
    ];
    return {project, path:home.rooms.map(room => pathOf(room.polygon.map(project))).join("")};
  }, [home.rooms]);
  if (!floor) return null;
  const point = floor.project(eye.position);
  const direction = floor.project(fanRim(eye.position, eye.yaw_deg, 0));
  const angle = Math.atan2(direction[1] - point[1], direction[0] - point[0]);
  const wing = (offset: number, radius: number): XZ => [
    point[0] + radius * Math.cos(angle + offset), point[1] + radius * Math.sin(angle + offset),
  ];
  const arrow = pathOf([wing(0,8), wing(2.45,3.7), wing(-2.45,3.7)]);
  const roomId = home.roomAt(eye.position);
  const label = home.rooms.find(room => room.id === roomId)?.label;
  const resident = home.rooms.find(room => room.id === residentRoom);
  return <Status role="img" aria-label={`도면 위 로봇 위치와 방향 · ${label ?? "방 경계"}${resident ? " · 사람 관찰 " + resident.label : ""}`}
    className="pointer-events-none absolute bottom-2 left-2 flex flex-col items-start p-1">
    <div className="relative" style={{width, height}}>
      <LineDrawSvg width={width} height={height} path={floor.path} tone="roomEdge" strokeWidth={1}/>
      {resident && <LineDrawSvg className="absolute inset-0" width={width} height={height}
        path={pathOf(resident.polygon.map(floor.project))} tone="dimRoom"/>}
      <LineDrawSvg className="absolute inset-0" width={width} height={height} path={arrow} tone="routeCasing" strokeWidth={4}/>
      <LineDrawSvg className="absolute inset-0" width={width} height={height} path={arrow} tone="cloidFill" strokeWidth={2.5}/>
    </div>
    {label && <StatusLabel>로봇 · {label}</StatusLabel>}
    {resident && <StatusLabel>사람 관찰 · {resident.label}</StatusLabel>}
  </Status>;
}
