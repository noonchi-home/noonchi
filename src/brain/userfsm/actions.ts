// 사용자 FSM(새 방식)만 쓰는 로봇 행동. 정오 쪽 목록(src/act/tasks.ts)에는 넣지 않는다. 키는 FSM 행동 이름(영어, keyword 쪽 lists.ts ACTIONS), name은 로봇 일 이름.
import type { TaskSpec } from "../../act/tasks.js";

export const USER_FSM_TASKS: Record<string, TaskSpec> = {
  "turn on tv": {
    completion: "device", name: "TV 켜기", description: "TV 전원을 켠다.",
    allow: { kinds: ["device", "say"], need: ["device"], devices: { kinds: ["tv"], tools: ["turn_on"] } },
  },
  "turn off tv": {
    completion: "device", name: "TV 끄기", description: "TV 전원을 끈다.",
    allow: { kinds: ["device", "say"], need: ["device"], devices: { kinds: ["tv"], tools: ["turn_off"] } },
  },
};
