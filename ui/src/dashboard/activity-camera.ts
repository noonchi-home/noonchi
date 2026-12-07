import { useLayoutEffect, useState } from "react";
import { Box3, Vector3 } from "three";
import { planToPixel, residentPlacement, type MapCamera, type OrthoCamera, type TwinEngine, type TwinEvidence } from "../twin";
import { boundsOf, wideCamera, type Bounds, type Px } from "./camera";
import type { ActivityTarget } from "./recorded-twin-evidence";

export const ACTIVITY_CAMERA_MS = 640;

export function cameraForActivity({engine, view, box, whole, evidence, yaw}: {
  engine: Pick<TwinEngine,"find"|"anchor"> | null;
  view: OrthoCamera;
  box: {width: number; height: number};
  whole: Bounds | null;
  evidence: TwinEvidence & {activity: ActivityTarget | null};
  yaw?: number;
}): MapCamera | null {
  const target = evidence.activity;
  const object = engine && target && engine.find(target.id);
  if (!engine || !target || !object) return null;
  const bounds = new Box3().setFromObject(object);
  if (bounds.isEmpty()) return null;
  const subjects = [bounds];
  let framedResident = false;
  if (target.withResident) {
    const resident = residentPlacement(engine,evidence.resident,evidence.person ?? null);
    if (resident) {
      const [x,,z] = resident.at;
      const dx = Math.max(bounds.min.x-x,0,x-bounds.max.x);
      const dz = Math.max(bounds.min.z-z,0,z-bounds.max.z);
      if (Math.hypot(dx,dz) <= 1.3) {
        framedResident = true;
        if (resident.kind === "seated") {
          const footX = x + Math.sin(resident.heading)*.52, footZ = z + Math.cos(resident.heading)*.52;
          subjects.push(
            new Box3(new Vector3(x-.30,.40,z-.30),new Vector3(x+.30,1.42,z+.30)),
            new Box3(new Vector3(Math.min(x,footX)-.18,0,Math.min(z,footZ)-.18),
              new Vector3(Math.max(x,footX)+.18,.53,Math.max(z,footZ)+.18)),
          );
          const chair = evidence.resident && evidence.resident.id !== target.id && engine.find(evidence.resident.id);
          if (chair) {
            const seat = new Box3().setFromObject(chair);
            if (!seat.isEmpty()) subjects.push(seat);
          }
        } else {
          subjects.push(new Box3(new Vector3(x-.27,0,z-.27),new Vector3(x+.27,resident.kind === "located" ? .05 : 1.82,z+.27)));
        }
      }
    }
  }
  // Robot yaw and the registered oblique camera use different axes. Steps avoid framing noise within an observation.
  const azimuth = yaw !== undefined && Number.isFinite(yaw) ? 180 - Math.round(yaw/10)*10 : undefined;
  const projection = azimuth === undefined ? view : {...view,azimuth};
  const points: Px[] = [];
  for (const subject of subjects) {
    const {min,max} = subject.expandByScalar(framedResident ? .11 : .16);
    for (const x of [min.x,max.x]) for (const y of [min.y,max.y]) for (const z of [min.z,max.z]) {
      points.push(planToPixel(projection,[x,z],y));
    }
  }
  const visionWidth = Math.min(212,Math.max(110,box.width*.24));
  const visionBottom = Math.min(box.height*.3,visionWidth*9/16+16);
  const pad = framedResident && box.width >= 520 ? {top:18,right:visionWidth+24,bottom:20,left:16}
    : {top:visionBottom,right:16,bottom:20,left:16};
  const camera = wideCamera(projection,box,boundsOf(points),pad,whole,9,5.5);
  return {...camera,...(azimuth !== undefined && {azimuth})};
}

export function useRotatedActivity(engine: TwinEngine | null, camera: MapCamera | null): boolean {
  const [drawnRotated,setDrawnRotated] = useState(false);
  useLayoutEffect(() => {
    setDrawnRotated(false);
    return engine?.onView(view => setDrawnRotated(view.azimuth !== undefined));
  },[engine]);
  return drawnRotated || camera?.azimuth !== undefined;
}
