// 걷기 지도(폰 안내, walkingMap)와 걷기 길 자료(계획 선, walkWay) 캐시: 지금 배치(배치 편집기 물건)와 자리 지도(stations)로 만든다.
// 장면 객체가 바뀌거나, 배치를 고치거나(editor.geometryRevision), 설정 화면에서 자리 지도를 저장할 때(core.stationsRevision) 다시 만든다.
import type { Plan2 } from "../../contract/events.js";
import { floorPlanFrom, walkPoints, walkSnap, walkWay, walkingMap, type WalkWay } from "../../layout/index.js";
import type { HomeCore } from "./core.js";

export interface WalkingCache {
  /** 폰 걷기 안내 지도. 장면이 없으면 null. */
  map(): ReturnType<typeof walkingMap> | null;
  /** 계획 선 걷기 길 자료. 장면이 없으면 null. */
  way(): WalkWay | null;
}

export function walkingCache(core: Pick<HomeCore, "scene" | "layout" | "stationsRevision">): WalkingCache {
  let key: readonly unknown[] | null = null;
  let map: ReturnType<typeof walkingMap> | null = null;
  let way: WalkWay | null = null;
  const fresh = (): boolean => {
    const scene = core.scene, layout = core.layout, editor = layout?.editor;
    if (!scene) return false;
    const next = [scene, editor?.geometryRevision ?? 0, core.stationsRevision];
    if (!key || next.some((v, i) => v !== key![i])) {
      key = next;
      const current = editor ? { ...scene, objects: editor.objects() } : scene;
      const footprint = (type: string) => layout?.catalog.get(type)?.footprint;
      map = walkingMap(floorPlanFrom(current), current, footprint);
      way = walkWay(current, footprint);
    }
    return true;
  };
  return { map: () => (fresh() ? map : null), way: () => (fresh() ? way : null) };
}

/** 폰 눈 자리 → 걷기 격자 자리(src/layout/walk-snap.ts, 사용자 지시 2026-12-03 「이동은 트윈 그리드로 보정」). 방향 · 높이 · 기울기는 그대로.
 *  실시간 눈(트윈 표시 · 계획 · 실행 추적 · 집 상태 눈)은 snap, 보정 기록은 파일 값 그대로 두고 읽을 때 points. 장면이 없으면 그대로. */
export interface EyeWalker {
  snap(p: Plan2): Plan2;
  points<P extends { ms: number; position: Plan2 }>(points: readonly P[]): P[];
}

/** 집 하나에 하나(core.eyeWalk): 처음 부를 때 걷기 길 자료 캐시와 함께 만든다. */
export function eyeWalkerOf(core: HomeCore): EyeWalker {
  if (core.eyeWalk) return core.eyeWalk;
  const cache = walkingCache(core);
  core.eyeWalk = {
    snap: (p) => { const way = cache.way(); return way ? walkSnap(way, p) : p; },
    points: (points) => { const way = cache.way(); return way ? walkPoints(way, points) : [...points]; },
  };
  return core.eyeWalk;
}
