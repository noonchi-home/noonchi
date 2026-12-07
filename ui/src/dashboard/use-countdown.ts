import { useCallback, useSyncExternalStore, type RefObject } from "react";
import { remainingSeconds } from "./user-fsm";

type FilmClock = { startMs: number; source: string; video: RefObject<HTMLVideoElement | null> };
const mediaEvents = ["timeupdate", "seeking", "seeked", "loadedmetadata", "pause", "ended"];

/** A frozen frame supplies its timestamp; ordinary playback follows the video element, including seeks. */
export function useCountdown(endMs: number | null, frameMs?: number, film?: FilmClock) {
  const start = film?.startMs, source = film?.source, video = film?.video;
  const frozen = frameMs !== undefined;
  const read = useCallback(() => {
    const el = video?.current;
    if (start !== undefined && el && el.readyState >= 1 && el.getAttribute("src") === source) {
      return remainingSeconds(endMs, start + el.currentTime * 1000);
    }
    return remainingSeconds(endMs, frameMs ?? Date.now());
  }, [endMs, frameMs, start, source, video]);
  const subscribe = useCallback((notify: () => void) => {
    if (endMs === null) return () => {};
    if (video) {
      const el = video.current;
      for (const event of mediaEvents) el?.addEventListener(event, notify);
      return () => { for (const event of mediaEvents) el?.removeEventListener(event, notify); };
    }
    if (frozen) return () => {};
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const left = endMs - Date.now();
      if (left > 0) timer = setTimeout(() => { notify(); schedule(); }, left % 1000 || 1000);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [endMs, frozen, video, source]);
  return useSyncExternalStore(subscribe, read);
}
