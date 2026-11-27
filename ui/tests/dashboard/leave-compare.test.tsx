// 판단 비교 창: 두 날 첫 컵 떠남 뒤 첫 선택, 그때 쓴 FSM의 적용일, 그 사이 반성이 더한 반례 관찰(GET /api/leave-compare 그대로).
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Dialog } from "../../src/components/ui/dialog";
import type { LeaveCompare } from "../../../src/contract/leave.ts";
import { LeaveCompareDialog } from "../../src/dashboard/LeaveCompareDialog";

const DATA: LeaveCompare = {
  ok: true,
  from: { day: "2026-11-29", at_ms: 1, first: "clear", rule: "cup_leave_clear", version: 3, since_day: "2026-11-28", outcome: "missed" },
  to: { day: "2026-11-30", at_ms: 2, first: "observe", rule: "cup_after_next", version: 5, since_day: "2026-11-30", outcome: "reused" },
  added: [{ day: "2026-11-29", at: "10:00:00", outcome: "missed" }, { day: "2026-11-29", at: "11:00:00", outcome: "reused" }],
  changed_on: "2026-11-30", days: ["2026-11-29", "2026-11-30"],
};

describe("판단 비교 창", () => {
  it("두 날 첫 선택, 쓴 FSM 날짜, 가운데 더한 관찰을 보인다", () => {
    render(<Dialog open><LeaveCompareDialog data={DATA} /></Dialog>);
    for (const t of ["판단 비교", "11월 29일", "컵 정리 시작", "11월 28일부터 쓴 FSM", "11월 30일", "다음 활동 관찰", "11월 30일부터 쓴 FSM", "더한 관찰", "돌아왔는데 컵이 치워져 있음", "돌아와 다시 마심"]) {
      expect(screen.getByText(t)).toBeTruthy();
    }
    expect(document.body.textContent).not.toMatch(/PAM|→/);
  });

  it("그날 컵 떠남 기록이 없으면 그 칸은 「기록 없음」이다", () => {
    render(<Dialog open><LeaveCompareDialog data={{ ...DATA, from: null, added: [] }} /></Dialog>);
    expect(screen.getByText("기록 없음")).toBeTruthy();
    expect(screen.queryByText("컵 정리 시작")).toBeNull();
  });
});
