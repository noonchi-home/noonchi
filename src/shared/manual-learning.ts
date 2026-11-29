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
