// 사용자가 있는 방: 한 사람만 보인 사진의 발 자리로만 쌓이는 사람 자취(person_trail)의 마지막 방이다. 둘 이상 보이면 자취가 비므로
// (src/world/state/people.ts) 둘이 보일 때 남은 발 자리를 지금 보이는 한 사람의 방으로 쓰지 않는다.
// 발 자리를 모르면(녹화 원본 프레임) 혼자 보인 사진의 장면 그래프 답이 말한 사람 장소를 쓴다(src/world/state/world.ts noteHousehold).
// 사람이 보이면 5초 안(FRESH_MS)의 것, 안 보이면 USER_ROOM_MS 안의 것만 쓴다. 대기 자리 복귀(src/act/robot/dock.ts)와 부름 목적지(src/agent/call-target.ts)가 같이 쓴다.
import type { WorldView } from "../contract/world.js";
import { FRESH_MS } from "./vocab.js";

/** 사용자 방을 마지막으로 확인한(발 자리를 본) 뒤 이만큼(ms) 안이면 그 방이다. 폰은 일하는 동안 사용자를 못 보기 쉽다(싱크대 앞에서 소파는 등 뒤). 목표 확인 창 5분과 같다. */
export const USER_ROOM_MS = 300_000;

/** 지금 사용자가 있다고 볼 방과 그 시각. 발 자리 자취의 마지막 방이 먼저, 자취에 방이 없으면 장면 그래프가 말한 사람 장소(person_said_room,
 *  녹화 원본 프레임은 카메라 자세가 없어 발 자리가 없다). 모르면 null. */
export function userRoomOf(view: Pick<WorldView, "person" | "person_trail" | "person_said_room">, now: number): { room: string; at_ms: number } | null {
  const p = view.person;
  const fresh = (at: number) => at <= now && (p.visible ? p.count === 1 && now - at <= FRESH_MS : now - at <= USER_ROOM_MS);
  const last = view.person_trail?.at(-1);
  if (last?.room && fresh(last.at_ms)) return { room: last.room, at_ms: last.at_ms };
  const said = view.person_said_room;
  return said && fresh(said.at_ms) ? { room: said.room, at_ms: said.at_ms } : null;
}
