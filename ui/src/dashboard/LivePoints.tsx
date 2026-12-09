import { useEffect, useRef, useState } from "react";
import type { FilmPointsNow } from "./film-points";
import type { BoxSize } from "./fit";
import type { TrackAnswer, TrackRequest } from "./panels/feature-track-worker";
import { PointsLayer, type XrPose } from "./PointsLayer";

/** 그림을 읽어 따라가는 간격(ms): 다시 보기 영상의 점(points.json stepMs)과 같다. */
const STEP_MS = 100;
/** 따라갈 때 쓰는 그림 너비(px): 다시 보기 영상의 점과 같은 크기다. */
const SAMPLE_WIDTH = 320;

/** 지금 화면에 보이는 폰 카메라 그림(EyeVideo의 H.264 canvas나 MJPEG img). */
export type Picture = HTMLCanvasElement | HTMLImageElement;
export interface PointTracker {
  /** 회색 그림 한 장을 넣으면 지금 따라가는 점 자리(그 그림 px)를 준다. */
  step(gray: Uint8Array, width: number, height: number): Promise<{ x: number; y: number }[]>;
  close(): void;
}
/** 그림 읽기와 따라가기(시험은 대역을 넣는다). */
export interface LivePointsDeps {
  /** 그림을 size 크기의 회색 그림으로 읽는다. 아직 읽을 수 없으면 null. */
  read(picture: Picture, size: BoxSize): Uint8Array | null;
  /** 따라가는 일꾼. 일꾼을 못 쓰는 곳이면 null(점을 그리지 않는다). */
  tracker(): PointTracker | null;
}

/** 따라갈 때 쓰는 그림 크기: 너비 320, 같은 비율, 짝수 높이(scripts/replay-points.ts와 같다). 그림 크기가 없으면 null. */
export function sampleSize(frame: BoxSize): BoxSize | null {
  if (!(frame.width > 0 && frame.height > 0)) return null;
  return { width: SAMPLE_WIDTH, height: Math.round((SAMPLE_WIDTH * frame.height) / frame.width / 2) * 2 };
}

/** RGBA 픽셀을 밝기(8비트)로. */
export function grayOf(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = (rgba[j]! * 77 + rgba[j + 1]! * 150 + rgba[j + 2]! * 29) >> 8;
  return out;
}

function canvasReader(): LivePointsDeps["read"] {
  let canvas: HTMLCanvasElement | null = null;
  return (picture, size) => {
    canvas ??= document.createElement("canvas");
    if (canvas.width !== size.width) canvas.width = size.width;
    if (canvas.height !== size.height) canvas.height = size.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    try {
      ctx.drawImage(picture, 0, 0, size.width, size.height);
      return grayOf(ctx.getImageData(0, 0, size.width, size.height).data);
    } catch {
      // 아직 그릴 수 없는 그림(끊긴 스트림의 img)이면 이번 장은 건너뛴다
      return null;
    }
  };
}

function workerTracker(): PointTracker | null {
  if (typeof Worker !== "function") return null;
  const worker = new Worker(new URL("./panels/feature-track-worker.ts", import.meta.url), { type: "module" });
  let waiting: ((points: TrackAnswer["points"]) => void) | null = null;
  worker.onmessage = ({ data }: MessageEvent<TrackAnswer>) => {
    const done = waiting;
    waiting = null;
    done?.(data.points);
  };
  // 일꾼이 죽으면 답이 오지 않아 점이 그 자리에 멈춘다
  worker.onerror = (event) => console.warn("[live-points] 일꾼 오류, 특징점을 멈춰요:", event.message);
  return {
    step: (gray, width, height) => new Promise(done => {
      waiting = done;
      worker.postMessage({ gray, width, height } satisfies TrackRequest, [gray.buffer]);
    }),
    close: () => worker.terminate(),
  };
}

const BROWSER: LivePointsDeps = { read: canvasReader(), tracker: workerTracker };

/**
 * 라이브 Vision 위의 특징점: 폰이 WebXR 세션에서 보내는 카메라 그림을 초당 10번 읽어 모서리를 따라가고(일꾼), 점마다 하나씩 그린다.
 * 왼쪽 아래에는 점 개수와 폰이 WebXR로 보낸 지금 자세(eye: 방향 · 기울기)를 적는다. 폰 자리를 아직 모르면(eye null) 점 개수만 적는다.
 * 점은 그림에서 찾은 것이고 폰 자세 계산에는 쓰이지 않는다(src/shared/feature-track.ts). 앞 장의 답이 와야 다음 장을 읽는다.
 */
export function LivePoints({ picture, eye, deps = BROWSER }: { picture: () => Picture | null; eye: XrPose | null; deps?: LivePointsDeps }) {
  const [shown, setShown] = useState<{ now: FilmPointsNow; frame: BoxSize } | null>(null);
  const source = useRef(picture);
  source.current = picture;
  useEffect(() => {
    const tracker = deps.tracker();
    if (!tracker) return;
    let live = true, busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      const el = source.current();
      const size = el && sampleSize("naturalWidth" in el ? { width: el.naturalWidth, height: el.naturalHeight } : { width: el.width, height: el.height });
      const gray = el && size && deps.read(el, size);
      if (!gray) return;
      busy = true;
      void tracker.step(gray, size.width, size.height).then(points => {
        busy = false;
        if (live) setShown({ now: { points }, frame: size });
      });
    }, STEP_MS);
    return () => { live = false; clearInterval(timer); tracker.close(); };
  }, [deps]);
  return <PointsLayer now={shown?.now ?? null} frame={shown?.frame ?? null} pose={eye} />;
}
