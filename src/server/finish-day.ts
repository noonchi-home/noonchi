// 시스템 날짜 상태(GET /api/day)와 그 알림. 실제 의존은 src/server/start.ts가 넣는다.
import { calendarDay, type HistoryDb } from "../brain/index.js";
import type { DayView } from "../contract/reflection.js";

export function dayViewOf(db: Pick<HistoryDb, "dayOf" | "skips" | "offsetMinutes">, now: number, finish: boolean, closing: boolean): DayView {
  return { today: db.dayOf(now), real_today: calendarDay(now, db.offsetMinutes), shift: db.skips().filter((s) => s.atMs <= now).length, finish, closing };
}

/** 시스템 날짜를 다시 보는 간격(ms): 달력 자정이 지나면 이 안에 대시보드에 새 오늘을 보낸다. */
export const DAY_CHECK_MS = 60_000;

/** day 메시지 보내기: 보낸 오늘을 기억하고, check()는 시스템 날짜가 바뀌었을 때만 보낸다(DAY_CHECK_MS마다 부른다). */
export function dayBroadcast(o: { view: () => DayView; send: (day: DayView) => void }): { send(): void; check(): void } {
  let sent = o.view().today;
  const send = () => { const day = o.view(); sent = day.today; o.send(day); };
  return { send, check: () => { if (o.view().today !== sent) send(); } };
}
