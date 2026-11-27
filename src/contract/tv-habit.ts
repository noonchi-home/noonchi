// TV 시청 종료(시나리오 2 학습, src/goal/tv-habit.ts가 내고 기록 DB가 「TV 시청 관측」 줄로 남긴다). 순수 타입만 둔다.

/** TV가 켜진 동안 시청 구역에 앉아 보던 사람이 떠나 자리가 빔(시각은 빈 자리 시작 촬영 시각). */
export type TvHabitEvent = { home: string; device: string; kind: "watch_end"; atMs: number; originId: string };
