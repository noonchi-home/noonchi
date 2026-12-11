import type { CameraView } from "../contract/observe.js";
import { rotate2, rotate3 } from "../shared/geometry.js";
import type { KeywordCamera } from "./photo-keywords.js";

export function photoKeywordCamera(view: CameraView | null, width: number, height: number): KeywordCamera | undefined {
  if (!view) return;
  const [fx, fy, xShift, yShift] = [view.projection[0], view.projection[5], view.projection[8], view.projection[9]];
  if (![fx, fy, xShift, yShift].every(Number.isFinite) || fx <= 0 || fy <= 0) return;
  // WebXR sees along -Z with +Y up. The worker uses pixel axes and plan coordinates [x, y, height].
  const direction = (axis: [number, number, number]): [number, number, number] => {
    const [x, up, z] = rotate3(view.orientation, axis);
    const [px, py] = rotate2(view.theta, [x, z]);
    return [px, py, up];
  };
  const [rx, ry, rh] = direction([1, 0, 0]);
  const [dx, dy, dh] = direction([0, -1, 0]);
  const [forwardX, forwardY, forwardHeight] = direction([0, 0, -1]);
  return { center: [view.origin[0], view.origin[2], view.origin[1]],
    axes: [[rx, dx, forwardX], [ry, dy, forwardY], [rh, dh, forwardHeight]],
    intrinsic: [[fx * width / 2, 0, (1 - xShift) * width / 2], [0, fy * height / 2, (1 + yShift) * height / 2], [0, 0, 1]],
    size: [width, height],
  };
}
