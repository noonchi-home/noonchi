// 기본 보기 벽·자르기(벽 보기 auto 하나): 안쪽 면이 카메라를 향한 바깥벽만 세우고
// 나머지 벽 위쪽은 숨긴다. 낮춘 벽의 문(문틀과 열리거나 닫힌 문짝)·창, 키 큰 가구(view.clip)는 자르기 높이(cut)에서 자르고 단면을 스텐실 뚜껑으로 어둡게 칠한다.
// 키 큰 가구는 자른 자리에 몸통 색 뚜껑을 덮어 꽉 찬 가구로 보이고, 낮춘 벽의 창은 그 자리 낮은 유리 난간이다.
import * as THREE from "three";
import { collectWalls, cutAction, furnitureAction, upperVisible } from "@viewer/walls.mjs";
import type { XZ } from "../../../../src/contract/plan.ts";
import { scene3d } from "../../../../src/design/tokens.ts";
import type { Manifest } from "./materials";
import { basis, type OrthoCamera } from "./projection";
import { seeThroughOpacity, unusedRoomParts } from "./see-through";

/** 자른 가구 속(뒷면) = 몸통 색 × 이 값(구운 빛 없이 그늘 정도). */
const INSIDE = 0.62;
/** 자른 가구 뚜껑 = 몸통 색 × 이 값(위에서 빛을 받는 윗면 정도). */
const LID = 0.9;
/** 뚜껑은 자르기 높이보다 이만큼 위(m): 자른 판 끝과 겹쳐 깜박이지 않게. */
const LID_LIFT = 0.002;
/** 비치는 벽 밑을 배경색으로 덮는 토막: 바닥판 밑(m)부터 바닥 바로 위(m)까지. 바닥 위로 3mm 올라와야 벽 자리 바닥 가장자리의 검은 줄이 가려진다. */
const FOOT_BOTTOM = -0.3;
const FOOT_TOP = 0.003;

export interface PlanWall { id: string; kind?: string; thickness?: number | null; a?: readonly number[] | null; b?: readonly number[] | null; faces?: { room?: string; normal: number[] }[] }
/** 서버 장면(/api/scene)에서 쓰는 칸만. */
export interface SceneData {
  plan: {
    rooms?: { id: string; polygon: XZ[] }[];
    walls: PlanWall[];
    doors?: { id: string; wall?: string; kind?: string; connects?: string[] }[];
    windows?: { id: string; wall?: string }[];
    wall_cut_height?: number;
  };
  objects: SceneEntry[];
}
export interface SceneEntry {
  id: string;
  type?: string;
  category?: string;
  mount?: string;
  room?: string | null;
  plan?: { wall?: string | null; elevation?: number } | null;
  attrs?: Record<string, unknown[]>;
  states?: Record<string, unknown>;
  state?: Record<string, unknown>;
}

const LID_SECTION = new THREE.Matrix4();

/**
 * 뚜껑의 세계 행렬: 가구 로컬 바닥 자리(판, 로컬 y 0)를 가구의 세로축을 따라 세계 y = 높이 평면에 옮긴 자리, 곧 가구와 그 평면이
 * 실제로 만나는 단면이다. 세계 점 = 가구 행렬 · (x, t, z), t는 그 점의 세계 y가 높이가 되는 로컬 y(x·z의 일차식)라 행렬 하나로 된다.
 * 편집기로 옮기거나(바닥 높이가 다른 방) 돌리거나 기울여도 맞고, 행렬만 다시 쓰고 새 객체를 만들지 않는다.
 * 가구가 그 평면과 만나지 않으면(세로축이 수평에 가깝거나, 바닥 자리 네 모서리의 단면 높이가 몸통 로컬 높이 box 밖) 숨긴다.
 * 제한: 부분 단면은 만들지 않는다. 기운 가구에서 절단면이 일부만 걸치면 뚜껑을 숨긴다(지금 트윈에 기운 가구가 없다).
 * 보일지는 lid.userData.on(기본 보기에서 자르는가)과 만남을 함께 본다. 숨김은 visible만 바꾼다.
 */
function levelLid(lid: THREE.Object3D, height: number, box: THREE.Box3): void {
  const fit = () => {
    const parent = lid.parent;
    if (!parent) return;
    const e = parent.matrixWorld.elements; // 열 우선: 세계 y = e[1]·x + e[5]·y + e[9]·z + e[13]
    let meets = Math.abs(e[5]!) >= 1e-6;
    if (meets) {
      const a = -e[1]! / e[5]!, c = -e[9]! / e[5]!, d = (height - e[13]!) / e[5]!;
      for (const x of [box.min.x, box.max.x]) for (const z of [box.min.z, box.max.z]) {
        const at = a * x + c * z + d; // 이 모서리에서 단면이 지나는 몸통 로컬 높이
        if (at < box.min.y - 1e-6 || at > box.max.y + 1e-6) meets = false;
      }
      LID_SECTION.set(1, 0, 0, 0, a, 1, c, d, 0, 0, 1, 0, 0, 0, 0, 1);
      lid.matrixWorld.multiplyMatrices(parent.matrixWorld, LID_SECTION);
      lid.matrixWorldNeedsUpdate = false;
    }
    lid.visible = lid.userData.on === true && meets;
  };
  lid.matrixAutoUpdate = false;
  lid.updateMatrixWorld = () => { fit(); };
  lid.updateWorldMatrix = (updateParents: boolean) => {
    if (updateParents) lid.parent?.updateWorldMatrix(true, false);
    fit();
  };
}

/** 구운 보기 카메라의 수평 방향(평면도 x, y = three x, z). */
export function viewHeading(v: OrthoCamera): [number, number] {
  const [x,y] = basis(v).toward;
  const horizontal = Math.hypot(x,y);
  return horizontal < 1e-9 ? [0,0] : [x/horizontal,-y/horizontal];
}

/** 기본 보기(auto)에서 위쪽까지 세우는 벽 id(정렬). */
export function raisedWalls(planWalls: PlanWall[], heading: [number, number]): string[] {
  return planWalls.filter((w) => upperVisible(w, { mode: "auto", heading })).map((w) => w.id).sort();
}

type Mats = THREE.Material | THREE.Material[];
const flat = (m: Mats) => [m].flat();

export function applyDefaultView(o: {
  root: THREE.Object3D;
  scene: THREE.Object3D;
  data: SceneData;
  view: Manifest["view"];
  dashboardFurniture?: boolean;
  heading: [number, number];
  cut: number;
  /** 단면 뚜껑 판의 가운데(three 좌표). */
  target: THREE.Vector3;
  find: (id: string) => THREE.Object3D | null;
  /** 안 쓰는 방 id(see-through.ts UNUSED_ROOMS). 기본 보기에서 그 방의 벽 · 문 · 창 · 가구 · 바닥을 늘 비쳐 보이게 그린다. */
  unused?: readonly string[];
  /** 안 쓰는 방에 닿아도 그대로 그리는 벽 id(see-through.ts SOLID_WALLS). */
  solidWalls?: readonly string[];
}) {
  const { root, scene, data, view, heading, cut, target, find } = o;
  const walls = collectWalls(root, data.plan.walls);
  const uppersFor = (direction: [number,number]) =>
    new Map(walls.map(w => [w.id,upperVisible(w as PlanWall,{mode:"auto",heading:direction})]));
  let upperByWall = uppersFor(heading);
  const wallOf = new Map<string, string>();
  for (const d of [...(data.plan.doors ?? []), ...(data.plan.windows ?? [])]) if (d.wall) wallOf.set(d.id, d.wall);

  const cutPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), cut);
  // 단면 뚜껑(스텐실): 자른 메시의 뒷면 +1·앞면 -1을 세고, 자르기 높이의 큰 판을 0이 아닌 곳에만 칠한다(three.js clipping stencil 예제와 같은 방식).
  const stencilMat = (side: THREE.Side, op: THREE.StencilOp) => new THREE.MeshBasicMaterial({
    side, clippingPlanes: [cutPlane], colorWrite: false, depthWrite: false, depthTest: false,
    stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilFail: op, stencilZFail: op, stencilZPass: op,
  });
  const stencilBack = stencilMat(THREE.BackSide, THREE.IncrementWrapStencilOp);
  const stencilFront = stencilMat(THREE.FrontSide, THREE.DecrementWrapStencilOp);
  const capPlane = new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
    name: "cap_plane", color: scene3d.wallCap, toneMapped: false, stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
  }));
  capPlane.position.set(target.x, cut, target.z);
  capPlane.renderOrder = 2;
  capPlane.name = "cap_plane";
  scene.add(capPlane);

  const clipState = new Map<THREE.Mesh, { orig: Mats; clipped: Mats; marks: THREE.Mesh[] }>();
  // 자른 재질은 원래 재질마다 하나: 메시마다 복사하면 그릴 때 재질을 메시 수만큼 바꾼다
  const clippedMats = new Map<string, THREE.Material>();
  const clippedOf = (x: THREE.Material) => {
    let c = clippedMats.get(x.uuid);
    if (!c) { c = Object.assign(x.clone(), { clippingPlanes: [cutPlane] }); clippedMats.set(x.uuid, c); }
    return c;
  };
  const setClipped = (node: THREE.Object3D, on: boolean, stencil = true) => {
    node.traverse((m) => {
      // 뒷면·뚜껑 메시는 자기 자른 재질이 있고 스텐실을 세면 안 된다(닫힌 몸이 아니다)
      if (!(m instanceof THREE.Mesh) || m.userData.isStencil || m.userData.isInside || m.userData.isLid) return;
      let st = clipState.get(m);
      if (!st && !on) return;
      if (!st) {
        const orig = m.material as Mats;
        const clipped = flat(orig).map(clippedOf);
        const solid = stencil && !flat(orig).some((x) => x.transparent);
        const marks = solid ? [stencilBack, stencilFront].map((mat) => {
          const s = new THREE.Mesh(m.geometry, mat);
          s.userData.isStencil = true;
          s.renderOrder = 1;
          s.name = `${m.name}_stencil`;
          m.add(s);
          return s;
        }) : [];
        st = { orig, clipped: Array.isArray(orig) ? clipped : clipped[0]!, marks };
        clipState.set(m, st);
      }
      m.material = on ? st.clipped : st.orig;
      for (const s of st.marks) s.visible = on;
    });
  };
  // 자른 키 큰 가구는 속이 보이는 열린 상자: 뒷면을 몸통 색(그늘 정도로 어둡게)으로 그린다
  const insideMats = new Map<string, THREE.MeshBasicMaterial>();
  const insideOf = (m: THREE.Material) => {
    let mat = insideMats.get(m.uuid);
    if (!mat) {
      const own = m as THREE.Material & { color?: THREE.Color; map?: THREE.Texture | null };
      mat = new THREE.MeshBasicMaterial({ name: `${m.name}_inside`, map: own.map ?? null, side: THREE.BackSide, clippingPlanes: [cutPlane] });
      if (own.color) mat.color.copy(own.color);
      mat.color.multiplyScalar(INSIDE);
      insideMats.set(m.uuid, mat);
    }
    return mat;
  };
  const insides = new Map<THREE.Mesh, THREE.Mesh>();
  const setInside = (node: THREE.Object3D, on: boolean) => {
    node.traverse((m) => {
      if (!(m instanceof THREE.Mesh) || m.userData.isStencil || m.userData.isInside) return;
      if (!insides.has(m) && on) {
        const mats = flat(m.material as Mats);
        if (mats.some((x) => x.transparent)) return;
        const inner = new THREE.Mesh(m.geometry, Array.isArray(m.material) ? mats.map(insideOf) : insideOf(mats[0]!));
        inner.userData.isInside = true;
        inner.name = `${m.name}_inside`;
        m.add(inner);
        insides.set(m, inner);
      }
      const inner = insides.get(m);
      if (inner) inner.visible = on;
    });
  };

  // 자른 키 큰 가구 뚜껑: 가구 로컬 경계 상자(자식 메시 전부)의 바닥 자리를 자르기 높이 바로 위에서 덮는 판.
  // 색은 몸통(이름이 _carcass, 없으면 가장 큰 메시) 재질 색. 문·손잡이가 뚜껑 아래에 있어 위에서 보면 꽉 찬 가구다
  const lids = new Map<THREE.Object3D, THREE.Mesh>();
  const setLid = (node: THREE.Object3D, on: boolean) => {
    if (!lids.has(node) && on) {
      node.updateWorldMatrix(true, true);
      const inv = node.matrixWorld.clone().invert();
      const box = new THREE.Box3();
      let body: THREE.Mesh | null = null;
      let bodyScore = -1;
      node.traverse((m) => {
        if (!(m instanceof THREE.Mesh) || m.userData.isStencil || m.userData.isInside || m.userData.isLid) return;
        m.geometry.computeBoundingBox();
        const b = m.geometry.boundingBox!.clone().applyMatrix4(inv.clone().multiply(m.matrixWorld));
        box.union(b);
        const size = b.getSize(new THREE.Vector3());
        const score = m.name.endsWith("_carcass") ? Infinity : size.x * size.y * size.z;
        if (score > bodyScore) { body = m; bodyScore = score; }
      });
      const own = body ? flat((body as THREE.Mesh).material as Mats)[0] as THREE.Material & { color?: THREE.Color; map?: THREE.Texture | null } : null;
      if (box.isEmpty() || !own) return;
      const mat = new THREE.MeshBasicMaterial({ name: `${own.name}_lid`, map: own.map ?? null });
      if (own.color) mat.color.copy(own.color);
      mat.color.multiplyScalar(LID);
      const size = box.getSize(new THREE.Vector3());
      // 판은 가구 로컬 바닥 자리(가운데 포함)에 두고 높이는 0: 세계 행렬을 그릴 때마다 levelLid가 자르기 높이에 맞춘다
      const geo = new THREE.PlaneGeometry(size.x, size.z).rotateX(-Math.PI / 2).translate((box.min.x + box.max.x) / 2, 0, (box.min.z + box.max.z) / 2);
      const lid = new THREE.Mesh(geo, mat);
      lid.userData.isLid = true;
      lid.name = `${node.name}_lid`;
      lid.userData.on = on;
      levelLid(lid, cut + LID_LIFT, box);
      node.add(lid);
      lids.set(node, lid);
    }
    const lid = lids.get(node);
    if (lid) { lid.userData.on = on; lid.updateMatrixWorld(); }
  };

  const tallClip = new Set(view.clip);
  const doorIds = new Set((data.plan.doors ?? []).map((d) => d.id));
  const hideIds = new Set(view.hide);
  const railOf = new Map<string, THREE.Object3D>();
  for (const [win, name] of Object.entries(view.rails ?? {})) {
    const n = root.getObjectByName(name);
    if (n) railOf.set(win, n);
  }
  const observer = new Set(["robot", "cloid", "클로이드"]);
  for (const e of data.objects) if (e.type === "robot" || e.type === "cloid") observer.add(e.id);
  const managed = data.objects.flatMap(e => {
    const node = find(e.id);
    if (!node) return [];
    const furniture = o.dashboardFurniture ? furnitureAction(e,doorIds) : null;
    const tall = tallClip.has(e.id);
    const rail = railOf.get(e.id);
    const doorParts: THREE.Object3D[] = [];
    if (doorIds.has(e.id)) node.traverse(n => {
      if (n.userData?.part === "leaf" || n.userData?.part === "panel") doorParts.push(n);
    });
    const variable = furniture || tall || rail || observer.has(e.id) || hideIds.has(e.id) || e.mount === "opening" || e.mount === "wall";
    return [{e,node,furniture,tall,rail,doorParts,variable}];
  });
  const unattachedObservers = [...observer].filter(id => !managed.some(({e}) => e.id === id)).flatMap(id => {
    const node = find(id);
    return node ? [{id,node,visible:node.visible}] : [];
  });
  // 안 쓰는 방: 기본 보기에서 늘 다 흐린 정도로 그린다. 합치지 않고(keep), 잘라도 어두운 단면 · 뚜껑 · 속을 달지 않는다(흐린 물건 위에 진하게 뜬다).
  const drawn = (root.getObjectByName("drawn")?.children ?? []).map(n => {
    const center = new THREE.Box3().setFromObject(n).getCenter(new THREE.Vector3());
    return {id:n.name.replace(/^drawn_/,""),at:[center.x,center.z] as XZ};
  });
  const unusedParts = unusedRoomParts(data,o.unused ?? [],drawn,o.solidWalls);
  const unused = new Map(unusedParts.ids.flatMap(id => {
    const node = find(id);
    return node ? [[id,node] as const] : [];
  }));
  // 비치는 벽 밑: 구운 빛이 벽 자리 바닥 가장자리를 검게 남겼다. 배경색 토막으로 덮어 벽이 없는 자리처럼 보이게 한다.
  const footMaterial = new THREE.MeshBasicMaterial({ name: "unused_wall_foot", color: scene3d.background, toneMapped: false });
  const feet = unusedParts.feet.map(({a:[ax,az],b:[bx,bz],thickness}) => {
    const foot = new THREE.Mesh(new THREE.BoxGeometry(Math.hypot(bx-ax,bz-az) + thickness,FOOT_TOP - FOOT_BOTTOM,thickness),footMaterial);
    foot.name = "unused_wall_foot";
    foot.position.set((ax+bx)/2,(FOOT_TOP+FOOT_BOTTOM)/2,(az+bz)/2);
    foot.rotation.y = -Math.atan2(bz-az,bx-ax);
    scene.add(foot);
    return foot;
  });
  const actions: Record<string, number> = {};
  const raised: string[] = [];
  // 비쳐 보이기: 통째로 서 있는 물건(standing)을 흐리게 그린다. 물건마다 흐린 정도가 달라 재질을 물건마다 따로 복사해 둔다.
  // 자르기를 다시 정할 때는 먼저 원래 재질로 되돌린다: 자른 재질 · 원래 재질을 고르는 쪽이 흐린 재질을 원래 것으로 알면 안 된다.
  const nodeOf = new Map(managed.map(({e,node}) => [e.id,node]));
  const standing: string[] = [];
  const faint = new Map<string, { solid: Map<THREE.Mesh, Mats>; copies: Map<string, THREE.Material>; level: number }>();
  let levels: ReadonlyMap<string, number> = new Map();
  let mapView = false;
  const levelOf = (id: string) => mapView && unused.has(id) ? 1 : standing.includes(id) ? levels.get(id) ?? 0 : 0;
  const solidify = (id: string) => {
    const state = faint.get(id);
    if (!state) return;
    for (const [mesh,material] of state.solid) mesh.material = material;
    state.solid.clear();
  };
  const paintSeeThrough = () => {
    for (const [id,state] of faint) {
      if (levelOf(id) > 0) continue;
      solidify(id);
      for (const copy of state.copies.values()) copy.dispose();
      faint.delete(id);
    }
    for (const id of new Set([...levels.keys(),...(mapView ? unused.keys() : [])])) {
      const node = nodeOf.get(id) ?? unused.get(id);
      const level = levelOf(id);
      if (!node || level <= 0) continue;
      const state = faint.get(id) ?? { solid: new Map<THREE.Mesh, Mats>(), copies: new Map<string, THREE.Material>(), level: -1 };
      // 그려 둔 그대로면 건너뛴다: 그림마다 부르고, 안 쓰는 방은 메시가 많다
      if (state.level === level && state.solid.size) continue;
      state.level = level;
      faint.set(id,state);
      const opacity = seeThroughOpacity(level);
      node.traverse((m) => {
        if (!(m instanceof THREE.Mesh) || m.userData.isStencil || m.userData.isInside || m.userData.isLid) return;
        if (!state.solid.has(m)) state.solid.set(m,m.material as Mats);
        const solid = state.solid.get(m)!;
        const faded = flat(solid).map((x) => {
          let copy = state.copies.get(x.uuid);
          // 깊이는 쓰지 않는다: 뒤에 그리는 반투명한 것(그림자 · 유리)이 흐린 물건에 가려 사라지지 않게.
          if (!copy) { copy = Object.assign(x.clone(), { transparent: true, depthWrite: false }); state.copies.set(x.uuid,copy); }
          copy.opacity = x.opacity * opacity;
          return copy;
        });
        m.material = Array.isArray(solid) ? faded : faded[0]!;
      });
    }
  };
  const setInterior = (interior: boolean, removed: (id: string) => boolean, activitySeat: string | null, initial = false) => {
    for (const id of faint.keys()) solidify(id);
    mapView = !interior;
    for (const foot of feet) foot.visible = !interior;
    standing.length = 0;
    raised.splice(0,raised.length,...walls.filter(w => upperByWall.get(w.id)).map(w => w.id).sort());
    for (const w of walls) if (w.upper instanceof THREE.Object3D) w.upper.visible = interior || upperByWall.get(w.id) === true;
    for (const rail of railOf.values()) rail.visible = false;
    for (const key of Object.keys(actions)) delete actions[key];
    for (const {e,node,furniture,tall,rail,doorParts,variable} of managed) {
      const hide = hideIds.has(e.id) && e.plan?.wall && upperByWall.get(e.plan.wall) === false;
      const wallAction = hide ? "hide" : tall ? "clip" : cutAction(e,upperByWall,cut,wallOf);
      const act = furniture ?? (rail && wallAction === "clip" ? "rail" : wallAction);
      actions[act] = (actions[act] ?? 0) + 1;
      if (!interior && act === "none" && !observer.has(e.id) && !removed(e.id)) standing.push(e.id);
      if ((!initial && !variable) || removed(e.id)) continue;
      if (rail) rail.visible = !interior && act === "rail";
      node.visible = interior ? !observer.has(e.id) : (act !== "hide" && act !== "rail") || activitySeat === e.id;
      if (furniture) continue;
      const clip = !interior && act === "clip";
      const faded = unused.has(e.id);
      for (const part of doorParts) {
        setClipped(part,clip,false);
        if (!faded) setInside(part,clip);
      }
      setClipped(node,clip,!tall && !faded);
      if (tall && !faded) {
        setInside(node,clip);
        setLid(node,clip);
      }
    }
    for (const {id,node,visible} of unattachedObservers) if (!removed(id)) node.visible = !interior && visible;
    capPlane.visible = !interior;
    paintSeeThrough();
  };
  setInterior(false,() => false,null,true);
  return {
    setInterior,
    setHeading(next: [number,number], removed: (id: string) => boolean, activitySeat: string | null) {
      const uppers = uppersFor(next);
      if (!walls.some(w => upperByWall.get(w.id) !== uppers.get(w.id))) return;
      upperByWall = uppers;
      setInterior(false,removed,activitySeat);
    },
    raised,
    actions,
    /** 지금 통째로 서 있는 물건 id: 자르거나 숨기지 않은 것. 이 가운데 몸을 가린 것만 비쳐 보이게 할 수 있다. */
    standing,
    /** 물건 id → 흐린 정도(0 그대로 … 1 다 흐림). 빠진 물건은 원래 재질로 돌아온다. 넘긴 표를 그대로 들고 있다가 자르기를 다시 정할 때 또 읽는다. */
    setSeeThrough(next: ReadonlyMap<string, number>) {
      levels = next;
      paintSeeThrough();
    },
    uppers: walls.flatMap((w) => (w.upper instanceof THREE.Object3D ? [w.upper] : [])),
    rails: [...railOf.values()],
    keep: [...managed.filter(object => object.variable).map(object => object.node),...unattachedObservers.map(({node}) => node),...unused.values()],
  };
}
