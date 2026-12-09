// 비쳐 보이기: 카메라에서 볼 때 사람 · CLOiD 앞을 가린 키 큰 물건(문 · 붙박이장 · 냉장고)을 흐리게 그려 뒤가 보이게 한다.
// 여기는 어느 물건이 가리는지와 흐려지는 정도만 셈한다. 재질은 cutaway.ts가 바꾼다(메시 재질을 바꾸는 곳은 거기 하나다).
import * as THREE from "three";
import type { XZ } from "../../../../src/contract/plan.ts";
import { roomAt } from "../../../../src/layout/browser.ts";
import type { SceneData } from "./cutaway";

/** 비쳐 보이는 물건의 불투명도: 어디 있는지만 알아볼 만큼 남긴다. */
export const SEE_THROUGH_OPACITY = 0.14;
/** 윗면이 이보다 낮은 물건(m)은 그대로 둔다: 식탁 · 소파 · 조리대는 몸을 다 가리지 못하고, 흐려지면 그 위의 사람 · 물건이 떠 보인다. */
export const BLOCKER_TOP_M = 1.2;
/** 흐려지거나 돌아오는 데 걸리는 시간(초). */
export const FADE_S = 0.25;

/** 사람이나 CLOiD의 몸: 아래(m)부터 위(m)까지, 반지름(m)의 기둥. 앉은 사람은 앉은 자리부터다: 발은 어차피 의자 · 소파 뒤에 있다. */
export interface Body { x: number; z: number; bottom: number; top: number; radius: number }
export interface Blocker { id: string; box: THREE.Box3 }

/**
 * 몸에서 보는 점: [아래에서 위까지의 비율, 옆으로, 카메라 쪽으로](뒤 둘은 반지름의 배수). 한쪽 어깨나 발만 가려도 잡는다.
 * 발치는 카메라 쪽 가장자리에서 본다: 화면에서 몸의 맨 아래가 거기라, 앞에 선 문의 윗변이 그 자리부터 가린다.
 */
const SAMPLES = [
  [.04,-.8,.5],[.04,0,.8],[.04,.8,.5],
  [.5,-.8,0],[.5,0,0],[.5,.8,0],
  [.92,-.5,0],[.92,0,0],[.92,.5,0],
] as const;

const ray = new THREE.Ray();
const right = new THREE.Vector3();
const forward = new THREE.Vector3();
const UP = new THREE.Vector3(0,1,0);

/**
 * 몸 앞을 가린 물건의 id. toward는 장면에서 카메라 쪽을 가리키는 단위 벡터다(평행 투영이라 어느 점에서나 같다).
 * 몸의 점에서 카메라 쪽으로 그은 선이 물건 상자를 지나면 그 물건이 그 점을 가린다.
 */
export function covering(toward: THREE.Vector3, bodies: readonly Body[], blockers: readonly Blocker[]): Set<string> {
  const covered = new Set<string>();
  const tall = blockers.filter(({box}) => box.max.y >= BLOCKER_TOP_M);
  if (!tall.length) return covered;
  right.crossVectors(UP,toward);
  if (right.lengthSq() < 1e-9) right.set(1,0,0);
  right.normalize();
  // 바로 위에서 보면 카메라 쪽 가장자리가 따로 없다.
  forward.set(toward.x,0,toward.z);
  if (forward.lengthSq() > 1e-9) forward.normalize();
  ray.direction.copy(toward);
  for (const {x,z,bottom,top,radius} of bodies) for (const [share,side,front] of SAMPLES) {
    ray.origin.set(x + (right.x * side + forward.x * front) * radius,bottom + (top - bottom) * share,z + (right.z * side + forward.z * front) * radius);
    for (const {id,box} of tall) if (!covered.has(id) && ray.intersectsBox(box)) covered.add(id);
  }
  return covered;
}

/**
 * 흐린 정도(0 그대로 … 1 다 흐림)를 dt초만큼 옮긴다. 다 돌아온 물건은 지운다. 아직 옮기는 중이면 true.
 * dt 0(쉬다가 처음 그리는 그림)은 그대로 두고 다음 그림을 기다린다. 시간이 뛰었거나 거꾸로 갔으면 바로 맞춘다.
 */
export function fadeStep(levels: Map<string,number>, covered: ReadonlySet<string>, dt: number): boolean {
  const step = dt === 0 ? 0 : dt < 0 ? 1 : Math.min(1,dt / FADE_S);
  for (const id of covered) if (!levels.has(id)) levels.set(id,0);
  let moving = false;
  for (const [id,level] of levels) {
    const goal = covered.has(id) ? 1 : 0;
    const next = goal > level ? Math.min(goal,level + step) : Math.max(goal,level - step);
    if (next === 0 && goal === 0) levels.delete(id);
    else levels.set(id,next);
    if (next !== goal) moving = true;
  }
  return moving;
}

/** 흐린 정도에 맞는 불투명도 배수. */
export const seeThroughOpacity = (level: number) => 1 + (SEE_THROUGH_OPACITY - 1) * level;

/**
 * 집마다 안 쓰는 방(사람 · CLOiD가 가지 않는 방). 기본 보기에서 벽 · 문 · 창 · 가구 · 바닥까지 문처럼 늘 비쳐 보이게 그린다.
 * 발코니는 바깥이라 그대로 두되, 식탁 뒤 발코니(balcony_north)는 사용자 요청(2026-12-09)으로 흐린다. 사용자가 고른 시안 「투명 A」(2026-12-09)다.
 */
export const UNUSED_ROOMS: Record<string, readonly string[]> = {
  mokryeon_180b: ["bath_center","bath_west","bath_east","closet","alpha","bed_sw","bed_se","bed_ne","vestibule","entrance","balcony_north"],
};

/**
 * 집마다 안 쓰는 방에 닿아도 늘 그대로 그리는 벽. mokryeon_180b: 식탁 뒤 벽. 흐린 발코니를 이 벽이 막아 식탁 뒤가 벽으로 보인다
 * (사용자 요청 2026-12-09: 「베란다는 그냥 벽으로」).
 */
export const SOLID_WALLS: Record<string, readonly string[]> = {
  mokryeon_180b: ["balcony_north_bottom"],
};

/** 비쳐 보이게 그리는 벽의 바닥 자리: 평면 양 끝(m)과 두께(m). */
export interface WallFoot { a: XZ; b: XZ; thickness: number }

/** 벽 가운데에서 벽 면 밖으로 이만큼(m) 떨어진 점이 든 방을 그 벽이 닿은 방으로 본다. */
const WALL_SIDE_M = .2;

/**
 * 안 쓰는 방에 딸린 것의 id와, 비쳐 보이게 그리는 벽의 바닥 자리.
 * 벽: 가운데 양옆 어느 한쪽이 안 쓰는 방이면 비친다(쓰는 방과 맞닿은 벽도). 여러 방에 걸친 긴 벽은 가운데가 닿은 방을 따른다.
 * 건물 기둥 · 샤프트(양 끝이 없는 벽)와 solid에 든 벽은 그대로 둔다.
 * 문은 안 쓰는 방으로 이어지면, 창은 비치는 벽에 있으면, 물건은 그 방에 있으면 비친다. drawn은 장면 물건이 아닌 구운 설비(변기 · 세면대 · 욕조)의 id와 평면 자리다.
 * 바닥 · 걸레받이 · 바닥판은 구운 노드 이름(floor_방 · baseboard_방 · slab)이다. 구운 빛은 벽이 섰던 자리를 검게 남겨서, 벽이 비치면
 * 그 아래 바닥판과 그 벽에 붙은 방의 걸레받이 뒷면이 검게 드러난다: 이것들도 비치게 한다.
 */
export function unusedRoomParts(scene: SceneData, unused: readonly string[], drawn: readonly {id: string; at: XZ}[],
  solid: readonly string[] = []): {ids: string[]; feet: WallFoot[]} {
  if (!unused.length) return {ids:[],feet:[]};
  const quiet = new Set(unused);
  const plan = {rooms:scene.plan.rooms ?? []};
  const inQuiet = (at: XZ) => quiet.has(roomAt(plan,at) ?? "");
  const feet: WallFoot[] = [];
  const walls = scene.plan.walls.filter(wall => {
    const {thickness} = wall;
    if (wall.a?.length !== 2 || wall.b?.length !== 2 || !thickness || solid.includes(wall.id)) return false;
    const a: XZ = [wall.a[0]!,wall.a[1]!], b: XZ = [wall.b[0]!,wall.b[1]!];
    const length = Math.hypot(b[0]-a[0],b[1]-a[1]);
    if (length < 1e-6) return false;
    const away = thickness/2 + WALL_SIDE_M;
    const [nx,nz] = [-(b[1]-a[1])/length*away,(b[0]-a[0])/length*away];
    const [mx,mz] = [(a[0]+b[0])/2,(a[1]+b[1])/2];
    if (!inQuiet([mx+nx,mz+nz]) && !inQuiet([mx-nx,mz-nz])) return false;
    feet.push({a,b,thickness});
    return true;
  });
  const faded = new Set(walls.map(w => w.id));
  const besideFaded = new Set(walls.flatMap(w => (w.faces ?? []).flatMap(f => f.room ? [f.room] : [])));
  const ids = [
    ...scene.objects.filter(o => o.room && quiet.has(o.room)).map(o => o.id),
    ...(scene.plan.doors ?? []).filter(d => d.connects?.some(room => quiet.has(room))).map(d => d.id),
    ...walls.map(w => `wall_${w.id}`),
    ...(scene.plan.windows ?? []).filter(w => w.wall && faded.has(w.wall)).map(w => w.id),
    ...drawn.filter(({at}) => inQuiet(at)).map(({id}) => id),
    ...unused.map(room => `floor_${room}`),
    ...[...besideFaded].map(room => `baseboard_${room}`),
    "slab",
  ];
  return {ids:[...new Set(ids)],feet};
}
