// TV 시청 종료(시나리오 2 학습): TV가 켜진 동안 시청 구역에 앉아 보던 사람이 떠나 자리가 비면, 그 빈 자리 시작 시각에 watch_end 하나.
// 관찰 학습과 상관없이 돈다(학습 중에 쌓는 기록이다). 밤 반성이 사용자가 리모컨으로 끈 기록과 함께 센다(src/brain/history/tv-rules.ts).
import type { Outbox } from "../bus/index.js";
import type { TvHabitEvent } from "../contract/tv-habit.js";
import type { StationMap } from "../contract/stations.js";
import type { WorldView } from "../contract/world.js";
import type { ViewerEvidence } from "./tv-watch.js";

export function publishTvHabit(out: Outbox | undefined, epoch: { boot: string; home: string }, event: TvHabitEvent): void {
  out?.push("/act/tv_habit", { ...event, originId: JSON.stringify([epoch.boot, epoch.home, event.originId]) });
}

export class TvHabitWatch {
  private readonly watched = new Map<string, boolean>();
  constructor(private readonly home: string, private readonly publish: (e: TvHabitEvent) => void) {}

  /** power: 그 TV의 지금 전원(World State 가전, 카메라로 본 값 포함). 모르면 null. */
  tick(device: string, power: "on" | "off" | null, e: ViewerEvidence, now: number): void {
    if (power !== "on") { this.watched.set(device, false); return; }
    if (e.watch) { this.watched.set(device, true); return; }
    if (this.watched.get(device) && e.seen && e.empty && e.since !== null && e.since <= now) {
      this.watched.set(device, false);
      this.publish({ home: this.home, device, kind: "watch_end", atMs: e.since, originId: `watch_end:${device}:${e.since}` });
    }
  }
}

/** 시청 종료 줄의 자리: 그 TV를 보는 관찰 자리의 시청 구역 이름(저장된 이름, 여럿이면 「·」로), 그 구역의 방, 빈 자리 시작 뒤 자취(person_trail)의 방이
 *  TV 방이 아닌 방 하나로만 정해지면 그 방(둘이거나 없으면 null). */
export function watchEndPlace(map: StationMap | null, device: string, view: Pick<WorldView, "person_trail">, since: number): { zone: string | null; room: string | null; to: string | null } {
  const ids = new Set(map?.stations.filter((s) => s.roles.includes("observe") && s.surfaces.includes(device)).flatMap((s) => s.observes_zone_ids) ?? []);
  const zones = map?.zones.filter((z) => ids.has(z.id)) ?? [];
  const room = zones[0]?.room ?? null;
  const after = new Set((view.person_trail ?? []).filter((t) => t.at_ms >= since && t.room !== null && t.room !== room).map((t) => t.room!));
  return { zone: zones.length ? zones.map((z) => z.name).join("·") : null, room, to: room && after.size === 1 ? [...after][0]! : null };
}
