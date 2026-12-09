import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PlanStep, PlanView } from "../../../src/contract/plan.ts";
import type { DayView } from "../../../src/contract/reflection.ts";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { Dialog } from "../components/ui/dialog";
import type { SeenStore } from "./masks";
import { useBoxSize, type BoxSize } from "./fit";
import type { HubState } from "../lib/hub";
import type { PageLayout, Rect } from "./layout";
import { MASCOT } from "../lib/mascot-image";
import { PreDrawing, useFontsLoaded, usePredecode, usePreDraw } from "./motion";
import { PhonePane, type PhoneSlot } from "./PhonePane";
import type { XrPose } from "./PointsLayer";
import { TwinControls, TwinSettings } from "./ReplayControls";
import { SettingsDialog } from "./SettingsDialog";
import { TraceTable } from "./TraceTable";
import type { MarkTone } from "./trace-marks";
import { TwinPane } from "./TwinPane";
import { WORDS } from "./words";
import { reflectionLayout, sceneLayout } from "./bento-layout";
import { FsmPane } from "./FsmPane";
import type { LeaveCompare } from "../../../src/contract/leave.ts";
import type { CompareDays } from "./SettingsDialog";
import type { FsmPaneState } from "./reflection";
import { RW } from "./reflection-words";
import { SystemStatePane } from "./SystemStatePane";
import { RecordedHome, type RecordedLayout } from "./RecordedHome";
import { ManualFilm, ManualSessionPane, type SessionController } from "./ManualSessionPane";
import { visionPanelStyle } from "./vision-panel";
import type { SystemStateView } from "./system-state";
import type { SceneRow } from "./scene-graph";

/** 대시보드 화면이 받는 것. 화면은 이것만 보고 배치·모양을 정한다. 입력창은 없다. */
export interface ScreenProps {
  /** 0 계획 전 지켜보기, n 계획 n번째 단계. */
  index: number;
  plan: PlanView | null;
  step: PlanStep | null;
  /** 서버와 실시간 연결: 이어짐 true, 끊김 false, 모름 null. */
  connected: boolean | null;
  /** 트윈 칸을 꽉 채우는 지도(3D 트윈). 함수면 화면 배치(지도 카메라 칸·가린 자리)를 받아 그린다. */
  map: ReactNode | ((layout: PageLayout) => ReactNode);
  /** 지도가 자체 트윈 제어와 함께 설정 창을 렌더한다. */
  mapProvidesSettings?: boolean;
  trace?: readonly TraceRow[];
  /** 지금 트윈에 그린 트레이스 줄 id → 그 표시 색(trace-marks.ts markTone). 트레이스 칸이 같은 색 점을 붙인다. */
  onTwin?: ReadonlyMap<string, MarkTone>;
  command?: string | null;
  onPhoneDelay?: (ms: number) => void;
  /** 지도가 첫 그림을 다 그렸는가. */
  mapReady: boolean;
  phone: PhoneSlot;
  /** 폰이 WebXR로 보낸 지금 눈 자세(없으면 null). 라이브 Vision의 특징점 옆에 방향 · 기울기로 적는다. */
  eye?: XrPose | null;
  /** 마지막 물체 모양(seen) 저장소. 대시보드 폰 칸의 마스크 층만 듣는다. */
  seen: SeenStore;
  hub: HubState;
  /** 시스템 날짜 상태(day 메시지). 설정 창 날짜 줄이 쓴다. */
  day?: DayView | null;
  /** 반성 화면이 도는 동안 누른 날의 날짜 상태(돌지 않으면 null). 설정 창이 그동안 하루 마치기를 막는다. */
  reflecting: DayView | null;
  /** 하루 마치기(설정 창 확인 뒤). 없으면 날짜 줄 단추가 없다. */
  onFinishDay?: (day: string) => void;
  /** 마지막 하루 마치기 요청이 실패했다. */
  finishFailed?: boolean;
  /** 늘면 설정 창을 다시 연다(하루 마치기가 반성 전에 막혔을 때). */
  finishReopen?: number;
  /** 밤 반성 보기: 있으면 트윈이 왼쪽 열 전체(Vision 숨김)이고 오른쪽 칸은 「FSM 바뀜」이다. */
  reflection?: { pane: FsmPaneState } | null;
  system: SystemStateView | null;
  sceneRows?: readonly SceneRow[] | null;
  manual?: SessionController;
  recordedLayout?: RecordedLayout;
  replayNavigation?: ReactNode;
  /** 관찰 학습 중(명령이 없으면 Vision 위 줄에 알린다). */
  learning: boolean;
  /** 관찰 학습 켜기·끄기(설정 창 줄). null이면 그 줄이 없다. */
  onLearning: ((on: boolean) => void) | null;
  /** 판단 비교에 고를 날(설정 창 줄). null이면 그 줄이 없다. */
  compare: CompareDays | null;
  /** 고른 날부터 오늘까지 판단 비교를 받는다. null이면 그 줄이 없다. */
  onCompare: ((from: string) => Promise<LeaveCompare | null>) | null;
}

const NO_TRACE: readonly TraceRow[] = [];

function ScenePanel({ name, box, children, hidden = false }: { name: string; box: Rect; children: ReactNode; hidden?: boolean }) {
  return <fieldset data-scene-panel hidden={hidden}
    style={{ left: box?.left, top: box?.top, width: box?.width, height: box?.height }}>
    <legend data-scene-legend>{name}</legend>
    {children}
  </fieldset>;
}

/** 설정 창 단축키: Ctrl+1(다른 조합키 없이). 화면에는 설정 단추가 없다. */
export const isSettingsKey = (e: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "key" | "code">) =>
  e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && (e.code === "Digit1" || e.code === "Numpad1" || e.key === "1");

/** 설정 창 열림: Ctrl+1이면 연다. Esc·바깥 누르기·닫기 단추로 닫힌다. */
function useSettings(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isSettingsKey(e)) return;
      if (document.querySelector('dialog[open], :is([role="dialog"], [role="alertdialog"]):not([hidden], [aria-hidden="true"], [data-state="closed"])')) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return [open, setOpen];
}

/**
 * 라이브와 녹화 세션은 MonitorLayout에서 판단·트윈·관찰 기록을 배치한다.
 * 설정 창은 Ctrl+1로만 연다(기본 라이브 보기에는 설정 단추가 없다).
 */
export function DashboardScreen({ index, plan, step, connected, map, mapProvidesSettings = false, mapReady, trace, onTwin, command, onPhoneDelay, phone, eye = null, seen, hub,
  day = null, reflecting, onFinishDay, finishFailed = false, finishReopen = 0, reflection = null, learning, onLearning, compare, onCompare, system, sceneRows, manual, recordedLayout, replayNavigation }: ScreenProps) {
  const main = useRef<HTMLElement>(null);
  const view = useBoxSize(main, true);
  const [liveAspect, setLiveAspect] = useState(16 / 9);
  const onVideoSize = useCallback((size: BoxSize | null) => {
    if (!size || size.width <= 0 || size.height <= 0) return;
    const next = size.width / size.height;
    setLiveAspect(now => Math.abs(next / now - 1) > 0.01 ? next : now);
  }, []);
  // 밤 반성 보기는 들어갈 때·나올 때만 배치가 바뀐다(단계마다 바뀌지 않는다)
  const inReflection = !!reflection;
  const layout = useMemo(() => (
    inReflection ? reflectionLayout(view, MASCOT, liveAspect) : sceneLayout(view, MASCOT, liveAspect)
  ), [view, inReflection, liveAspect]);
  const [settings, setSettings] = useSettings();
  // 하루 마치기가 반성 전에 막히면(409) 설정 창을 다시 열어 까닭 줄을 보인다
  useEffect(() => { if (finishReopen) setSettings(true); }, [finishReopen, setSettings]);
  const finish = onFinishDay && ((d: string) => { setSettings(false); onFinishDay(d); });
  const decoded = usePredecode([MASCOT.src]);
  // 지금 화면 글이 쓰는 글꼴 조각을 받는다(처음 나오는 글자가 새 조각을 받으면 글을 다시 그린다)
  const text = JSON.stringify([plan?.goal, plan?.steps.map((s) => s.label), WORDS, "0123456789"]);
  const fonts = useFontsLoaded("Pretendard Variable", text);
  const [recordedReady, setRecordedReady] = useState(false);
  const onRecordedReady = useCallback(() => setRecordedReady(true), []);
  const phase = usePreDraw(fonts && decoded && (mapReady || (!!manual && !manual.live && recordedReady)));
  const ready = phase === "done";
  const twin = (
    <PreDrawing.Provider value={phase === "drawing"}>
      <TwinPane map={typeof map === "function" ? map(layout) : map} />
    </PreDrawing.Provider>
  );
  const recording = manual && !manual.live;
  const liveStep = system?.activeStep ?? (plan && step?.status === "active" ? {plan_id: plan.id, number: index, label: step.label} : system?.activeStep);
  const vision = (contain = false) => recording ? <ManualFilm session={manual} /> :
    <PhonePane slot={phone} seen={seen} connected={connected} command={command ?? (learning && phone.kind !== "none" ? WORDS.learning : null)}
      onDelay={onPhoneDelay} onVideoSize={onVideoSize} contain={contain} eye={eye} />;
  const stage = <section role="group" aria-label="Digital Twin" className="monitor-twin">
    {recording ? <RecordedHome session={manual} layout={recordedLayout} onReady={onRecordedReady} navigation={replayNavigation} /> : twin}
    <div role="group" aria-label="Vision" className="monitor-vision"
      style={{ width: visionPanelStyle.width, aspectRatio: visionPanelStyle.aspectRatio }}>
      {vision(true)}
      <span aria-hidden="true" className="monitor-vision-label">Vision</span>
    </div>
  </section>;
  const liveTrace = <TraceTable rows={trace ?? NO_TRACE} onTwin={onTwin} />;
  return (
    <main ref={main} data-bento data-step={index} data-ready={ready || undefined} className="relative h-full w-full overflow-x-hidden overflow-y-auto">
      <Dialog open={settings} onOpenChange={setSettings}>
        <TwinSettings.Provider value={controls => (
          <SettingsDialog twinControls={controls} hub={hub} day={day} reflecting={reflecting} failed={finishFailed} onFinish={finish} learning={learning} onLearning={onLearning ?? undefined} compare={compare} onCompare={onCompare ?? undefined} />
        )}>
          {!mapProvidesSettings && (!recording || inReflection) && <TwinControls/>}
          {reflection || (!manual && !system) ? <>
            <ScenePanel name="Vision" box={layout.video} hidden={inReflection}>{vision()}</ScenePanel>
            <ScenePanel name="Digital Twin" box={layout.twin}>{twin}</ScenePanel>
            <ScenePanel name={reflection ? RW.pane : "Agent Trace"} box={layout.trace}>
              {reflection ? <FsmPane pane={reflection.pane} /> : liveTrace}
            </ScenePanel>
          </> : manual ? <ManualSessionPane session={manual} stage={stage} liveTrace={trace} liveCommand={command} liveStep={liveStep} liveSceneRows={sceneRows}
            liveTimerEndMs={system?.timerEndMs} liveTvVacancyTimer={system?.tvVacancyTimer} /> :
            system && <SystemStatePane state={system} command={command} liveStep={liveStep} stage={stage} sceneRows={sceneRows} trace={connected ? trace : undefined}
              tracePanel={<section role="group" aria-label="Agent Trace" className="monitor-live-trace"><h2>Agent Trace</h2>{liveTrace}</section>} />}
        </TwinSettings.Provider>
      </Dialog>
    </main>
  );
}
