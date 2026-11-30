/** Capture times must name photos actually shown to the model. */
export interface CupMotionClaim {
  action: "leave" | "return_and_drink" | "return_and_pour";
  cup: string;
  drinking_ms: number;
  left_ms: number | null;
  before_ms: number;
  motion_ms: number;
  pour_ms: number | null;
  identity: "same_person_and_cup" | "uncertain";
  alternatives: "none_visible" | "competing_or_unknown";
  motion: "person_moves_away_without_cup" | "person_approaches_and_reaches_for_cup" | "person_returns_with_pouring_vessel" | "unresolved";
}

export interface PicturedCupEvent {
  action: "cup_left" | "cup_reused";
  cup: string;
  at: number;
  drinking_ms: number;
  left_ms: number | null;
  table: string;
}
