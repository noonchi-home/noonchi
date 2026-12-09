// 다시 보기 영상의 물체 모양(<다시 보기 폴더>/seen.json, scripts/replay-detections.ts가 만든다): 영상 프레임마다 YOLO가 찾은 물체의 모양.
// Vision 화면은 영상 시각에 가장 가까운 프레임의 모양을 라이브와 같은 층(MaskLayer)으로 영상 위에 그린다.
import type { SeenEvent } from "../../../src/contract/events.ts";

export interface FilmSeen {
  version: 1;
  /** 영상 파일 sha256(16진 64자). */
  film: string;
  /** 프레임 간격(ms). frames[i]는 영상 시각 i × stepMs의 프레임이다. */
  stepMs: number;
  /** 감지한 프레임 크기(px). 모양 자리는 이 크기의 픽셀이다. */
  frame: { width: number; height: number };
  frames: SeenEvent["shapes"][];
}

/** 받은 값이 이 영상의 물체 모양 파일이면 그대로, 아니면 null. */
export function parseFilmSeen(value: unknown, film: string): FilmSeen | null {
  const data = value as Partial<FilmSeen> | null;
  return data && data.version === 1 && data.film === film && typeof data.stepMs === "number" && data.stepMs > 0 &&
    !!data.frame && data.frame.width > 0 && data.frame.height > 0 && Array.isArray(data.frames) ? data as FilmSeen : null;
}

const events = new WeakMap<FilmSeen, Map<number, SeenEvent>>();

/** 영상 시각 ms에 가장 가까운 프레임의 모양. 감지한 프레임 밖이면 null. 같은 프레임이면 같은 값을 돌려준다(층이 프레임이 바뀔 때만 다시 그린다). */
export function filmSeenAt(seen: FilmSeen | null, ms: number): SeenEvent | null {
  if (!seen || !Number.isFinite(ms)) return null;
  const index = Math.floor((ms + seen.stepMs / 2) / seen.stepMs);
  const shapes = seen.frames[index];
  if (index < 0 || !shapes) return null;
  let made = events.get(seen);
  if (!made) events.set(seen, made = new Map());
  let event = made.get(index);
  if (!event) {
    const at = index * seen.stepMs;
    made.set(index, event = { type: "seen", at_ms: at, frame_id: "film-" + index, captured_at_ms: at, frame: seen.frame, shapes });
  }
  return event;
}
