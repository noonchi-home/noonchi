// 폰 보정 화면의 걷기 길 자리(순수 함수): 걷기 길 영상(placements.json track video)은 렌더 · 녹화 재생이 클로이드 자리를
// 영상 시각 걷기(src/layout/timed-walk.ts cloidTimed)로 정하고 방향만 기록에서 쓴다. 보정 화면도 같은 자리에 눈을 두어
// 사용자가 렌더와 같은 자리에서 보며 방향을 맞추게 한다. 다른 설정(pose · yaw)은 폰 눈 자리 그대로다.
// 걷기 길(sceneWay)은 대시보드 녹화 재생(Dashboard.tsx)과 같은 cloidWay: 식탁 · 싱크대, 물건 방은 장면 room(없으면 평면 방 다각형).
import type { CameraTrackReplay, CameraTrackSegment, CameraTrackVideo } from "../../../src/contract/camera-track.ts";
import { cloidTimed, cloidWay, floorPlanFrom, roomAt, type CloidWay, type XZ } from "../../../src/layout/browser.ts";

type Scene = Parameters<typeof cloidWay>[0];

/** 걷기 길 영상의 영상 시각 ms 클로이드 자리. 걷기 길 영상이 아니거나 시작 자리 · 걷기 길을 모르면 null(폰 눈 자리를 쓴다). */
export function walkPlace(replay: CameraTrackReplay | null | undefined, start: CameraTrackVideo["start"], way: CloidWay | null, ms: number): XZ | null {
  if (replay?.use !== "video" || !start || !way) return null;
  const at = cloidTimed(start, replay.walks, way, ms).eye.position;
  return [at[0], at[1]];
}

/** 칸 시작 자리를 걷기 길 자리로 옮긴다(방향 · 시각은 그대로). 자리가 없으면 그대로. */
export function onWalk(seg: CameraTrackSegment | null, place: XZ | null): CameraTrackSegment | null {
  return seg && place ? { ...seg, position: place } : seg;
}

/** 장면(/api/scene)만으로 만든 걷기 길. 격자를 만들 수 없는 장면이면 던진다. */
export function sceneWay(scene: Scene): CloidWay {
  type Thing = { id?: unknown; type?: unknown; room?: unknown; plan?: { position?: unknown } };
  const things = (Array.isArray(scene.objects) ? scene.objects : []) as Thing[];
  const idOf = (type: string) => { const o = things.find((x) => x.type === type); return typeof o?.id === "string" ? o.id : null; };
  const positionOf = (id: string): XZ | null => {
    const p = things.find((x) => x.id === id)?.plan?.position;
    return Array.isArray(p) && typeof p[0] === "number" && typeof p[1] === "number" ? [p[0], p[1]] : null;
  };
  const fp = floorPlanFrom(scene);
  const roomOf = (id: string) => {
    const room = things.find((x) => x.id === id)?.room;
    if (typeof room === "string") return room;
    const p = positionOf(id);
    return p ? roomAt(fp, p) : null;
  };
  return cloidWay(scene, { table: idOf("dining_table"), sink: idOf("sink_counter") }, roomOf, positionOf);
}
