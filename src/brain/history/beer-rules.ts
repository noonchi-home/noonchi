import { FOLLOW_SECONDS } from "../pam/adopt.js";

import type { BeerContext, BeerEvent, BeerRule } from "../../contract/beer.js";
import type { FsmMemory } from "../decision.js";

export type { BeerEvent, BeerRule } from "../../contract/beer.js";

export function withBeerRules(memory: FsmMemory, rules: readonly BeerRule[]): FsmMemory {
  const deliver = rules.some(rule => rule.trigger === "tv_on");
  const clear = rules.some(rule => rule.trigger === "tv_off");
  if (!deliver && !clear) return memory;
  const next = structuredClone(memory);
  const watching = next.states.find(state => state.id === "watching_tv");
  if (!watching) return next;
  if (deliver && !watching.next.some(edge => edge.action === "맥주 가져다주기")) watching.next.push({
    to: "watching_tv", on: "TV가 켜지고 사용자가 소파에 앉아 시청한다.", when: "배운 맥주 시청 시간이고 맥주가 없다.", action: "맥주 가져다주기",
  });
  if (clear && !watching.next.some(edge => edge.action === "맥주 캔 치우기")) watching.next.push({
    to: "*", on: "TV를 끈 사용자가 다른 방으로 이동한다.", when: "배운 맥주 시청 시간이고 같은 맥주 캔이 탁자에 남아 있다.", action: "맥주 캔 치우기",
  });
  return next;
}

const WINDOW_MS = FOLLOW_SECONDS * 1000;

export function matchesBeerRule(rule: BeerContext, atMs: number, offsetMinutes: number): boolean {
  const local = new Date(atMs + offsetMinutes * 60_000);
  return (rule.weekday === null || local.getUTCDay() === rule.weekday)
    && (rule.hour === null || Math.floor(local.getUTCHours() / 3) * 3 === rule.hour);
}

// 채택 검사(비율·횟수)는 없다(사용자 결정 2026-12-02): TV 사건 뒤 5분 안에 사용자가 그 일을 한 적이 있으면 규칙이고, 요일·시간(weekday·hour)은 좁히지 않는다.
// seen: TV 사건 수, matched: 그 뒤 사용자가 그 일을 한 수.
function seenContext(samples: readonly { atMs: number; hit: boolean }[]): (BeerContext & { seen: number; matched: number }) | null {
  const matched = samples.filter(s => s.hit).length;
  return matched > 0 ? { weekday: null, hour: null, seen: samples.length, matched } : null;
}

export function learnBeerRules(input: readonly BeerEvent[]) {
  const groups = new Map<string, Map<string, BeerEvent>>();
  for (const event of input) {
    if (!event.home || !event.user || !event.device || !event.originId || !Number.isSafeInteger(event.atMs)) continue;
    const scope = JSON.stringify([event.home, event.user, event.device]);
    const events = groups.get(scope) ?? new Map<string, BeerEvent>();
    const key = JSON.stringify([event.kind, event.originId]);
    if (!events.has(key)) events.set(key, event);
    groups.set(scope, events);
  }
  const result: { tvOn: number; beer: number; cleanup: number; rules: BeerRule[] } = {
    tvOn: 0, beer: 0, cleanup: 0, rules: [],
  };
  for (const group of groups.values()) {
    const events = [...group.values()].sort((a, b) => a.atMs - b.atMs);
    const first = events[0]!;
    const { home, user, device } = first;
    const edges = events.filter(e => e.kind === "tv_on" || e.kind === "tv_off").filter((e, i, all) => e.kind !== all[i - 1]?.kind);
    for (const [trigger, observed, action, count] of [
      ["tv_on", "beer_taken", "맥주 가져다주기", "beer"],
      ["tv_off", "can_put_away", "맥주 캔 치우기", "cleanup"],
    ] as const) {
      const samples = edges.flatMap((edge, i) => {
        if (edge.kind !== trigger) return [];
        const until = Math.min(edge.atMs + WINDOW_MS + 1, edges[i + 1]?.atMs ?? Infinity);
        const hit = events.some(e => e.kind === observed && e.provenance === "resident" && e.object
          && e.atMs > edge.atMs && e.atMs < until);
        return [{ atMs: edge.atMs, hit }];
      });
      if (trigger === "tv_on") result.tvOn += samples.length;
      result[count] += samples.filter(sample => sample.hit).length;
      const context = seenContext(samples);
      if (context) result.rules.push({ home, user, device, action, trigger, ...context });
    }
  }
  return result;
}
