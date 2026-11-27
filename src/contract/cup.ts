// 컵 사건(시나리오 1 학습, src/goal/cup.ts가 내고 기록 DB가 「컵 사용 관측」 줄로 남긴다). 순수 타입만 둔다.

export type CupOutcome = "put_away" | "reused" | "missed" | "stayed";
type CupStamp = { home: string; cup: string; surface: string; atMs: number; originId: string };
export type CupEvent = CupStamp & (
  /** 식탁 구역에서 마시던 한 사람이 그 컵을 식탁 위나 손에 둔 채 구역을 벗어나거나 안 보임(1초 넘게 이어짐, 시각은 그 첫 사진). */
  | { kind: "cup_left" }
  /** 그 컵(또는 cup_left 때 싱크대에 없던 컵)이 싱크대 안(확정). cup_left 뒤 컵 치우기 계획이 한 번이라도 돌았으면 assistance. */
  | { kind: "put_away"; by: "resident" | "assistance" }
  /** cup_left 뒤 300초 안에 식탁 구역에서 그 컵으로 다시 마심. */
  | { kind: "reused" }
  /** put_away(assistance) 뒤, cup_left로부터 300초 안에 사람이 식탁 구역으로 돌아옴. */
  | { kind: "missed" }
  /** cup_left 뒤 300초 동안 위 셋이 없고 그 컵이 식탁 위에 보임. */
  | { kind: "stayed" }
);
