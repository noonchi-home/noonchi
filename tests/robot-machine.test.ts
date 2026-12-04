import { describe, expect, it } from "vitest";
import type { PlannedCommand, PlannedCommandMessage } from "../src/contract/phone.js";
import { RobotPhone } from "../src/act/robot/phone.js";

const command = (id: string, step: string, choices: PlannedCommand["choices"] = []): PlannedCommand => ({
  type: "command", id, step, text: "컵을 들어 주세요", choices, vision: null, target: null, speak: true,
});
const CLEAR_KEEP = [{ id: "clear", label: "치워 주세요" }, { id: "keep", label: "그대로 둬요" }];

describe("로봇 명령 줄", () => {
  it("「완료」 말고 답이 있는 명령에 질문 소리 등급을 붙이고 하던 명령을 가린 뒤 도착한 옛 지우기를 버린다", () => {
    const sent: PlannedCommandMessage[] = [];
    const line = new RobotPhone((c) => sent.push(c));
    line.show(command("p1", "p1:2:leftover", CLEAR_KEEP));
    line.show(command("p2", "p2:1", [{ id: "done", label: "완료" }]));
    line.clear("p1");
    line.clear("p2");
    expect(sent).toEqual([{ ...command("p1", "p1:2:leftover", CLEAR_KEEP), grade: "question" }, command("p2", "p2:1", [{ id: "done", label: "완료" }]), { type: "command_clear", id: "p2" }]);
  });
  it("명령 처리 안에서 들어온 다음 명령을 앞 명령 뒤에 내고, 닫힌 뒤에는 되풀이를 보내지 않는다", () => {
    const seen: string[] = [];
    const line = new RobotPhone((m) => {
      if (m.type !== "command") return;
      if (m.id === "p1") line.show(command("p2", "p2:1"));
      seen.push(m.id);
    });
    line.show(command("p1", "p1:1"));
    line.close();
    line.show(command("p2", "p2:1"));
    expect(seen).toEqual(["p1", "p2"]);
  });
});
