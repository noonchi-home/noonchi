import { useLayoutEffect } from "react";
import type { XZ } from "../../../src/contract/plan";
import { LineDrawSvg } from "../components/ui/line-draw-svg";
import { mapProjection, planToPixel, type MapCamera, type OrthoCamera, type TwinEngine } from "../twin";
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
  useLayoutEffect(() => { engine?.setCloidRoute(route); }, [engine,route]);
  useLayoutEffect(() => () => engine?.setCloidRoute([]), [engine]);

  const name = `로봇 이동 목적지 · ${label}`;
  if (engine) return <span role="img" aria-label={name} data-cloid-route className="sr-only" />;

  const oriented = mapProjection(projection,cam);
  const path = routeArrowPath(route.map(point => toScreen(cam,box,planToPixel(oriented,point))));
  if (!path) return null;
  return <div role="img" aria-label={name} data-cloid-route
    className="pointer-events-none absolute inset-0 overflow-hidden">
    {lineLayers("route", path, 1).map(layer => <LineDrawSvg key={layer.tone} tone={layer.tone}
      path={layer.d} strokeWidth={layer.width} width={box.width} height={box.height} className="absolute inset-0 h-full w-full" />)}
  </div>;
}
