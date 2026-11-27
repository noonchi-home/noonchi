// 촬영 전 확인 명령(scripts/demo-check.ts): 인자 → API 경로, 판단 비교 · TV 전원 결과 → 읽는 줄.
import { describe, expect, it } from "vitest";
import { cupLines, requestOf, tvLines } from "../scripts/demo-check.js";

const at = (day: string, hms: string) => Date.parse(`${day}T${hms}+09:00`);

describe("촬영 전 확인 명령", () => {
  it("cup은 --to가 꼭 있고 --from은 고를 수 있으며, tv는 --day가 꼭 있다", () => {
    expect(requestOf(["cup", "--from", "2026-11-29", "--to", "2026-11-30"])).toEqual({ kind: "cup", path: "/api/leave-compare?from=2026-11-29&to=2026-11-30" });
    expect(requestOf(["cup", "--to", "2026-11-30", "--api", "http://x"])).toEqual({ kind: "cup", path: "/api/leave-compare?to=2026-11-30" });
    expect(requestOf(["tv", "--day", "2026-11-29"])).toEqual({ kind: "tv", path: "/api/tv-check?day=2026-11-29" });
    for (const bad of [["cup"], ["cup", "--from", "2026-11-29"], ["tv"], ["tvs", "--day", "2026-11-29"], []]) expect(requestOf(bad)).toBeNull();
  });

  it("판단 비교는 두 날 첫 선택 · 판본 적용일 · 결과, 더한 관찰, 판본이 바뀐 날을 줄마다 쓴다(서울 시각)", () => {
    expect(cupLines({ ok: true, days: ["2026-11-29", "2026-11-30"], changed_on: "2026-11-30",
      from: { day: "2026-11-29", at_ms: at("2026-11-29", "10:00:00"), first: "clear", rule: "cup_leave_clear", version: 3, since_day: "2026-11-28", outcome: "missed" },
      to: { day: "2026-11-30", at_ms: at("2026-11-30", "10:00:00"), first: "observe", rule: "cup_after_next", version: 5, since_day: "2026-11-30", outcome: "reused" },
      added: [{ day: "2026-11-29", at: "10:00:00", outcome: "missed" }, { day: "2026-11-29", at: "11:00:00", outcome: "reused" }] })).toEqual([
      "컵 떠남이 있는 날: 2026-11-29, 2026-11-30",
      "앞 날: 2026-11-29 10:00:00 컵 떠남 · 첫 선택 컵 정리 시작 · 판본 3(2026-11-28부터 적용) · 결과 돌아왔는데 컵이 치워져 있음",
      "뒤 날: 2026-11-30 10:00:00 컵 떠남 · 첫 선택 다음 활동 관찰 · 판본 5(2026-11-30부터 적용) · 결과 돌아와 다시 마심",
      "더한 관찰: 2026-11-29 10:00:00 돌아왔는데 컵이 치워져 있음",
      "더한 관찰: 2026-11-29 11:00:00 돌아와 다시 마심",
      "판본이 바뀐 날: 2026-11-30",
    ]);
    expect(cupLines({ ok: true, days: [], changed_on: null, from: null, to: null, added: [] })).toEqual([
      "컵 떠남이 있는 날: 없음", "앞 날: 컵 떠남 기록 없음", "뒤 날: 컵 떠남 기록 없음", "더한 관찰: 없음", "판본이 바뀐 날: 없음",
    ]);
  });

  it("TV 전원 줄은 시각 · 켜짐/꺼짐 · 바꾼 쪽 · 명령 id이고, 없으면 한 줄로 알린다", () => {
    expect(tvLines({ ok: true, day: "2026-11-29", rows: [
      { at_ms: at("2026-11-29", "21:00:00"), device: "tv_1", power: "on", by: "resident", command_id: null },
      { at_ms: at("2026-11-29", "21:10:00"), device: "tv_1", power: "off", by: "tv_rule", command_id: "tv:3" },
      { at_ms: at("2026-11-29", "21:30:00"), device: "tv_1", power: "off", by: "plan", command_id: "plan:pam-9" },
    ] })).toEqual([
      "2026-11-29 21:00:00 · tv_1 켜짐 · 사용자 리모컨",
      "2026-11-29 21:10:00 · tv_1 꺼짐 · TV 규칙(빈 자리 규칙) · tv:3",
      "2026-11-29 21:30:00 · tv_1 꺼짐 · FSM 판단 계획 · plan:pam-9",
    ]);
    expect(tvLines({ ok: true, day: "2026-11-29", rows: [] })).toEqual(["2026-11-29: TV 전원 기록 없음"]);
  });
});
