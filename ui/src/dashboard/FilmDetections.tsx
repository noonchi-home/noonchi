import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { api } from "../lib/api";
import { replayResource, selectedReplay } from "../lib/replay-source";
import { filmSeenAt, parseFilmSeen, type FilmSeen } from "./film-seen";
import { useBoxSize } from "./fit";
import { MaskLayer } from "./MaskLayer";
import type { SeenEvent } from "../../../src/contract/events.ts";

/** 다시 보기 영상의 물체 모양 파일. 다시 보기가 아니거나 그 영상에 파일이 없으면 null. */
function useFilmSeen(film: string | null): FilmSeen | null {
  const [got, setGot] = useState<FilmSeen | null>(null);
  const replay = selectedReplay();
  useEffect(() => {
    setGot(null);
    if (!film || !replay) return;
    let live = true;
    void api<unknown>(replayResource("/api/manual-learning/seen/" + film)).then(r => {
      if (live && r.ok) setGot(parseFilmSeen(r.json, film));
    }).catch(() => {});
    return () => { live = false; };
  }, [film, replay]);
  return got;
}

/**
 * 다시 보기 영상 위의 YOLO 물체 모양과 이름표. 라이브 Vision과 같은 층(MaskLayer)이고, 영상이 그리는 프레임마다 그 시각의 모양으로 바꾼다.
 * 영상 칸(부모, relative)을 꽉 채운다.
 */
export function FilmDetections({ video, film }: { video: RefObject<HTMLVideoElement | null>; film: string | null }) {
  const area = useRef<HTMLDivElement>(null);
  const size = useBoxSize(area);
  const seen = useFilmSeen(film);
  const store = useMemo(() => {
    let event: SeenEvent | null = null;
    const listeners = new Set<() => void>();
    return {
      get: () => event,
      set(next: SeenEvent | null) {
        if (next === event) return;
        event = next;
        for (const listener of [...listeners]) listener();
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
  }, []);
  useEffect(() => {
    const el = video.current;
    if (!el || !seen) { store.set(null); return; }
    const show = () => store.set(filmSeenAt(seen, el.currentTime * 1000));
    show();
    const events = ["timeupdate", "seeked", "loadeddata"];
    for (const event of events) el.addEventListener(event, show);
    let frame: number | undefined;
    const draw = () => { show(); frame = el.requestVideoFrameCallback(draw); };
    if (el.requestVideoFrameCallback) frame = el.requestVideoFrameCallback(draw);
    return () => {
      for (const event of events) el.removeEventListener(event, show);
      if (frame !== undefined) el.cancelVideoFrameCallback(frame);
      store.set(null);
    };
  }, [video, seen, store]);
  // The box is measured from the first render, so the layer has its size when the shapes arrive.
  return <div ref={area} data-film-detections aria-hidden="true" className="pointer-events-none absolute inset-0">
    {seen && <MaskLayer seen={store} size={size} ceiling={0} />}
  </div>;
}
