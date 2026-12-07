import { useLayoutEffect, useState } from "react";
import type { RobotDestinationView } from "../../../src/contract/events";
import { planToPixel, type MapCamera, type OrthoCamera, type TwinEngine } from "../twin";
import { toScreen } from "./camera";
import type { BoxSize } from "./fit";

export function RobotDestination({destination, projection, cam, box, engine}: {
  destination: RobotDestinationView;
  projection: OrthoCamera;
  cam: MapCamera;
  box: BoxSize;
  engine: Pick<TwinEngine, "current" | "onView"> | null;
}) {
  const [drawn, setDrawn] = useState<MapCamera | null>(null);
  useLayoutEffect(() => {
    setDrawn(engine?.current() ?? null);
    return engine?.onView(setDrawn);
  }, [engine]);
  const [x, height, z] = destination.position;
  const view = drawn ?? cam;
  const oriented = view.azimuth === undefined ? projection : {...projection, azimuth:view.azimuth};
  const {x: left, y: top} = toScreen(view, box, planToPixel(oriented, [x, z], height));
  return <svg role="img" aria-label={`로봇 이동 목적지 · ${destination.label}`} data-robot-destination={destination.label}
    className="pointer-events-none absolute z-[11] size-9 -translate-x-1/2 -translate-y-full overflow-visible"
    style={{ left, top }} viewBox="0 0 36 36">
    <path d="M13 3H23V19H33L18 36L3 19H13Z" fill="var(--brand)"
      stroke="var(--paper)" strokeWidth="2.5" strokeLinejoin="round" />
  </svg>;
}
