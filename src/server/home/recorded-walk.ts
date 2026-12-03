// 녹화 모드 대기 자리 도착(src/act/robot/dock.ts)의 폰 격자 점: 지금 재생 중인 녹화 원본 위치(폰 서버 recordingNow)에서
// 영상 시각 걷기(placements.json walks) 자리를 가장 가까운 걷기 격자 점으로 낸다. 트윈 클로이드와 같은 함수(src/layout/timed-walk.ts)다.
// 영상 시각 걷기(촬영 칸 track video)가 아니거나 재생 중이 아니면 null이고, 그때는 실시간 도착 규칙(src/act/robot/station-arrival.ts)이다.
import type { SceneObject } from "../../contract/layout.js";
import { cloidWayOf, gridPoint, timedGridEye } from "../../layout/index.js";
import { cameraTrackReplay } from "../../phone/index.js";
import type { HomeCore } from "./core.js";
import type { WalkingCache } from "./walking.js";

export function recordedGridEye(core: Pick<HomeCore, "phone" | "startStore" | "scene">, walk: Pick<WalkingCache, "way">, videoDir: string | undefined): [number, number] | null {
  const at = core.phone?.recordingNow() ?? null;
  const start = core.startStore?.get() ?? null;
  const way = walk.way();
  const scene = core.scene;
  if (!at || !videoDir || !start || !way || !scene) return null;
  let replay;
  try { replay = cameraTrackReplay(videoDir, at.ref.replace(/^sha256:/, "")); } catch { return null; }
  if (replay.use !== "video") return null;
  const objects = scene.objects as SceneObject[];
  const byId = new Map(objects.map((o) => [o.id, o] as const));
  const idOf = (type: string) => objects.find((o) => o.type === type)?.id ?? null;
  const cloid = cloidWayOf(way, scene.stations, { table: idOf("dining_table"), sink: idOf("sink_counter") },
    (id) => byId.get(id)?.room ?? null, (id) => { const p = byId.get(id)?.plan?.position; return p ? [p[0], p[1]] : null; });
  const g = timedGridEye(way.grid, { position: [start.position[0], start.position[1]], yaw_deg: start.yawDeg }, replay.walks, cloid, at.offsetMs);
  return [g[0], g[1]];
}

/** 대기 자리 좌표: stations.json 값을 가장 가까운 걷기 격자 점으로(walkWay 대기 자리와 같다). 걷기 길 자료가 없으면 그대로. */
export function standbyPoint(walk: Pick<WalkingCache, "way">, position: readonly [number, number]): [number, number] {
  const way = walk.way();
  const g = way ? gridPoint(way.grid, [position[0], position[1]]) : position;
  return [g[0], g[1]];
}
