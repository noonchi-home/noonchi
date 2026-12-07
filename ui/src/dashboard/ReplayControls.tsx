import { Slider as BaseSlider } from "@base-ui/react/slider";
import { createContext, useContext, type ReactNode } from "react";
import { Button } from "../components/ui/button";
import { Slider } from "../components/ui/slider";
import { Status, StatusLabel } from "../components/ui/status";
import type { SessionController } from "./ManualSessionPane";
import { STATES, ATTRIBUTE_VALUES } from "../../../src/world/vocab";
import { lastWhere } from "./manual-timeline";
import type { EyePose } from "../../../src/contract/events";
import { WORDS } from "./words";
import type { recordedTvState } from "./recorded-twin-evidence";

/** The active twin renders the dashboard settings with its own playback and camera controls. */
export const TwinSettings = createContext<((controls?: ReactNode) => ReactNode) | null>(null);

export function TwinControls({children}: {children?: ReactNode}) {
  const settings = useContext(TwinSettings);
  return settings?.(children) ?? null;
}

export function RobotViewControls({eye, status, active, toggle, cameraSurface}: {
  eye: EyePose | null; status: string; active: boolean; toggle: () => void;
  cameraSurface?: {shown:boolean; side:boolean; toggle:()=>void; toggleSide:()=>void};
}) {
  const variant = eye && active ? "default" : "secondary";
  return <div className="flex flex-col items-start gap-1">
    <div className="flex items-center gap-2">
      <Button size="sm" variant={variant} disabled={!eye} aria-pressed={!!eye && active}
        title={eye && active ? "집 평면도 보기" : "로봇 1인칭 보기"} onClick={toggle}>로봇 1인칭</Button>
      <Status><StatusLabel>{cameraSurface?.shown ? "촬영 표면 · 상대 깊이" : status}</StatusLabel></Status>
    </div>
    {active && cameraSurface && <div role="group" aria-label="1인칭 보기 선택" className="flex flex-wrap gap-1">
      <Button size="sm" variant="outline" onClick={cameraSurface.toggle}>{cameraSurface.shown ? "등록 집 모델 보기" : "촬영 표면 3D 보기"}</Button>
      {cameraSurface.shown && <Button size="sm" variant="outline" onClick={cameraSurface.toggleSide}
        aria-pressed={cameraSurface.side}>옆에서 깊이 보기</Button>}
    </div>}
    {eye && active && !cameraSurface?.shown && <div role="group" aria-label="로봇 좌표와 각도" className="flex flex-wrap gap-1">
      <Status><StatusLabel>X {eye.position[0].toFixed(2)} m · Y {eye.height_m.toFixed(2)} m · Z {eye.position[1].toFixed(2)} m</StatusLabel></Status>
      <Status><StatusLabel>방향 {Math.round(eye.yaw_deg)}° · 기울기 {Math.round(eye.pitch_deg)}°</StatusLabel></Status>
    </div>}
  </div>;
}

function timestamp(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

export function ReplayControls({session, ms, duration}: {
  session: SessionController; ms: number; duration: number;
}) {
  return <div aria-label="영상 재생 제어" role="group" className="flex items-center gap-3 px-2 py-1">
    <Button size="sm" variant="outline" onClick={session.toggle}>{session.playing ? "일시정지" : "재생"}</Button>
    <Slider min={0} max={Math.max(1, duration)} disabled={!duration} value={Math.min(ms, duration)} step={100}
      onValueChange={value => session.seekFilmMs(typeof value === "number" ? value : value[0]!)}>
      <BaseSlider.Label className="sr-only">재생 시각</BaseSlider.Label>
    </Slider>
    <span className="shrink-0 tabular-nums">{timestamp(ms)} / {timestamp(duration)}</span>
  </div>;
}

export function ReplayFeedback({session, sha, ms, television}: {
  session: SessionController; sha: string; ms: number; television?: ReturnType<typeof recordedTvState>;
}) {
  const entities = session.space?.entities ?? [];
  const facts = entities.filter(e => ["cup", "cup-last-place", "tv", "seat", "resident", "detection"].includes(e.id));
  const labels = facts.map(e => e.label + (e.actorLabel ? " · " + e.actorLabel : ""));
  const frames = session.through.filter(e => e.recording?.ref.replace(/^sha256:/, "") === sha && e.recording.offsetMs <= ms);
  const spatial = lastWhere(frames, e => !!e.spatial)?.spatial;
  if (spatial && !facts.some(e => e.id === "cup" || e.id === "cup-last-place")) {
    for (const cup of spatial.objects) {
      const place = cup.place;
      if (cup.cls !== "cup" || cup.status === "gone" || !place || place.ref.replace(/^sha256:/, "") !== sha || place.offsetMs > ms) continue;
      if (Object.hasOwn(STATES, place.value)) labels.push("컵 · " + STATES[place.value as keyof typeof STATES].label);
    }
  }
  if (spatial && !facts.some(e => e.id === "resident" || e.id === "seat" || e.id === "detection")) {
    labels.push(spatial.person.visible ? "화면에 사람 있음" : "화면에 사람 없음");
  }
  if (!facts.some(e => e.id === "tv")) {
    const power = (relations: typeof frames[number]["relations"]) => relations?.find(r =>
      /^tv(?:_\d+)?$/.test(r.subject) && (r.relation === "turned_on" || r.relation === "turned_off"))?.relation;
    const last = lastWhere(frames, e => !!power(e.relations));
    const value = power(last?.relations);
    if (value === "turned_on" || value === "turned_off") labels.push("최근 관찰 · TV " + ATTRIBUTE_VALUES[value].label);
  }
  if (television) labels.push((television.initial ? "초기 트윈 · TV " : "가전 확인 · TV ") + WORDS.manual.power[television.value]);
  if (!session.phoneCommand && !labels.length) return null;
  return <div role="group" aria-label="기록된 상황" className="flex flex-wrap gap-1 px-2 py-1">
    {session.phoneCommand && <Status variant="brand" className="max-w-full whitespace-normal">
      <StatusLabel>{session.phoneCommand}</StatusLabel>
    </Status>}
    {[...new Set(labels)].map(label => <Status key={label}><StatusLabel>{label}</StatusLabel></Status>)}
  </div>;
}
