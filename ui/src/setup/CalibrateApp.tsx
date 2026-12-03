// 폰 보정 화면(/calibrate/): 실제 폰을 들고 영상을 찍은 자리에 서서 PC 영상의 카메라 움직임을 따라 하는 동안,
// 재생 중 250ms마다 영상 시각을 서버(POST /api/phone/camera-track/<sha>)로 보내 그때 폰 눈을 그 영상의 카메라 길로 남긴다.
// 「멈춤」은 멈춘 시각을 한 번 보낸다. 「시작」과 막대 이동마다 새 기록(run)이라 서버가 그 기록이 덮은 구간의 예전 점을 지운다.
// 구간: 좁은 방에서는 영상을 20초 구간(SEG_MS)으로 나눠 구간마다 다시 선다. 영상 아래 20초 칸마다 그 구간의 시작 자리(앞 구간 기록의 끝 점,
// 첫 칸은 영상 시작 자리)와 점 수를 보이고, 앞 구간 기록이 없으면 「앞 구간 먼저」다. 칸을 고르고 「여기서 시작」하면 3·2·1을 센 뒤
// 서버(POST …/<sha>/start)가 지금 폰 자세를 그 구간 시작 자리(src/shared/track-segment.ts)에 맞추고, 그 20초만 재생·기록한 뒤 멈추고 다음 칸을 고른다.
// 구간 끝에서 저절로 멈춘 뒤부터 다음 재생이 시작될 때까지(사용자가 다음 출발 자리로 걸어가는 동안) 옆 트윈은 폰 눈을 받지 않고 구간 끝 눈에 멈춘다(frozen).
// 영상 옆에는 대시보드와 같은 트윈에 지금 폰 눈을 그려(CalibrateTwin) 구간 시작 자리에서 제대로 움직이는지 본다.
// 걷기 길 영상(placements.json track video, GET …/<sha>의 replay)은 렌더처럼 눈 자리를 영상 시각 걷기 자리로 두고 방향만 폰에서 받는다.
// 칸 시작 자리도 그 칸 시각의 걷기 길 자리다(방향은 앞 칸 끝 점). 기록 파일에는 폰 눈 그대로 남는다(렌더는 이 영상에서 방향만 쓴다).
// 영상 목록·폰 상태는 GET /api/phone/camera-track을 1초마다, 시작 자리는 /api/phone/start-pose를 쓴다. 화면 배치는 시안 sketch-calibrate.html.
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CameraTrack, CameraTrackPhone, CameraTrackPoint, CameraTrackRecord, CameraTrackReplay, CameraTrackSegment, CameraTrackStart, CameraTrackVideo,
} from "../../../src/contract/camera-track.ts";
import { segmentStart, TRACK_SEG_MS } from "../../../src/shared/track-segment.ts";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "../components/ui/item";
import { Slider } from "../components/ui/slider";
import { Status, StatusIndicator, StatusLabel } from "../components/ui/status";
import { api } from "../lib/api";
import { useHealth } from "../lib/use-health";
import { onWalk, walkPlace } from "./calibrate-walk";
import { CalibrateTwin } from "./CalibrateTwin";
import { useWalkWay } from "./use-walk-way";

type Start = NonNullable<CameraTrackVideo["start"]>;
const TICK_MS = 250;
const POLL_MS = 1000;
/** 「여기서 시작」 뒤 재생까지 세는 초. */
const COUNT_FROM = 3;
/** 구간 길이(ms): 한 번에 따라 하는 영상 길이(녹화 재생의 칸과 같다). */
export const SEG_MS = TRACK_SEG_MS;
/** 구간 끝을 보는 간격(ms). */
const END_CHECK_MS = 50;
/** ms가 든 구간의 시작(ms). */
const segOf = (ms: number) => Math.floor(Math.max(0, ms) / SEG_MS) * SEG_MS;

let runs = 0;
/** 기록 한 번의 이름: 「시작」·막대 이동·구간 시작마다 새로. */
const newRun = () => `${Date.now().toString(36)}-${++runs}`;

/** 초 → 「m:ss.s」. */
function clock(seconds: number): string {
  const d = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 10));
  return `${Math.floor(d / 600)}:${((d % 600) / 10).toFixed(1).padStart(4, "0")}`;
}

/** 서버 시작 자리가 그 영상의 시작 자리와 같은가(1cm·0.5° 안). */
function sameStart(a: Start | null, b: Start | null): boolean {
  if (!a || !b) return false;
  const turn = Math.abs((((a.yaw_deg - b.yaw_deg) % 360) + 540) % 360 - 180);
  return Math.abs(a.position[0] - b.position[0]) <= 0.01 && Math.abs(a.position[1] - b.position[1]) <= 0.01 && turn <= 0.5;
}

/** 시작 자리 칸 글: 영상 시작 자리면 「이름 · 방향」, 기록 점이면 「그 점 시각 · 이름 · 방향」. */
function startText(seg: CameraTrackSegment | null, label: string | null): string {
  if (!seg) return "시작 자리 없음";
  const yaw = `${Math.round(seg.yaw_deg)}°`;
  if (seg.ms === null) return label ? `${label} · ${yaw}` : "";
  return [clock(seg.ms / 1000), label, yaw].filter(Boolean).join(" · ");
}

/** 초 → 「m:ss」(칸 제목). */
function mmss(ms: number): string {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 구간 at(ms)의 시작 자리: 첫 구간은 영상 시작 자리, 그다음은 앞 구간 안 기록의 마지막 점. 앞 구간 기록이 없으면 null(이어 붙일 자리가 없다). */
function cellStart(points: readonly CameraTrackPoint[], start: Start | null, at: number): CameraTrackSegment | null {
  if (at > 0 && !points.some((p) => p.ms > at - SEG_MS && p.ms <= at)) return null;
  return segmentStart(points, start, at);
}

const poseKey = (seg: CameraTrackSegment) => `${seg.position[0]},${seg.position[1]},${seg.yaw_deg}`;

const RECORD_TEXT: Record<NonNullable<CameraTrackRecord["reason"]>, string> = {
  no_eye: "폰 눈 없음", stale_eye: "폰 눈 없음", not_started: "여기서 시작 전",
};
const START_TEXT: Record<NonNullable<CameraTrackStart["reason"]>, string> = {
  no_eye: "폰 눈 없음", no_start: "시작 자리 없음",
};

export function CalibrateApp() {
  const home = useHealth()?.home?.id ?? null;
  const video = useRef<HTMLVideoElement>(null);
  const run = useRef(newRun());
  const [videos, setVideos] = useState<CameraTrackVideo[]>([]);
  const [phone, setPhone] = useState<CameraTrackPhone | null>(null);
  const [sha, setSha] = useState<string | null>(null);
  const [saved, setSaved] = useState<Start | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [last, setLast] = useState<CameraTrackRecord | null>(null);
  // 구간: 고른 구간 시작(ms, 재생 중에는 그대로), 그 영상의 기록 점, 세는 수, 세는 중인 구간, 구간 시작을 못 한 까닭, 재생 중인 구간 끝
  const [segAt, setSegAt] = useState(0);
  const segEnd = useRef<number | null>(null);
  /** 지금 재생·기록 중인가(멈춘 바로 그때 남은 250ms 기록을 막는다). */
  const rolling = useRef(false);
  const [track, setTrack] = useState<{ sha: string; points: CameraTrackPoint[]; replay?: CameraTrackReplay } | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const counting = useRef<{ sha: string; ms: number; timer: ReturnType<typeof setInterval> } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** 구간 끝에서 저절로 멈춘 뒤 다음 재생 전: 트윈이 폰 눈을 받지 않는다. */
  const [resting, setResting] = useState(false);
  const chosen = videos.find((v) => v.sha === sha) ?? null;
  const start = chosen?.start ?? null;
  const points = track && track.sha === sha ? track.points : [];
  const way = useWalkWay(home);
  const replay = track && track.sha === sha ? track.replay : undefined;
  /** 걷기 길 영상이면 영상 시각 ms의 걷기 길 자리, 아니면 null. */
  const placeAt = (ms: number) => walkPlace(replay, start, way, ms);
  const seg = onWalk(cellStart(points, start, segAt), placeAt(segAt));
  const durationMs = Math.round(duration * 1000);
  const cells = Array.from({ length: Math.ceil(durationMs / SEG_MS) }, (_, k) => {
    const at = k * SEG_MS;
    return { at, end: Math.min(at + SEG_MS, durationMs), start: onWalk(cellStart(points, start, at), placeAt(at)), points: points.filter((p) => p.ms >= at && p.ms < at + SEG_MS).length };
  });

  // 영상 목록·폰 상태: 1초마다
  useEffect(() => {
    let live = true;
    const read = () => void api<{ videos: CameraTrackVideo[]; phone: CameraTrackPhone }>("/api/phone/camera-track").then((r) => {
      if (!live || !r.ok || !r.json) return;
      setVideos(r.json.videos);
      setPhone(r.json.phone);
      setSha((now) => now ?? r.json!.videos[0]?.sha ?? null);
    }).catch(() => {});
    read();
    const timer = setInterval(read, POLL_MS);
    return () => { live = false; clearInterval(timer); };
  }, []);

  useEffect(() => {
    void api<{ start: Start | null }>("/api/phone/start-pose").then((r) => {
      const s = r.ok ? r.json?.start : null;
      setSaved(s ? { position: [s.position[0], s.position[1]], yaw_deg: s.yaw_deg } : null);
    }).catch(() => {});
  }, []);

  // 고른 영상의 기록 점: 멈춘 동안 다시 읽는다(구간 시작 자리)
  const pointCount = chosen?.points ?? 0;
  useEffect(() => {
    if (!sha || playing) return;
    let live = true;
    void api<{ track: CameraTrack | null; replay?: CameraTrackReplay }>(`/api/phone/camera-track/${sha}`).then((r) => {
      if (live && r.ok) setTrack({ sha, points: r.json?.track?.points ?? [], replay: r.json?.replay });
    }).catch(() => {});
    return () => { live = false; };
  }, [sha, playing, pointCount]);

  // 구간 시작 자리 이름(자리·방향마다 한 번 묻는다)
  const [labels, setLabels] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>());
  const wanted = [seg, ...cells.map((c) => c.start)].filter((x): x is CameraTrackSegment => x !== null);
  const wantedKey = wanted.map(poseKey).join(";");
  useEffect(() => {
    for (const w of wanted) {
      const key = poseKey(w);
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      void api<{ start: { label: string } | null }>("/api/phone/start-pose/preview", { position: w.position, yaw_deg: w.yaw_deg }).then((r) => {
        const name = r.ok ? r.json?.start?.label : null;
        if (name) setLabels((all) => ({ ...all, [key]: name }));
      }).catch(() => {});
    }
  }, [wantedKey]);
  const label = seg ? labels[poseKey(seg)] ?? null : null;

  const nowMs = () => Math.round((video.current?.currentTime ?? 0) * 1000);
  const send = useCallback((ms: number) => {
    if (!sha) return;
    const at = sha;
    void api<CameraTrackRecord>(`/api/phone/camera-track/${at}`, { ms, run: run.current }).then((r) => {
      if (!r.ok || !r.json) return;
      const result = r.json;
      setLast(result);
      setVideos((all) => all.map((v) => (v.sha === at ? { ...v, points: result.points } : v)));
    }).catch(() => {});
  }, [sha]);

  // 재생 중 250ms마다 영상 시각
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      if (!rolling.current) return;
      setTime(video.current?.currentTime ?? 0);
      send(nowMs());
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [playing, send]);

  // 구간 재생: 구간 끝에 닿으면 멈추고 끝 시각을 한 번 보낸 뒤 다음 구간을 고른다
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      const end = segEnd.current;
      if (end === null || nowMs() < end) return;
      segEnd.current = null;
      rolling.current = false;
      const el = video.current;
      el?.pause();
      if (el) el.currentTime = end / 1000;
      setPlaying(false);
      setResting(true);
      setTime(end / 1000);
      send(end);
      setSegAt(end < durationMs ? end : segOf(end - 1));
    }, END_CHECK_MS);
    return () => clearInterval(timer);
  }, [playing, send, durationMs]);

  // 세는 중이면 화면을 닫을 때 멈춘다
  useEffect(() => () => { if (counting.current) clearInterval(counting.current.timer); }, []);

  const cancelCount = () => {
    if (counting.current) clearInterval(counting.current.timer);
    counting.current = null;
    setCount(null);
  };
  const play = () => {
    const el = video.current;
    if (!el) return;
    run.current = newRun();
    segEnd.current = null;
    rolling.current = true;
    setFailed(null);
    setResting(false);
    void Promise.resolve(el.play()).catch(() => {});
    setPlaying(true);
  };
  const stop = () => {
    segEnd.current = null;
    rolling.current = false;
    video.current?.pause();
    setPlaying(false);
    setTime(video.current?.currentTime ?? 0);
    setSegAt(segOf(nowMs()));
    send(nowMs());
  };
  const seek = (value: number | readonly number[]) => {
    const ms = Array.isArray(value) ? value[0]! : (value as number);
    if (video.current) video.current.currentTime = ms / 1000;
    setTime(ms / 1000);
    setSegAt(segOf(ms));
    run.current = newRun();
  };
  const pick = (at: number) => {
    if (playing || counting.current) return;
    if (video.current) video.current.currentTime = at / 1000;
    setTime(at / 1000);
    setSegAt(at);
    setFailed(null);
    run.current = newRun();
  };
  const choose = (next: string) => {
    if (next === sha) return;
    if (playing) { video.current?.pause(); setPlaying(false); }
    cancelCount();
    setSha(next);
    setLast(null);
    setFailed(null);
    setTime(0);
    setSegAt(0);
  };
  const putStart = () => {
    if (!start) return;
    void api<{ start: Start | null }>("/api/phone/start-pose", { position: start.position, yaw_deg: start.yaw_deg }).then((r) => {
      const s = r.ok ? r.json?.start : null;
      if (s) setSaved({ position: [s.position[0], s.position[1]], yaw_deg: s.yaw_deg });
    }).catch(() => {});
  };
  // 세기가 끝나면: 서버가 지금 폰 자세를 구간 시작 자리에 맞추고, 맞췄으면 그 시각부터 새 기록으로 재생한다(그 전에는 점을 보내지 않는다)
  const begin = (at: { sha: string; ms: number }) => {
    void api<CameraTrackStart>(`/api/phone/camera-track/${at.sha}/start`, { ms: at.ms }).then((r) => {
      const result = r.ok ? r.json : null;
      if (!result?.started) { setFailed(START_TEXT[result?.reason ?? "no_eye"]); return; }
      const el = video.current;
      if (!el) return;
      el.currentTime = at.ms / 1000;
      setTime(at.ms / 1000);
      run.current = newRun();
      segEnd.current = Math.min(at.ms + SEG_MS, durationMs);
      rolling.current = true;
      setResting(false);
      void Promise.resolve(el.play()).catch(() => {});
      setPlaying(true);
    }).catch(() => setFailed(START_TEXT.no_eye));
  };
  const startHere = () => {
    if (!sha || playing || counting.current) return;
    setFailed(null);
    let left = COUNT_FROM;
    setCount(left);
    const timer = setInterval(() => {
      left -= 1;
      if (left > 0) { setCount(left); return; }
      const at = counting.current;
      cancelCount();
      if (at) begin(at);
    }, 1000);
    counting.current = { sha, ms: segAt, timer };
  };

  return <main className="grid min-h-screen grid-cols-[minmax(0,1fr)_376px] items-start gap-6 p-6">
    <div className="flex min-w-0 flex-col gap-4">
      <div className="grid grid-cols-2 items-start gap-4">
        <video ref={video} src={sha ? `/api/manual-learning/video/${sha}.mp4` : undefined} className="aspect-video w-full" playsInline preload="metadata"
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
          onTimeUpdate={(e) => { if (!playing) { setTime(e.currentTarget.currentTime); setSegAt(segOf(Math.round(e.currentTarget.currentTime * 1000))); } }}
          onEnded={() => { if (playing) stop(); }}/>
        {home && <CalibrateTwin home={home} frozen={resting} place={placeAt(Math.round(time * 1000))}/>}
      </div>
      <div className="flex items-center gap-4">
        {playing ? <Button onClick={stop}>멈춤</Button> : <Button onClick={play} disabled={!sha || count !== null}>시작</Button>}
        <Button variant="outline" onClick={startHere} disabled={!seg || playing || count !== null}>{count ?? "여기서 시작"}</Button>
        <span>{clock(time)} / {clock(duration)}</span>
        <Slider className="flex-1" min={0} max={Math.max(1, Math.round(duration * 1000))} step={100} value={Math.round(time * 1000)} onValueChange={seek} aria-label="영상 시각"/>
      </div>
      <section aria-label="20초 구간" className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-2">
        {cells.map((c) => <Item key={c.at} asChild size="sm" variant={c.at === segAt ? "muted" : "default"}>
          <button type="button" aria-pressed={c.at === segAt} onClick={() => pick(c.at)}>
            <ItemContent>
              <ItemTitle>{mmss(c.at)}–{mmss(c.end)}</ItemTitle>
              <ItemDescription>{c.start ? [labels[poseKey(c.start)], `${Math.round(c.start.yaw_deg)}°`].filter(Boolean).join(" · ") : "앞 구간 먼저"}</ItemDescription>
            </ItemContent>
            <ItemActions>점 {c.points}</ItemActions>
          </button>
        </Item>)}
      </section>
    </div>
    <div className="flex flex-col gap-4">
      <section aria-label="영상 목록">
        <Card>
          <CardHeader><CardTitle>영상</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-1">
            {videos.map((v) => <Item key={v.sha} asChild size="sm" variant={v.sha === sha ? "muted" : "default"}>
              <button type="button" aria-pressed={v.sha === sha} onClick={() => choose(v.sha)}>
                <ItemContent><ItemTitle>{v.title}</ItemTitle></ItemContent>
                <ItemActions>점 {v.points}</ItemActions>
              </button>
            </Item>)}
          </CardContent>
        </Card>
      </section>
      <section aria-label="시작 자리">
        <Card>
          <CardHeader><CardTitle>시작 자리</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-3">
            <CardDescription>{startText(seg, label)}</CardDescription>
            <div className="flex items-center gap-3">
              <Button variant="outline" onClick={putStart} disabled={!start}>이 영상 시작 자리 넣기</Button>
              {sameStart(saved, start) && <span>넣음</span>}
            </div>
          </CardContent>
        </Card>
      </section>
      <section aria-label="폰">
        <Card>
          <CardHeader><CardTitle>폰</CardTitle></CardHeader>
          <CardContent className="flex flex-col items-start gap-2">
            <Status variant={phone?.connected ? "success" : "warning"}><StatusIndicator/><StatusLabel>{phone?.connected ? "연결됨" : "연결 안 됨"}</StatusLabel></Status>
            <Status variant={phone?.started ? "success" : "warning"}><StatusIndicator/><StatusLabel>{phone?.started ? "여기서 시작 완료" : "여기서 시작 전"}</StatusLabel></Status>
          </CardContent>
        </Card>
      </section>
      <section aria-label="기록">
        <Card>
          <CardHeader><CardTitle>기록</CardTitle></CardHeader>
          <CardContent className="flex flex-col items-start gap-2">
            <span>점 {chosen?.points ?? 0}</span>
            {failed
              ? <Status variant="warning"><StatusIndicator/><StatusLabel>{failed}</StatusLabel></Status>
              : last && (last.recorded
                ? <Status variant="success"><StatusIndicator live/><StatusLabel>기록 중</StatusLabel></Status>
                : <Status variant="warning"><StatusIndicator/><StatusLabel>{RECORD_TEXT[last.reason ?? "no_eye"]}</StatusLabel></Status>)}
          </CardContent>
        </Card>
      </section>
    </div>
  </main>;
}
