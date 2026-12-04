// 승인 목록·승인 절차와 위험 가전 가드레일이 없다(2026-12-02 사용자 「위험 가전 승인목록 삭제 가드레일없어」).
// 가전 명령·계획·외부 연락은 묻지 않고 바로 한다. 대신할 확인·제한·경고도 없다.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Policy } from "../src/agent/policy.js";
import { MemoryHub } from "../src/devices/hub/memory.js";
import { describeDevice } from "../src/devices/mapping.js";
import type { DeviceSpec } from "../src/contract/devices.js";

const CODE = /\.(ts|tsx|js|mjs|json|md)$/;

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "dist") return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : CODE.test(name) ? [p] : [];
  });
}

/** 승인 목록·승인 절차·위험 가전 가드레일의 이름. */
const GONE = [
  "needsConfirm", "requiresConfirmation", "needsConfirmation", "pendingConfirmations", "PendingConfirmation", "ApprovalStore", "ApprovalBook",
  "approvals.json", "approvalsPath", "approvalNeed", "ASK_FIRST_TIME", "askFirst", "riskyHand", "DEMO_APPROVALS", "APPROVAL_TEXT",
  "CAUTION_TEXT", "CAUTION_LINE", "riskyOn", "riskyReason", "riskyNames", "RISKY_REPLY", "RISKY_LIST", "askService", "approvalsWaiting",
  "confirm_action", "/api/agent/confirm", "/api/agent/cancel", "/api/agent/pending",
];

describe("승인 목록·승인 절차가 없다", () => {
  it("승인 모듈(src/agent/approval.ts)과 실행 추적의 승인 질문(src/act/robot/approval.ts)이 없다", () => {
    for (const f of ["src/agent/approval.ts", "src/act/robot/approval.ts"]) expect(existsSync(f), f).toBe(false);
  });

  it("src·ui/src·scripts·docs·트윈 보기(twin/apartment/viewer)에 승인 목록·승인 절차·위험 가전 가드레일 이름이 없다", () => {
    const hits = ["src", "ui/src", "scripts", "docs", "twin/apartment/viewer"].flatMap(files).flatMap((f) => {
      const text = readFileSync(f, "utf8");
      return GONE.filter((name) => text.includes(name)).map((name) => `${f}: ${name}`);
    });
    expect(hits).toEqual([]);
  });
});

describe("가전 명령은 묻지 않고 바로 한다", () => {
  const spec = (id: string, label: string, twinType: string, twinAttrs: Record<string, unknown[]>): DeviceSpec =>
    ({ id, label, room: "r", roomLabel: "방", twinType, twinAttrs, ...describeDevice(twinType, twinAttrs)! });
  const lock = spec("door_main", "현관문", "door_main", { door: ["closed", "open"], lock: ["locked", "unlocked"] });
  const cooktop = spec("induction_1", "인덕션", "induction_counter", { power: ["off", "on"] });
  const microwave = spec("microwave_1", "전자레인지", "microwave", { power: ["off", "on"] });

  it("현관 잠금 풀기·인덕션 켜기·전자레인지 시작도 정책을 거쳐 바로 실행한다", async () => {
    const hub = new MemoryHub([lock, cooktop, microwave]);
    const policy = new Policy();
    for (const [id, cmd, attr, value] of [
      ["door_main", { type: "unlock" }, "lock", "unlocked"],
      ["induction_1", { type: "on" }, "power", "on"],
      ["microwave_1", { type: "start" }, "power", "on"],
    ] as const) {
      const r = await policy.guard(hub, id, cmd);
      expect(r, id).toMatchObject({ ok: true });
      expect(r, id).not.toHaveProperty("needsConfirmation");
      expect(hub.get(id)!.twin[attr], id).toBe(value);
    }
  });
});
