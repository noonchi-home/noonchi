import { describe, expect, it } from "vitest";
import { syncPhoneClaims } from "../src/server/home/phone.js";
import { PhoneClaims } from "../src/phone/owner.js";
import { TOPICS } from "../src/bus/topics.js";

describe("폰 한 자리", () => {
  it("같은 차례면 먼저 낸 쪽을 지키고, 높은 쪽을 거두면 바로 아래 일로 돌아온다", () => {
    const claims = new PhoneClaims();
    for (const [id, kind] of [["cup", "peek"], ["plan", "plan"], ["a", "dialog"], ["b", "dialog"]] as const) {
      claims.set(id, kind);
    }
    claims.set("a", "dialog");
    for (const id of ["a", "b", "plan", "cup"]) {
      expect(claims.owner()?.claim_id).toBe(id);
      claims.set(id, null);
    }
    expect(claims.owner()).toBeNull();
  });
  it("폰 명령·사용권·답의 몸에서 틀린 값, 사진, token 칸을 거절한다", () => {
    expect(TOPICS["/act/phone_command"].body.safeParse({ cmd: { type: "command_clear", id: "p" } }).success).toBe(true);
    expect(TOPICS["/act/phone_command"].body.safeParse({ cmd: { type: "command_clear", id: "p", jpeg: "x" } }).success).toBe(false);
    expect(TOPICS["/phone/claim"].body.safeParse({ claim_id: "p", kind: "always" }).success).toBe(false);
    expect(TOPICS["/phone/progress"].body.safeParse({ req: "p:1", kind: "button", plan_id: "p", step: "1", choice: "done", token: "secret" }).success).toBe(false);
  });
});


it("같은 순간에 생긴 사용권도 생긴 차례대로 앞선 때를 받는다", () => {
  const sent: { claim_id: string; since_ms: number }[] = [];
  const core = { nowMs: () => 10000, phoneClaims: new Map(), claimStamp: 0, talk: { inflight: 1, at: -10000 },
    command: { id: "plan:1", step: "plan:1:1" },
    out: { phone: { push(_topic: string, c: { claim_id: string; since_ms: number }) { sent.push(c); } } },
  } as unknown as Parameters<typeof syncPhoneClaims>[0];
  syncPhoneClaims(core);
  expect(sent.map((c) => c.claim_id)).toEqual(["dialog", "command:plan:1:plan:1:1"]);
  expect(sent[1]!.since_ms).toBeGreaterThan(sent[0]!.since_ms);
});
