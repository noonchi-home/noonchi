import type { ManualAction, ManualEvidence, ManualSignal, ManualState } from "../contract/manual-learning.js";

export const MANUAL_SIGNALS = [
  "watching", "viewer_left", "viewing_area_empty", "viewer_present", "tv_on", "tv_off",
  "drinking", "cup_left", "cup_on_table", "cup_carried", "cup_carried_by_resident", "cup_reused", "cup_missing_on_return", "cup_in_sink",
  "cup_empty", "cup_contains_drink", "cup_contents_unknown", "drink_finished", "timeout",
] as const satisfies readonly ManualSignal[];
export const MANUAL_ACTIONS = [
  "observe", "wait", "consider_tv_off", "consider_cup_cleanup", "start_timer", "stop_timer",
] as const satisfies readonly ManualAction[];
export const MANUAL_STATES = ["watching", "watch_ended", "drinking", "drink_ended"] as const satisfies readonly ManualState[];

export function liveManualMedium(medium: ManualEvidence["medium"]): boolean {
  return medium === "phone" || medium === "device";
}

// 실시간 폰 카메라와 녹화 재생은 같은 카메라 근거다. 서버는 이 함수들로만 카메라 근거를 보고 둘을 같은 규칙으로 다룬다
// (tests/video-mode-parity.test.ts 「서버 묶음에는 영상 모드 갈래가 없다」, tests/camera-evidence.test.ts).

/** 사실의 출처가 카메라 사진인가: 실시간 폰 카메라(camera)와 녹화 재생(video). */
export function cameraSource(source: string | null | undefined): source is "camera" | "video" {
  return source === "camera" || source === "video";
}

/** 근거가 찍힌 카메라 흐름: 실시간 폰 사진은 그 기동(ref), 녹화 사진은 그 재생 실행(recordedRun). 카메라 근거가 아니면 없다. */
export function cameraRun(evidence: ManualEvidence, recordedRun: (evidence: ManualEvidence) => string | undefined): string | undefined {
  if (evidence.medium === "phone") return evidence.ref;
  return evidence.medium === "video" ? recordedRun(evidence) : undefined;
}

/** 두 카메라 근거가 같은 카메라 흐름에서 차례로 찍혔는가: 같은 매체·ref·흐름이고 앞이 먼저다. */
export function sameCameraRun(before: ManualEvidence | null | undefined, after: ManualEvidence | null | undefined,
  recordedRun: (evidence: ManualEvidence) => string | undefined): boolean {
  if (!before || !after || before.medium !== after.medium || before.ref !== after.ref || before.offsetMs >= after.offsetMs) return false;
  const run = cameraRun(after, recordedRun);
  return run !== undefined && run === cameraRun(before, recordedRun);
}
