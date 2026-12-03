// 사용자 방: 사람 바닥 자리가 없을 때(녹화 원본 프레임은 카메라 자세가 없어 발 자리 자취가 생기지 않는다) 혼자 보이는 사용자 사진의
// 장면 그래프 답이 사람 장소로 말한 방을 쓴다. 값은 09(resident-run-U1203t/takes/09-2) 기록이다:
// 48.4초 사용자가 보이는 사진 「사람 → 의자: 앉아 있다 · 사람 장소: 거실」, 78.2초 치우기 끝 싱크대 사진 「사람 장소: 주방」(폰을 든 시연자, 사용자 감지 없음),
// 81.2초 대기 자리 고르기(치우기 끝 + 3초 보기).
import { describe, expect, it } from "vitest";
import type { SceneObservation } from "../src/contract/observe.js";
import type { WorldView } from "../src/contract/world.js";
import { roomByName } from "../src/layout/route.js";
import { userRoomOf, USER_ROOM_MS } from "../src/world/user-room.js";
import { FRESH_MS } from "../src/world/vocab.js";
import { WorldState } from "../src/world/state/world.js";

const T0 = 1_796_289_841_882;
const s = (sec: number) => T0 + Math.round(sec * 1000);
/** 목련 180B 방 이름(twin/data/homes/mokryeon_180b/floorplan.json). */
const ROOMS = [{ id: "kitchen", label: "주방·식당" }, { id: "living", label: "거실·복도" }, { id: "bed_sw", label: "침실 1" }, { id: "entrance", label: "현관" }];

const person = (visible: boolean, count = visible ? 1 : 0): WorldView["person"] =>
  ({ visible, count, since_ms: null, last_seen_ms: null, position: null, position_ms: null, room: null, room_label: null, near: [], holding: [], facts: {}, answered_ms: null });

describe("사용자 방: 장면 그래프가 말한 사람 장소", () => {
  it("한 사람만 보인 사진(사용자 감지 하나와 답의 사람 하나가 같다)의 사람 장소만 사용자 방으로 남기고, 사용자 감지가 없는 사진(폰을 든 시연자)은 남기지 않는다", () => {
    const world = new WorldState({ surfaces: () => [], floorAt: () => 0, roomAt: () => null, roomNamed: roomByName(ROOMS), devices: () => [] });
    const photo = (sec: number, users: string[], room: string) => {
      const scene: SceneObservation = { objects: [], observations: [],
        household: { seats: "unknown", dining_food: "unknown", people: [{ id: "d1", attention: "unknown" }], cup_on_dining_table: null },
        relations: [{ subject: "person", relation: "sitting_on", object: "chair", place: room }, { subject: "person", relation: room, object: "none", place: room }] };
      world.applyScene("e" + sec, s(sec), scene, new Map(users.map((id) => [id, "person"])), undefined, s(sec), s(sec), undefined, "source");
      return world.view(s(sec)).person_said_room;
    };
    expect(photo(48.4, ["d1"], "living_room")).toEqual({ room: "living", at_ms: s(48.4) });
    expect(photo(78.2, [], "kitchen")).toEqual({ room: "living", at_ms: s(48.4) });
  });

  it("발 자리 자취가 없으면 그 방을 쓴다: 사람이 안 보이면 5분 안, 보이면 혼자 보이고 5초 안. 자취에 방이 있으면 자취가 먼저다", () => {
    const said = { room: "living", at_ms: s(48.4) };
    const at = (sec: number, p: WorldView["person"], extra: Partial<WorldView> = {}) => userRoomOf({ person: p, person_said_room: said, ...extra }, s(sec));
    // 치우기 끝 + 3초(81.2초): 사람은 안 보이고 마지막으로 말한 방은 32.8초 전
    expect(at(81.2, person(false))).toEqual(said);
    expect(at(48.4 + USER_ROOM_MS / 1000 + 1, person(false))).toBeNull();
    expect(at(48.4 + FRESH_MS / 1000, person(true))).toEqual(said);
    expect(at(48.4 + FRESH_MS / 1000 + 1, person(true))).toBeNull();
    expect(at(49, person(true, 2))).toBeNull();
    expect(at(81.2, person(false), { person_trail: [{ position: [5, 6], room: "kitchen", at_ms: s(40) }] })).toEqual({ room: "kitchen", at_ms: s(40) });
  });
});
