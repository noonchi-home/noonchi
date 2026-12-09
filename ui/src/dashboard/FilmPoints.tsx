import { useEffect, useRef, useState, type RefObject } from "react";
import type { CameraTrack } from "../../../src/contract/camera-track.ts";
import { api } from "../lib/api";
import { replayResource, selectedReplay } from "../lib/replay-source";
import { filmPointsAt, parseFilmPoints, type FilmPointsNow } from "./film-points";
import { phoneAt } from "./native-pose";
import { PointsLayer, type XrPose } from "./PointsLayer";

/** 다시 보기 폴더의 파일 하나(path)를 받아 read로 읽은 값. 다시 보기가 아니거나 받지 못하면 null. */
function useReplayFile<T>(path: string | null, read: (json: unknown) => T | null): T | null {
  const [got, setGot] = useState<{ path: string; value: T | null } | null>(null);
  const reader = useRef(read);
  reader.current = read;
  const replay = selectedReplay();
  useEffect(() => {
    if (!path || !replay) return;
    let live = true;
    void api<unknown>(replayResource(path)).then(r => {
      if (live && r.ok) setGot({ path, value: reader.current(r.json) });
    }).catch(() => {});
    return () => { live = false; };
  }, [path, replay]);
  return replay && got && got.path === path ? got.value : null;
}

/**
 * 다시 보기 영상 위의 특징점(points.json, scripts/replay-points.ts)과 그 영상 시각에 녹화된 폰의 WebXR 자세(그 영상의 카메라 길).
 * 영상이 그리는 프레임마다 그 시각의 자리 · 자세로 옮긴다. 자세 기록이 없는 영상은 점 개수만 적는다.
 */
export function FilmPoints({ video, film }: { video: RefObject<HTMLVideoElement | null>; film: string | null }) {
  const data = useReplayFile(film && "/api/manual-learning/points/" + film, json => film ? parseFilmPoints(json, film) : null);
  const track = useReplayFile(film && "/api/phone/camera-track/" + film,
    json => (json as { track?: CameraTrack | null } | null)?.track?.points ?? null);
  const [shown, setShown] = useState<{ now: FilmPointsNow | null; pose: XrPose | null }>({ now: null, pose: null });
  useEffect(() => {
    const el = video.current;
    if (!el || !data) { setShown({ now: null, pose: null }); return; }
    const show = () => {
      const ms = el.currentTime * 1000;
      setShown({ now: filmPointsAt(data, ms), pose: track && phoneAt(track, ms) });
    };
    show();
    const events = ["timeupdate", "seeked", "loadeddata"];
    for (const event of events) el.addEventListener(event, show);
    let frame: number | undefined;
    const draw = () => { show(); frame = el.requestVideoFrameCallback(draw); };
    if (el.requestVideoFrameCallback) frame = el.requestVideoFrameCallback(draw);
    return () => {
      for (const event of events) el.removeEventListener(event, show);
      if (frame !== undefined) el.cancelVideoFrameCallback(frame);
      setShown({ now: null, pose: null });
    };
  }, [video, data, track]);
  return <PointsLayer now={shown.now} frame={data?.frame ?? null} pose={shown.pose} />;
}
