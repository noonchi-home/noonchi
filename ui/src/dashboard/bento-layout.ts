import { pageLayout, type PageLayout, type Rect } from "./layout";
import type { MascotImage } from "../lib/mascot-image";
import type { BoxSize } from "./fit";

export const SCENE = { pad: 16, gap: 16, left: 0.62, monitorMin: 304, visionMaxShare: 0.5, stackBelow: 720 } as const;

/**
 * Vision은 원본 영상(16:9) 높이까지 키우되 트윈보다 커지지 않는다(왼쪽 열의 절반까지).
 * 1280×848에서 Vision · 트윈이 400px씩이고 원본 위아래가 약 3%씩만 잘린다. 좁은 화면은 Vision, 트윈, 모니터를 차례대로 쌓는다.
 */
export function sceneLayout(view: BoxSize, mascot: MascotImage, aspect = 16 / 9): PageLayout & { trace: Rect } {
  const base = pageLayout(view, mascot);
  const { pad, gap } = SCENE;
  const width = Math.max(0, view.width - 2 * pad);
  const stacked = width < SCENE.stackBelow;
  const columnsWidth = width - gap;
  const left = stacked ? width : Math.min(Math.round(columnsWidth * SCENE.left), columnsWidth - SCENE.monitorMin);
  const mediaHeight = Math.max(0, view.height - 2 * pad - gap);
  const fit = Math.round(left / Math.max(aspect > 0 ? aspect : 16 / 9, 16 / 9));
  const video: Rect = { left: pad, top: pad, width: left, height: stacked ? fit : Math.min(fit, Math.floor(mediaHeight * SCENE.visionMaxShare)) };
  const twinTop = video.top + video.height + gap;
  const twin: Rect = stacked
    ? { left: pad, top: twinTop, width, height: Math.max(240, Math.round(width * 0.9), Math.min(460, Math.round(mediaHeight / 2))) }
    : { left: pad, top: twinTop, width: left, height: Math.max(0, view.height - pad - twinTop) };
  const trace: Rect = stacked
    ? { left: pad, top: twin.top + twin.height + gap, width, height: 480 }
    : { left: pad + left + gap, top: pad, width: width - left - gap, height: Math.max(0, view.height - 2 * pad) };
  const camPad = { left: 16, right: 16, top: 16, bottom: 36 };
  const focus = { left: twin.left + camPad.left, top: twin.top + camPad.top,
    width: Math.max(0, twin.width - camPad.left - camPad.right), height: Math.max(0, twin.height - camPad.top - camPad.bottom) };
  return { ...base, pad, gap, video, twin, trace, focus, camPad, blocked: [] };
}

/** 밤 반성 보기에서는 트윈이 왼쪽 열 전체(Vision 칸은 숨김), 오른쪽 칸 자리는 라이브 보기 그대로. 들어갈 때·나올 때만 바뀐다.
 *  좁은 화면(세로로 쌓는 배치)은 라이브 배치 그대로다. */
export function reflectionLayout(view: BoxSize, mascot: MascotImage, aspect = 16 / 9): PageLayout & { trace: Rect } {
  const live = sceneLayout(view, mascot, aspect);
  if (view.width - 2 * SCENE.pad < SCENE.stackBelow) return live;
  const twin: Rect = { left: live.video.left, top: live.video.top, width: live.video.width, height: Math.max(0, view.height - 2 * live.pad) };
  const { camPad } = live;
  const focus = { left: twin.left + camPad.left, top: twin.top + camPad.top,
    width: Math.max(0, twin.width - camPad.left - camPad.right), height: Math.max(0, twin.height - camPad.top - camPad.bottom) };
  return { ...live, twin, focus };
}
