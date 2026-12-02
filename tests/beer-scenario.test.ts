import { describe, expect, it } from "vitest";
import * as habits from "../src/brain/history/habits.js";
import { localTime } from "./fixtures/assistance/learning.js";

const home = "beer-household";
const user = "resident";
const device = "living-tv";

function fourWeeks(provenance: "resident" | "assistance" = "resident", includeAfternoons = true, days = 28) {
  const events = [];
  for (let day = 0; day < days; day++) {
    const date = new Date(Date.UTC(2026, 9, 24 + day)).toISOString().slice(0, 10);
    const saturday = day % 7 === 0;
    const starts = saturday && includeAfternoons ? ["14:00:00", "19:00:00"] : ["19:00:00"];
    for (const time of starts) {
      const start = localTime(date, time);
      const session = date + "-" + time;
      const end = start + 90 * 60_000;
      events.push({ home, user, device, originId: "tv-on-" + session, atMs: start, kind: "tv_on" as const },
        { home, user, device, originId: "tv-off-" + session, atMs: end, kind: "tv_off" as const });
      if (saturday && time === "19:00:00") {
        const object = "can-" + date;
        events.push({ home, user, device, object, provenance, originId: "pickup-" + session, atMs: start + 60_000, kind: "beer_taken" as const },
          { home, user, device, object, provenance, originId: "put-away-" + session, atMs: end + 120_000, kind: "can_put_away" as const });
      }
    }
  }
  return events;
}

// 맥주 규칙(src/brain/history/beer-rules.ts): 채택 검사가 없다(사용자 결정 2026-12-02). 사용자가 TV를 켠 뒤 맥주를 꺼낸(끈 뒤 캔을 치운) 적이 있으면
// 그 일이 규칙이 되고, 비율로 요일·시간을 좁히지 않는다(weekday·hour는 null).
describe("TV and beer habits over four observed weeks", () => {
  it("learns delivery and cleanup rules from what the resident did, without a rate check or weekday/hour narrowing", () => {
    const result = habits.learnBeerRules?.(fourWeeks());
    expect(result).toMatchObject({ tvOn: 32, beer: 4, cleanup: 4, rules: [
      { action: "맥주 가져다주기", trigger: "tv_on", weekday: null, hour: null, seen: 32, matched: 4 },
      { action: "맥주 캔 치우기", trigger: "tv_off", weekday: null, hour: null, seen: 32, matched: 4 },
    ] });
    expect(Object.keys(result!.rules[0]!).sort()).toEqual(["action", "device", "home", "hour", "matched", "seen", "trigger", "user", "weekday"]);
    for (const at of [localTime("2026-11-21", "14:00:00"), localTime("2026-11-22", "19:00:00"), localTime("2026-11-21", "19:00:00")])
      expect(habits.matchesBeerRule(result!.rules[0]!, at, 540)).toBe(true);
  });

  it("excludes robot-assisted behavior and counts each original observation once", () => {
    const assisted = habits.learnBeerRules?.(fourWeeks("assistance"));
    expect(assisted).toMatchObject({ tvOn: 32, beer: 0, cleanup: 0, rules: [] });
    const events = fourWeeks();
    expect(habits.learnBeerRules?.([...events, ...events])).toMatchObject({ tvOn: 32, beer: 4, cleanup: 4 });
  });

  it("one observed beer is a rule: no count or rate condition", () => {
    const once = habits.learnBeerRules(fourWeeks("resident", true, 7));
    expect(once.rules.map(r => [r.action, r.weekday, r.hour, r.seen, r.matched])).toEqual([
      ["맥주 가져다주기", null, null, 8, 1], ["맥주 캔 치우기", null, null, 8, 1],
    ]);
  });
});
