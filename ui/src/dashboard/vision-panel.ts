import type { BoxSize } from "./fit";

const MIN_WIDTH = 165;
const MAX_WIDTH = 318;
const WIDTH_RATIO = .36;
const ASPECT = 16 / 9;

export const visionPanelStyle = {
  width: `clamp(${MIN_WIDTH}px, ${100 * WIDTH_RATIO}%, ${MAX_WIDTH}px)`,
  aspectRatio: ASPECT,
};

export function visionPanelSize(box: BoxSize): BoxSize {
  const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, box.width * WIDTH_RATIO));
  return {width, height: width / ASPECT};
}
