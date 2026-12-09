import type { BoxSize } from "./fit";

// 2026-12-09 사용자가 고른 1.25배(전에는 트윈의 40%, 185~360px). 1.5배는 하는 일을 가운데에 두면 장면이 1/3로 작아졌다.
const MIN_WIDTH = 231.25;
const MAX_WIDTH = 450;
const WIDTH_RATIO = .5;
const ASPECT = 16 / 9;

export const visionPanelStyle = {
  width: `clamp(${MIN_WIDTH}px, ${100 * WIDTH_RATIO}%, ${MAX_WIDTH}px)`,
  aspectRatio: ASPECT,
};

export function visionPanelSize(box: BoxSize): BoxSize {
  const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, box.width * WIDTH_RATIO));
  return {width, height: width / ASPECT};
}
