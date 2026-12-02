// 마시는 중 근거는 지금 사람 등장(또는 안 보임)이 시작된 뒤 찍힌 사진만 센다(src/observe/pipeline.ts가 World State 사람 since_ms를 넘긴다).
// 식탁에서 마시다 떠나 소파에 앉은 사람을 떠나기 전 사진의 입에 댐으로 「마시는 중」이라 하면, 쓰는 중 지킴(src/manage/use.ts)이 컵을 계속 붙잡아
// 미리 만든 컵 치우기가 시작하지 못한다(tests/goal-e2e.test.ts).
import { describe, expect, it } from "vitest";
import type { SceneGraph, SceneObservation } from "../src/contract/observe.js";
import { SceneGraphReader, type GraphPhoto } from "../src/world/index.js";

const PERSON = { id: "d1", class: "person", box: [200, 60, 120, 200] as [number, number, number, number] };
const CUP = { id: "d2", class: "cup", box: [260, 150, 30, 30] as [number, number, number, number] };
const photo = (at: number, dets: GraphPhoto["dets"], relations: SceneGraph["relations"]): GraphPhoto =>
  ({ frameId: `f${at}`, at, width: 480, height: 270, dets, graph: { relations } });
/** 식탁 의자에 앉아 컵을 들어 입에 댄 사진. */
const sip = (at: number) => photo(at, [PERSON, CUP], [
  { subject: "d1", relation: "sitting_on", object: "chair", place: "unknown" },
  { subject: "d1", relation: "holding", object: "d2", place: "unknown" },
  { subject: "d1", relation: "mouth_on", object: "d2", place: "unknown" },
]);
/** 소파에 앉은 사진(컵 없음). */
const couch = (at: number) => photo(at, [PERSON], [{ subject: "d1", relation: "sitting_on", object: "couch", place: "unknown" }]);
/** 식탁 의자에 앉아 있기만 한 사진. */
const chair = (at: number) => photo(at, [PERSON, CUP], [{ subject: "d1", relation: "sitting_on", object: "chair", place: "unknown" }]);
const drinking = (s: SceneObservation) => s.observations.some((o) => o.object_id === "d1" && o.state === "drinking");

describe("마시는 중 근거와 사람 등장", () => {
  it("경계 앞 사진의 입에 댐은 경계 뒤에 다시 보인 사람을 마시는 중으로 만들지 않는다", () => {
    const open = new SceneGraphReader();
    open.read(sip(1000));
    expect(drinking(open.read(couch(2000)))).toBe(true);
    const bounded = new SceneGraphReader();
    bounded.read(sip(1000));
    expect(drinking(bounded.read(couch(2000), 1500))).toBe(false);
  });

  it("경계 뒤 사진끼리는 그대로 최근 사진의 앉음과 입에 댐으로 마시는 중이다", () => {
    const reader = new SceneGraphReader();
    reader.read(sip(1000), 500);
    expect(drinking(reader.read(chair(2000), 500))).toBe(true);
  });
});
