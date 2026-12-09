import { useLayoutEffect, useRef } from "react";
import { viz } from "../../../src/design/tokens.ts";
import { Status } from "../components/ui/status";
import { paintPoints, type FilmPointsNow } from "./film-points";
import { useBoxSize, type BoxSize } from "./fit";
import { WORDS } from "./words";

const W = WORDS.manual;

/** 폰이 WebXR로 준 자세에서 화면에 적는 값: 평면도 방향(도)과 기울기(도, 아래가 −). */
export interface XrPose { yaw_deg: number; pitch_deg: number }

/** 가장 가까운 도. 음수는 −로 적고 −0은 0이다. */
function degrees(value: number) {
  const whole = Math.round(value);
  return (whole < 0 ? "−" + -whole : String(whole || 0)) + "°";
}
/** 방향은 0°~359°로 적는다. */
const heading = (yaw: number) => degrees(Math.round(((yaw % 360) + 360) % 360) % 360);

/**
 * Vision 화면 위의 특징점 층: 따라간 모서리마다 점 하나, 왼쪽 아래에 점 개수와 그때 폰의 WebXR 자세(방향 · 기울기).
 * 다시 보기 영상(FilmPoints)과 라이브 영상(LivePoints)이 같이 쓴다. 영상 칸(부모, relative)을 꽉 채운다.
 * now는 지금 점, frame은 점을 찾은 그림 크기(없으면 그리지 않는다), pose는 폰 자세(모르면 null: 점 개수만 적는다).
 */
export function PointsLayer({ now, frame, pose }: { now: FilmPointsNow | null; frame: BoxSize | null; pose: XrPose | null }) {
  const area = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useBoxSize(area);
  const frameWidth = frame?.width, frameHeight = frame?.height;
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el || !frameWidth || !frameHeight) return;
    // 화면 픽셀 배율만큼 크게 그린다(칸 크기가 바뀔 때만 canvas 크기를 고친다: 고치면 그림이 지워진다)
    const ratio = window.devicePixelRatio || 1;
    const w = Math.round(size.width * ratio), h = Math.round(size.height * ratio);
    if (el.width !== w) el.width = w;
    if (el.height !== h) el.height = h;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    paintPoints(ctx, now, { width: frameWidth, height: frameHeight }, size, viz.point);
  }, [now, frameWidth, frameHeight, size.width, size.height]);
  // The box is measured from the first render, so the canvas has its size when the points arrive.
  return <div ref={area} aria-hidden="true" className="pointer-events-none absolute inset-0">
    {frame && <canvas ref={canvas} data-points className="absolute inset-0 size-full" />}
    {now && <Status variant="scrim" data-points-readout className="absolute bottom-1 left-1">
      {`${W.featurePoints} ${now.points.length}` + (pose ? ` · ${W.xrHeading} ${heading(pose.yaw_deg)} · ${W.xrPitch} ${degrees(pose.pitch_deg)}` : "")}
    </Status>}
  </div>;
}
