import type { Tables } from "../../store/tables.js";

const key = (home: string, resident: string) => JSON.stringify([home, resident]);

/** A decision about leftovers belongs to a resident in one home. Only demo setup
 * designates a single known resident in a session where face identity is unavailable. */
export class CupAnswers {
  constructor(private readonly t: Tables) {}

  allowDiscard(home: string, resident: string | null): boolean {
    if (!resident) return false;
    return this.t.get("cup_answers", key(home, resident))?.discard_leftover_cup === 1;
  }

  remember(home: string, resident: string, discard: boolean): void {
    this.t.tx(() => {
      const before = this.t.get("cup_answers", key(home, resident));
      this.t.put("cup_answers", key(home, resident), { home, resident, discard_leftover_cup: Number(discard), single_demo: before?.single_demo ?? 0 });
    });
  }

  seedDemo(home: string): void {
    this.t.tx(() => {
      for (const r of this.t.rows("cup_answers")) {
        if (r.home === home && r.single_demo === 1 && r.resident !== "demo-owner") throw new Error(`${home}: 데모 주민이 이미 있어요(${String(r.resident)})`);
      }
      const before = this.t.get("cup_answers", key(home, "demo-owner"));
      this.t.put("cup_answers", key(home, "demo-owner"), { home, resident: "demo-owner", discard_leftover_cup: before?.discard_leftover_cup ?? 1, single_demo: 1 });
    });
  }

  demoResident(home: string, people: number): string | null {
    if (people !== 0 && people !== 1) return null;
    for (const r of this.t.rows("cup_answers")) if (r.home === home && r.single_demo === 1 && typeof r.resident === "string") return r.resident;
    return null;
  }
}
