import { useLayoutEffect, useState } from "react";
import type { XZ } from "../../../src/contract/plan";
import { LineDrawSvg } from "../components/ui/line-draw-svg";
import { planToPixel, type MapCamera, type OrthoCamera, type TwinEngine } from "../twin";
import { projectThree } from "../twin/3d/view";
import { toScreen } from "./camera";
import type { BoxSize } from "./fit";
import { lineLayers } from "./marks";
import { routeArrowPath } from "./route-arrow";

export function TwinRoute({route, label, projection, cam, box, engine}: {
  route: readonly XZ[];
  label: string;
  projection: OrthoCamera;
  cam: MapCamera;
  box: BoxSize;
  engine: TwinEngine | null;
}) {
  const [path, setPath] = useState("");
  useLayoutEffect(() => {
    const draw = (view: MapCamera) => {
      const oriented = view.azimuth === undefined ? projection : {...projection, azimuth:view.azimuth};
      const camera = engine?.camera;
      setPath(routeArrowPath(route.map(([x,z]) => camera
        ? projectThree(camera, box, [x,0,z])
        : toScreen(view, box, planToPixel(oriented,[x,z])))));
    };
    draw(engine?.current() ?? cam);
    return engine?.onView(draw);
  }, [route, projection, cam, box, engine]);

  if (!path) return null;
  return <div role="img" aria-label={`로봇 이동 목적지 · ${label}`} data-cloid-route
    className="pointer-events-none absolute inset-0 overflow-hidden">
    {lineLayers("route", path, 1).map(layer => <LineDrawSvg key={layer.tone} tone={layer.tone}
      path={layer.d} strokeWidth={layer.width} width={box.width} height={box.height} className="absolute inset-0 h-full w-full" />)}
  </div>;
}
