// 앉아 있음이 사진 사이에 끊기지 않고 이어지는 동안은 VLM이 자리 이름을 바꿔 불러도 같은 자리다: 판단 글은 처음 이름을 지킨다(2026-12-03 control 결정).
// 01은 소파에 앉은 사람을 사진마다 couch · chair로 번갈아 불렀고(자리가 화면 밖), 09는 소파에 앉은 사람을 48.4초 한 장 chair로 불렀다.
// 판단 글은 서버처럼 VLM 답마다 만든다(src/brain/userfsm/node.ts photo).
// 녹화 답(production-graph 캐시)을 읽기 층 → World State → 판단 글에 넣고, 코드가 정의와 맞춰 내는 자리 Trigger만 본다.
import { describe, expect, it } from "vitest";
import { cameraChanges } from "../src/brain/keyword/triggers.js";
import { replayRecorded, SLOW } from "./helpers/recorded-text.js";

const EVENT = /^\d{2}:\d{2}:\d{2} (start|end) /;

/** 판단 글마다 새로 생긴 start·end 줄에서 코드가 낸 자리 Trigger(이름, 영상 초). */
function seatTriggers(name: string): [string, number][] {
  const out: [string, number][] = [];
  let before = new Set<string>();
  for (const { text } of replayRecorded(name, { perAnswer: true })) {
    const events = text.split("\n").filter((l) => EVENT.test(l));
    const fresh = events.filter((l) => !before.has(l));
    before = new Set(events);
    for (const c of cameraChanges(fresh, text)) if (/^(left seat|sat down)\(/.test(c.def.name)) out.push([c.def.name, c.sec]);
  }
  return out;
}

describe("자리 이름은 앉아 있는 동안 처음 이름을 지킨다(녹화 답)", () => {
  it("01: 소파에 앉아 couch · chair로 번갈아 불려도 자리 떠남은 37초 무렵 자리 떠남(소파) 하나다", () => {
    const seats = seatTriggers("scene-01-watch");
    const left = seats.filter(([n]) => n.startsWith("left seat"));
    expect(left).toHaveLength(1);
    expect(left[0]![0]).toBe("left seat(sofa)");
    expect(Math.abs(left[0]![1] - 37)).toBeLessThanOrEqual(2);
    expect(seats.filter(([n]) => n === "sat down(chair)")).toEqual([]);
  }, SLOW);

  // 앉아 있다(사람, 소파) 끝은 그 자리가 화면에 보이는데 사람이 없거나 일어나 떠나는 것이 보일 때만이다(2026-12-03 control 결정).
  // 09는 50초부터 시연자 카메라가 부엌으로 가 소파 · 사람이 화면 밖이고(답에 소파 없음), 87초부터 돌아와 99.2 · 99.6초에 소파 곁에 선 사람을 본다(정답 표 101초)
  it("09: 소파에 옮겨 앉은 뒤 48.4초 한 장의 chair로 자리가 끝나지 않고(앉음(의자) 없음), 카메라가 소파를 벗어난 50초도 끝이 아니며, 자리 떠남(소파)은 소파 곁에 일어선 99초 무렵 하나다", () => {
    const seats = seatTriggers("scene-09-return");
    const sofa = seats.find(([n]) => n === "sat down(sofa)")!;
    expect(Math.abs(sofa[1] - 37)).toBeLessThanOrEqual(2);
    const after = seats.filter(([, s]) => s > sofa[1]);
    expect(after.filter(([n]) => n === "sat down(chair)")).toEqual([]);
    const left = after.filter(([n]) => n.startsWith("left seat"));
    expect(left.map(([n]) => n)).toEqual(["left seat(sofa)"]);
    expect(Math.abs(left[0]![1] - 101)).toBeLessThanOrEqual(2);
    expect(after.filter(([n]) => n === "sat down(sofa)")).toEqual([]);
  }, SLOW);
});
