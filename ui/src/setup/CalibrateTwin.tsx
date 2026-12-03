// 폰 보정 화면 아래 실시간 트윈: 대시보드와 같은 구운 3D 트윈(Twin3D)에 /events의 맞춘 눈(eye)을 그대로 넣어(engine.setEye),
// 「여기서 시작」 뒤 폰 눈이 그 구간 시작 자리에서 영상처럼 움직이는지 본다. 추정 눈(맞춤 전·풀림)은 넣지 않아 원뿔이 숨는다.
// 카메라는 눈 주변 FOCUS_M 네모를 담고(눈 자리를 1m 칸으로 반올림해 걸음마다 흔들리지 않게), 눈이 없으면 그림 전체다.
// frozen(구간 끝 뒤 다음 재생 전)이면 오는 눈을 받지 않아 마지막 눈에 멈추고 「다음 구간 준비」를 보인다.
// place(걷기 길 영상의 지금 영상 시각 자리, calibrate-walk.ts)가 있으면 눈 자리는 그 자리이고 방향 · 숙임 · 높이만 폰 눈이다(렌더와 같은 자리).
import { useEffect, useMemo, useRef, useState } from "react";
import type { EyeEvent } from "../../../src/contract/events.ts";
import { Status, StatusIndicator, StatusLabel } from "../components/ui/status";
import { useEvents } from "../lib/use-events";
import { BAKE_VIEWS, planToPixel, Twin3D, useLayoutBox, type MapCamera, type TwinEngine } from "../twin";

/** 눈 주변으로 담는 네모 한 변(m). */
const FOCUS_M = 5;

/** 그림 픽셀 네모(가운데 cx·cy, 너비 w·높이 h)를 상자에 다 담는 카메라. */
export function fitCamera(box: { width: number; height: number }, cx: number, cy: number, w: number, h: number): MapCamera {
  return { cx, cy, scale: Math.min(box.width / Math.max(1, w), box.height / Math.max(1, h)) };
}

export function CalibrateTwin({ home, frozen = false, place = null }: { home: string; frozen?: boolean; place?: [number, number] | null }) {
  const box = useRef<HTMLDivElement>(null);
  const size = useLayoutBox(box);
  const v = BAKE_VIEWS[home];
  const [engine, setEngine] = useState<TwinEngine | null>(null);
  const [eye, setEye] = useState<EyeEvent | null>(null);
  useEvents((m) => { if (m.type === "eye" && !frozen) setEye(m.eye.estimated ? null : m.eye); });
  const px = place?.[0], py = place?.[1];
  const shown = useMemo<EyeEvent | null>(() => (eye && px !== undefined && py !== undefined ? { ...eye, position: [px, py] } : eye), [eye, px, py]);
  useEffect(() => { engine?.setEye(shown); }, [engine, shown]);
  const cx = shown ? Math.round(shown.position[0]) : null;
  const cy = shown ? Math.round(shown.position[1]) : null;
  const cam = useMemo<MapCamera | null>(() => {
    if (!v || size.width <= 0 || size.height <= 0) return null;
    if (cx === null || cy === null) return fitCamera(size, v.width / 2, v.height / 2, v.width, v.height);
    const side = FOCUS_M * (v.width / v.orthoScale);
    const [u, w] = planToPixel(v, [cx, cy]);
    return fitCamera(size, u, w, side, side);
  }, [v, size.width, size.height, cx, cy]);
  return <section ref={box} aria-label="실시간 트윈" className="relative aspect-video w-full overflow-hidden">
    {v && cam && <Twin3D home={home} box={size} view={cam} onEngine={setEngine} />}
    {frozen && <Status variant="warning" className="absolute left-3 top-3"><StatusIndicator/><StatusLabel>다음 구간 준비</StatusLabel></Status>}
  </section>;
}
