// 같은 구운 GLB를 지도 정사영 또는 등록된 눈의 실내 투시로 그린다.
// 불러오기 차례: 톤 → 렌더러 → 장면·자산 받기 → 구운 재질 → 빛 → 기본 보기 벽 → 땅 그림자 → 상태 → 정적 합치기 → 첫 그림.
// 가전 상태(states)·배치 보정(layout)은 live.ts attachLive가 /events 메시지로 바꾼다.
// 맞춘 눈(보는 방향 시야각 부채꼴, eye.ts)은 집을 그린 뒤 깊이를 보지 않고 따로 그린다: 벽·가구에 가리지 않는다. 대시보드가 setEye로 넣는다.
// 부채꼴은 방 안·벽에서 떨어진 자리에 서고 새 자리까지 문을 지나 걸어간다(walk.ts, 그리는 자리만). 걷는 동안 그림마다 다시 그린다.
// 색은 토큰(scene3d)만 쓴다.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { EyeEvent, Plan2 } from "../../../../src/contract/events.ts";
import { scene3d } from "../../../../src/design/tokens.ts";
import type { CaptureSurface } from "./capture-surface";
import { reviewedCloidCupYaw, reviewedCloidReach, reviewedResidentCup, type CupGrip } from "./cup-placement";
import { CloidView, type CloidMotion } from "./cloid";
import { BAKED_SCENE_PATH, SCENE_PATH } from "../../../../src/shared/scene-paths.ts";
import { applyDefaultView, viewHeading, type SceneData } from "./cutaway";
import { FAN, createEyeFan, fanRim, type EyeFan } from "./eye";
import { bakedGround } from "./ground";
import { GroundRoutes, type GroundGuide } from "./ground-route";
import { HOME_LIGHTS, addLights } from "./light";
import { LayoutOps } from "./live";
import { asLightmap, bakeMaterials, type Lightmaps, type Manifest } from "./materials";
import { StaticMerge } from "./merge";
import { MUG_RIM_HEIGHT, MUG_RIM_RADIUS } from "./mug";
import { BAKE_VIEWS, type OrthoCamera } from "./projection";
import { ResidentView, type ResidentAsset, type ResidentPlacement } from "./resident";
import { RenderLoop } from "./schedule";
import { SOLID_WALLS, UNUSED_ROOMS, covering, fadeStep, type Blocker } from "./see-through";
import { TwinStates } from "./states";
import { surfaceContacts, type SurfaceLocation } from "./surface-contact";
import { installAgxHighContrast } from "./tone";
import { liveWalkGuide, type LiveWalkGuide } from "./walk";
import { between, ease, mapProjection, placeCamera, placeEyeCamera, viewTarget, type Box, type MapCamera, type TwinEye } from "./view";

/** 구운 자산 주소. 서버는 /twin/<경로>를 지금 집 폴더에서 찾는다. */
const BAKE = "/twin/bake/";
const ANISO = 16;
const SUPERSAMPLE_PIXEL_BUDGET = 1920 * 1080;
type Surface = "object" | "screen" | "screen-top" | "basin" | "top" | "seat";
type Anchor = [number, number, number];

function renderScale({ width, height }: Box, dpr: number): number {
  const supersampling = Math.min(1.5, Math.sqrt(SUPERSAMPLE_PIXEL_BUDGET / (width * height)));
  return Math.max(Math.min(dpr, 2), supersampling);
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  return (await res.json()) as T;
}

/** 집 전체가 상자를 꽉 채우는 지도 카메라(그림 가운데, cover 배율). */
export const wholeCamera = (v: OrthoCamera, box: Box): MapCamera => ({ cx: v.width / 2, cy: v.height / 2, scale: Math.max(box.width / v.width, box.height / v.height) });

/** data: 구운 장면(/api/scene/baked, 배치를 고치기 전). 구운 GLB 물건의 상태·정적 합치기·기본 보기를 잇는다. layout: 고친 배치(/api/scene). 부채꼴 걷기 격자를 만든다. */
interface Loaded { data: SceneData; layout: SceneData; manifest: Manifest; gltf: { scene: THREE.Group }; ground: THREE.Texture | null; maps: Lightmaps; json: EngineIo["json"]; unused: readonly string[]; solidWalls: readonly string[] }

/** 엔진이 밖에서 받는 것: 렌더러, 서버 JSON, 구운 GLB, 그림. 시험은 가짜로 바꿔 넣어 불러오기·생성자를 그대로 지난다. */
export interface EngineIo {
  renderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer;
  json<T>(url: string): Promise<T>;
  gltf(url: string): Promise<ResidentAsset>;
  texture(url: string): Promise<THREE.Texture>;
}
const WEB_IO: EngineIo = {
  renderer: (canvas) => new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true, preserveDrawingBuffer: false }),
  json: getJson,
  gltf: (url) => new GLTFLoader().loadAsync(url),
  texture: (url) => new THREE.TextureLoader().loadAsync(url),
};

/** 트윈이 읽는 두 장면: 구운 장면(baked)과 고친 배치(layout). 서버 배치 맞추기 메시지는 구운 장면과의 차이만 보낸다(뺀 물건은 remove로 떼고 숨긴다). */
export async function twinScenes(get: <T>(url: string) => Promise<T>): Promise<{ baked: SceneData; layout: SceneData }> {
  const [{ scene: baked }, { scene: layout }] = await Promise.all([get<{ scene: SceneData }>(BAKED_SCENE_PATH), get<{ scene: SceneData }>(SCENE_PATH)]);
  return { baked, layout };
}

/** 정적 합치기: 움직이는 것(keep: 위쪽 벽·난간, 벽걸이·문·창, 키 큰 가구 clip, 가전 dynamic)과 지금 숨은 것은 뺀다. objects는 구운 장면 물건이다:
 *  메시 주인(물건 id)을 알아야 배치에서 뺀 물건을 합친 메시에서 뗄 수 있다. 짓기(build)는 부르는 쪽이 한다. */
export function bakedMerge(scene: THREE.Object3D, root: THREE.Object3D, objects: readonly { id: string; mount?: string }[], o: { clip: readonly string[]; dynamic: readonly string[]; keep: readonly THREE.Object3D[] }, find: (id: string) => THREE.Object3D | null): StaticMerge {
  const movable = new Set<THREE.Object3D>();
  const hold = (n: THREE.Object3D | null) => n?.traverse((x) => { movable.add(x); });
  for (const n of o.keep) hold(n);
  const clip = new Set(o.clip);
  const dynamic = new Set(o.dynamic);
  const owner = new Map<THREE.Object3D, string>();
  for (const e of objects) {
    const node = find(e.id);
    if (!node) continue;
    node.traverse((x) => { if (!owner.has(x)) owner.set(x, e.id); });
    if (e.mount === "wall" || e.mount === "opening" || clip.has(e.id) || dynamic.has(e.id)) hold(node);
  }
  const statics: THREE.Mesh[] = [];
  root.traverse((n) => { if (n instanceof THREE.Mesh && n.userData.baked && !movable.has(n) && shownInTree(n)) statics.push(n); });
  return new StaticMerge(scene, statics, (m) => owner.get(m) ?? null);
}

export class TwinEngine {
  private captureSurface: CaptureSurface | null = null;
  setCaptureSurface(surface: CaptureSurface | null) {
    this.captureSurface = surface;
    this.requestRender();
  }
  readonly scene = new THREE.Scene();
  private readonly floorRoutes = new THREE.Group();
  private readonly cloidRoute = new GroundRoutes(this.floorRoutes);
  private readonly routeGuides = new GroundRoutes(this.floorRoutes);
  private readonly mapCamera = new THREE.OrthographicCamera();
  private readonly eyeCamera = new THREE.PerspectiveCamera(40, 1, 0.03, 100);
  private interior = false;
  private activitySeat: string | null = null;
  private pulledSeat: {node:THREE.Object3D; x:number; pull:number} | null = null;
  private readonly cutaway: ReturnType<typeof applyDefaultView>;

  get camera(): THREE.OrthographicCamera | THREE.PerspectiveCamera {
    return this.interior ? this.eyeCamera : this.mapCamera;
  }
  readonly root: THREE.Group;
  readonly states: TwinStates;
  readonly merge: StaticMerge;
  /** 배치 보정(옮기기·더하기·빼기). */
  readonly layout: LayoutOps;
  readonly info: { raised: string[]; actions: Record<string, number>; materials: Record<string, number>; merged: { before: number; after: number } };
  /** 맞춘 눈 층(부채꼴). 집 그림 위에 그린다. */
  private readonly eyeLayer = new THREE.Scene();
  private readonly eye: EyeFan;
  private readonly guide: LiveWalkGuide;
  private readonly loop: RenderLoop;
  private readonly resident: ResidentView;
  private readonly cloid: CloidView;
  private reviewedCupMs: number | undefined;
  private grippedCup: {mug:THREE.Object3D; grip:CupGrip} | null = null;
  private cloidYaw = 0;
  private cloidBodyYaw: number | null = null;
  private cloidMotion: CloidMotion | null = null;
  private readonly views = new Set<(c: MapCamera) => void>();
  private readonly draws = new Set<() => void>();
  private readonly anchors = new Map<string, Map<Surface, Anchor | null>>();
  /** 비쳐 보이기: 물건 id → 흐린 정도, 물건 상자(합쳐 그리는 물건은 빈 상자), 장면에서 카메라 쪽. */
  private readonly faded = new Map<string, number>();
  private readonly blockerBoxes = new Map<string, THREE.Box3>();
  private readonly towardCamera = new THREE.Vector3();
  private readonly contacts = new Map<string, Map<string, readonly Anchor[]>>();
  private box: Box;
  private cur: MapCamera;
  private sent: MapCamera | null = null;
  private anim: { from: MapCamera; to: MapCamera; t0: number; ms: number } | null = null;
  private last = 0;
  private archiveTime:number|undefined;
  archiveMoving=false;
  private renders = 0;
  private disposed = false;

  static async load(o: { canvas: HTMLCanvasElement; home: string; box: Box; dpr: number; eye?: TwinEye | null; io?: EngineIo }): Promise<TwinEngine> {
    const io = o.io ?? WEB_IO;
    const view = BAKE_VIEWS[o.home];
    const light = HOME_LIGHTS[o.home];
    if (!view || !light) throw new Error(`no baked view for ${o.home}`);
    installAgxHighContrast();
    const renderer = io.renderer(o.canvas);
    try {
      renderer.setDrawingBufferSize(o.box.width, o.box.height, renderScale(o.box, o.dpr));
      renderer.toneMapping = THREE.CustomToneMapping;
      renderer.toneMappingExposure = 1;
      renderer.shadowMap.enabled = false;
      renderer.localClippingEnabled = true;
      // 한 그림에 두 번(집, 맞춘 눈) 그리니 그림마다 직접 센다
      renderer.info.autoReset = false;
      const [{ baked: data, layout }, manifest] = await Promise.all([twinScenes(io.json), io.json<Manifest>(`${BAKE}manifest.json`)]);
      const [gltf, ground, ...lms] = await Promise.all([
        io.gltf(BAKE + manifest.glb),
        manifest.ground ? io.texture(BAKE + manifest.ground.file) : Promise.resolve(null),
        ...manifest.lightmaps.map((lm) => io.texture(BAKE + lm.webp)),
      ]);
      const maps: Lightmaps = Object.fromEntries(manifest.lightmaps.map((lm, i) => [lm.name, { tex: asLightmap(lms[i]!, manifest.channel, lm.name), intensity: lm.intensity }]));
      const engine = new TwinEngine(renderer, view, light, o.box, o.dpr, { data, layout, manifest, gltf, ground, maps, json: io.json, unused: UNUSED_ROOMS[o.home] ?? [], solidWalls: SOLID_WALLS[o.home] ?? [] },
        name => io.gltf(`/models/${name}.glb`));
      await renderer.compileAsync(engine.scene, engine.camera);
      // 눈이 처음 올 때 셰이더를 만들며 끊기지 않게 숨은 부채꼴 재질도 미리 만든다
      await renderer.compileAsync(engine.eyeLayer, engine.camera);
      if (o.eye) engine.setFirstPersonPose(o.eye);
      engine.draw(performance.now());
      return engine;
    } catch (e) {
      renderer.dispose();
      throw e;
    }
  }

  private constructor(
    readonly renderer: THREE.WebGLRenderer,
    readonly view: OrthoCamera,
    light: (typeof HOME_LIGHTS)[string],
    box: Box,
    private readonly dpr: number,
    { data, layout, manifest, gltf, ground, maps, json, unused, solidWalls }: Loaded,
    loadActor: (name: "resident" | "cloid") => Promise<ResidentAsset>,
  ) {
    this.box = { width: box.width, height: box.height };
    this.cur = wholeCamera(view, this.box);
    this.resizePerspective(this.eyeCamera);
    placeCamera(this.mapCamera, view, this.cur, this.box);
    this.scene.background = new THREE.Color(scene3d.background);
    this.scene.add(this.floorRoutes);
    this.root = gltf.scene;
    this.scene.add(this.root);
    this.root.updateMatrixWorld(true);
    const aniso = Math.min(ANISO, renderer.capabilities.getMaxAnisotropy());
    const materials = bakeMaterials(this.root, manifest, maps, { aniso });
    const target = viewTarget(view);
    addLights(this.scene, { light, sun: manifest.light.sun, target });
    const cut = data.plan.wall_cut_height ?? manifest.light.occluders.cut ?? 1.05;
    const find = (id: string) => this.find(id);
    const shown = applyDefaultView({ root: this.root, scene: this.scene, data, view: manifest.view,
      dashboardFurniture: true, heading: viewHeading(view), cut, target, find, unused, solidWalls });
    this.cutaway = shown;
    if (ground && manifest.ground) this.scene.add(bakedGround(manifest.ground, ground));
    this.states = new TwinStates(this.scene, this.root);
    for (const e of data.objects) {
      const node = this.find(e.id);
      if (node) this.states.add(e.id, node, e);
    }
    this.root.updateMatrixWorld(true);
    this.merge = bakedMerge(this.scene, this.root, data.objects, { clip: manifest.view.clip,
      dynamic: Object.keys(manifest.dynamic ?? {}), keep: [...shown.uppers, ...shown.rails, ...shown.keep] }, find);
    const merged = this.merge.build();
    // 맞춘 눈: 합치기 뒤 따로 둔 층이라 합쳐지지 않는다. 벽에서는 여유 거리만큼 띄운다
    this.guide = liveWalkGuide(layout, FAN.wallClearance, () => json<{ scene: SceneData }>(SCENE_PATH).then((r) => r.scene));
    this.eye = createEyeFan({ guide: this.guide });
    this.eyeLayer.add(this.eye.group);
    this.info = { raised: shown.raised, actions: shown.actions, materials: { ...materials }, merged };
    const entries = new Map(data.objects.map((e) => [e.id, e]));
    this.layout = new LayoutOps(this, { entry: (id) => entries.get(id) });
    this.loop = new RenderLoop((now) => this.draw(this.archiveTime ?? now) && this.archiveTime === undefined);
    const sun = manifest.light.sun.direction;
    this.resident = new ResidentView({scene: this.scene, load: () => loadActor("resident"), requestRender: () => this.requestRender(), sun});
    this.cloid = new CloidView(this.scene, () => loadActor("cloid"), () => this.requestRender(), 1, sun);
  }

  setArchiveTime(now:number|undefined):void {
    if (this.disposed || now === this.archiveTime) return;
    if (this.archiveTime === undefined || now === undefined) this.last=0;
    this.archiveTime=now;
    this.loop.request();
  }

  /** 지도 카메라를 c로 ms 동안 옮긴다(0이면 바로). 움직이는 중에 다시 부르면 지금 자리에서 이어 간다. */
  setView(c: MapCamera, ms: number): void {
    if (this.disposed) return;
    const to = {...c};
    if (ms > 0) {
      const goal = this.anim?.to ?? this.cur;
      if (goal.cx === to.cx && goal.cy === to.cy && goal.scale === to.scale &&
        goal.azimuth === to.azimuth && goal.elevation === to.elevation) return;
      this.anim = { from: this.cur, to, t0: this.archiveTime ?? performance.now(), ms };
    } else { this.anim = null; this.cur = to; }
    this.loop.request();
  }

  /** 그릴 때마다 그 그림의 지도 카메라를 받는다. 돌려준 함수로 그만 받는다. */
  onView(cb: (c: MapCamera) => void): () => void {
    this.views.add(cb);
    return () => { this.views.delete(cb); };
  }

  onDraw(cb: () => void): () => void {
    this.draws.add(cb);
    return () => { this.draws.delete(cb); };
  }

  cloidAnchor(): Anchor | null {
    return this.cloid.anchor();
  }

  residentAnchor(): Anchor | null {
    return this.resident.anchor();
  }

  /** The middle of what CLOiD's view fan covers, on the floor plan: the work it is facing. Null when the fan is not drawn. */
  cloidView(): Plan2 | null {
    const at = this.eye.at();
    if (!at || this.interior || !this.eye.group.visible) return null;
    const rim = fanRim(at,this.cloidYaw,0);
    return [(at[0]+rim[0])/2,(at[1]+rim[1])/2];
  }

  /** 구운 메시의 화면 중앙·상단 또는 지지면 윗면. 소파 좌판은 쿠션 전체를 한 자리로 본다. */
  anchor(id: string, surface: Surface = "object"): Anchor | null {
    if (this.layout.isRemoved(id)) return null;
    let cached = this.anchors.get(id);
    if (!cached) {
      cached = new Map();
      this.anchors.set(id, cached);
    }
    if (cached.has(surface)) return cached.get(surface)!;
    const node = this.find(id);
    const bounds = new THREE.Box3();
    if (node) {
      node.updateWorldMatrix(true, true);
      if (surface === "object") bounds.setFromObject(node);
      else {
        const name = id + "_" + (surface === "screen-top" ? "panel" : surface);
        node.traverse(part => {
          if (part.name === name || (surface === "seat" && part.name.startsWith(name + "_"))) {
            bounds.expandByObject(part, true);
          }
        });
        if (surface === "screen-top" && bounds.isEmpty()) {
          const screen = node.getObjectByName(id + "_screen");
          if (screen) bounds.setFromObject(screen,true);
        }
      }
    }
    const center = bounds.getCenter(new THREE.Vector3());
    const at: Anchor | null = bounds.isEmpty() ? null : [center.x, surface === "screen" ? center.y : bounds.max.y, center.z];
    cached.set(surface, at);
    return at;
  }

  /** 배치가 바뀌면 그 물건(없으면 전부)의 자리를 다시 셈하게 한다. */
  forgetAnchor(id?: string): void {
    if (id === undefined) { this.anchors.clear(); this.contacts.clear(); this.blockerBoxes.clear(); }
    else { this.anchors.delete(id); this.contacts.delete(id); this.blockerBoxes.delete(id); }
  }

  /**
   * 지도 보기에서 사람 · CLOiD 앞을 가린 키 큰 물건(문 · 붙박이장 · 냉장고)을 비쳐 보이게 한다. 아직 흐려지는 중이면 true.
   * 합쳐 그리는 물건은 따로 흐리게 할 수 없어 뺀다: 키 큰 물건은 모두 따로 그린다(벽걸이 · 문 · 자르는 가구 · 가전).
   */
  private seeThrough(dt: number): boolean {
    const bodies = this.interior ? [] : [this.resident.body(),this.cloid.body()].flatMap(body => body ?? []);
    const blockers: Blocker[] = [];
    if (bodies.length) for (const id of this.cutaway.standing) {
      let box = this.blockerBoxes.get(id);
      if (!box) {
        const node = this.merge.mergedOf(id) ? null : this.find(id);
        box = node ? new THREE.Box3().setFromObject(node) : new THREE.Box3();
        this.blockerBoxes.set(id,box);
      }
      if (!box.isEmpty()) blockers.push({id,box});
    }
    this.mapCamera.updateMatrixWorld();
    this.towardCamera.setFromMatrixColumn(this.mapCamera.matrixWorld,2).normalize();
    const moving = fadeStep(this.faded,covering(this.towardCamera,bodies,blockers),dt);
    this.cutaway.setSeeThrough(this.faded);
    return moving;
  }

  contactPoints(id: string, surface: "top" | "basin", count: number, location?: SurfaceLocation): readonly Anchor[] {
    if (this.layout.isRemoved(id)) return [];
    let byId = this.contacts.get(id);
    if (!byId) {
      byId = new Map();
      this.contacts.set(id,byId);
    }
    const key = `${surface}/${count}/${location?.join(",") ?? ""}`;
    const cached = byId.get(key);
    if (cached) return cached;
    const part = this.find(id)?.getObjectByName(`${id}_${surface}`);
    const points = part ? surfaceContacts(part,count,{location,interior:surface === "basin"}) : [];
    byId.set(key,points);
    return points;
  }

  find(id: string): THREE.Object3D | null {
    return this.root.getObjectByName(id) ?? this.root.getObjectByName(`drawn_${id}`) ?? null;
  }

  /** 상자 크기가 실제로 바뀔 때만 그림 크기를 바꾼다. */
  resize(box: Box): void {
    if (this.disposed || (box.width === this.box.width && box.height === this.box.height) || !box.width || !box.height) return;
    this.box = { width: box.width, height: box.height };
    this.resizePerspective(this.eyeCamera);
    this.renderer.setDrawingBufferSize(box.width, box.height, renderScale(box, this.dpr));
    this.sent = null;
    this.loop.request();
  }

  private resizePerspective(camera: THREE.PerspectiveCamera): void {
    camera.aspect = this.box.width / this.box.height;
    // 좁은 패널에서도 16:9 등록 카메라의 가로 시야를 담는다.
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(FAN.spreadDeg / 2)) / Math.min(16 / 9, camera.aspect)));
    camera.updateProjectionMatrix();
  }

  setFirstPersonPose(eye: TwinEye | null): void {
    if (this.disposed) return;
    if (eye) placeEyeCamera(this.eyeCamera, eye);
    const interior = eye !== null;
    if (this.interior !== interior) {
      this.interior = interior;
      this.cutaway.setInterior(interior, id => this.layout.isRemoved(id), this.activitySeat);
      if (!interior) this.cutaway.setHeading(viewHeading(mapProjection(this.view,this.cur)),id => this.layout.isRemoved(id),this.activitySeat);
      this.renderer.localClippingEnabled = !interior;
    }
    this.requestRender();
  }

  setActivitySeat(seat: string | null, pull = 0): void {
    const previous = this.pulledSeat;
    if (this.activitySeat === seat && (previous?.pull ?? 0) === pull) return;
    const changed = this.activitySeat !== seat;
    if (previous && (changed || !pull)) {
      previous.node.position.x = previous.x;
      this.pulledSeat = null;
    }
    if (seat && pull) {
      const pulled = this.pulledSeat;
      const node = pulled?.node ?? this.find(seat);
      if (node) {
        const x = pulled?.x ?? node.position.x;
        node.position.x = x - pull;
        this.pulledSeat = {node,x,pull};
      }
    }
    this.activitySeat = seat;
    if (this.disposed) return;
    if (changed && !this.interior) this.cutaway.setInterior(false, id => this.layout.isRemoved(id), seat);
    this.requestRender();
  }

  requestRender(): void {
    if (!this.disposed) this.loop.request();
  }

  /** 배치가 바뀌었다: 부채꼴 걷기 격자를 서버 장면(고친 배치)으로 다시 만든다(서버 계획 선과 같은 격자). */
  layoutChanged(): void {
    if (!this.disposed) void this.guide.reload();
  }

  /** 맞춘 눈을 부채꼴로 보인다(null·추정 눈이면 숨김). 보이는 모양이 바뀔 때만 다시 그린다. */
  setEye(eye: EyeEvent | null, motion: CloidMotion | null = null, registered = false, bodyYaw: number | null = null): void {
    if (this.disposed) return;
    const changed = this.eye.setEye(eye, registered ? "registered" : motion !== null);
    const motionChanged = motion?.clip !== this.cloidMotion?.clip || motion?.seconds !== this.cloidMotion?.seconds;
    const bodyChanged = bodyYaw !== this.cloidBodyYaw;
    this.cloidBodyYaw = bodyYaw;
    this.cloidMotion = motion;
    if (changed && eye) this.cloidYaw = eye.yaw_deg;
    if (changed || bodyChanged || motionChanged) this.requestRender();
  }

  setCloidRoute(points: readonly Plan2[]): void {
    if (!this.disposed && this.cloidRoute.set([{id:"cloid-route",tone:"route",points,arrow:true}])) this.requestRender();
  }

  setRouteGuides(guides: readonly GroundGuide[]): void {
    if (!this.disposed && this.routeGuides.set(guides)) this.requestRender();
  }

  setCupReplayTime(ms: number | undefined): void {
    if (ms === this.reviewedCupMs) return;
    this.reviewedCupMs = ms;
    this.requestRender();
  }

  setCupGrip(mug: THREE.Object3D, grip: CupGrip | null): void {
    if (!grip && this.grippedCup?.mug !== mug) return;
    this.grippedCup = grip ? {mug,grip} : null;
    this.requestRender();
  }

  cupGrip(holder: CupGrip["holder"]): Anchor | null {
    return holder === "resident" ? this.resident.cupGrip() : this.cloid.cupGrip();
  }

  cupRimAnchor(id: string): Anchor | null {
    const mug = this.scene.getObjectByName(id);
    if (!mug?.visible) return null;
    mug.updateWorldMatrix(true,false);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld,1);
    const axis = new THREE.Vector3();
    const x = axis.setFromMatrixColumn(mug.matrixWorld,0).dot(up);
    const z = axis.setFromMatrixColumn(mug.matrixWorld,2).dot(up);
    const angle = Math.atan2(z,x);
    return axis.set(MUG_RIM_RADIUS*Math.cos(angle),MUG_RIM_HEIGHT,MUG_RIM_RADIUS*Math.sin(angle))
      .applyMatrix4(mug.matrixWorld).toArray();
  }

  prepareResident(): void {
    this.resident.prepare();
  }

  setResident(placement: ResidentPlacement | null, animate: boolean): void {
    this.resident.set(placement, animate && this.archiveTime === undefined);
  }

  /** 부채꼴을 그리는 자리: 눈 자리를 방 안·벽에서 떨어진 자리로 옮긴 것. 화면 표시(말풍선·이름표가 비킬 자리)에만 쓴다. */
  stand(p: Plan2): Plan2 {
    return this.guide.stand(p);
  }

  /** 지금 지도 카메라. */
  current(): MapCamera {
    return { ...this.cur };
  }

  stats(): { calls: number; triangles: number; renders: number; merged: { before: number; after: number } } {
    const r = this.renderer.info.render;
    return { calls: r.calls, triangles: r.triangles, renders: this.renders, merged: { ...this.info.merged } };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loop.stop();
    this.views.clear();
    this.draws.clear();
    this.resident.dispose();
    this.cloid.dispose();
    this.cloidRoute.dispose();
    this.routeGuides.dispose();
    this.layout.dispose();
    this.states.dispose();
    const textures = new Set<THREE.Texture>();
    for (const s of [this.scene, this.eyeLayer]) s.traverse((n) => {
      if (!(n instanceof THREE.Mesh)) return;
      n.geometry?.dispose();
      for (const m of [n.material].flat() as (THREE.Material & Record<string, unknown>)[]) {
        for (const v of Object.values(m)) if (v instanceof THREE.Texture) textures.add(v);
        m.dispose();
      }
    });
    for (const t of textures) t.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }

  private draw(now: number): boolean {
    if (this.disposed) return false;
    const dt = this.last ? (now - this.last) / 1000 : 0;
    this.last = now;
    let moving = false;
    if (this.anim) {
      const t = (now - this.anim.t0) / this.anim.ms;
      if (t >= 1) { this.cur = this.anim.to; this.anim = null; }
      else { this.cur = between(this.anim.from, this.anim.to, this.box, ease(t), this.view); moving = true; }
    }
    if (!this.interior) {
      placeCamera(this.mapCamera, this.view, this.cur, this.box);
      if (this.cur.azimuth !== this.sent?.azimuth || this.cur.elevation !== this.sent?.elevation) {
        this.cutaway.setHeading(viewHeading(mapProjection(this.view,this.cur)),id => this.layout.isRemoved(id),this.activitySeat);
      }
    }
    this.states.beforeDraw(Math.min(dt, 0.1));
    const walking = this.eye.tick(now);
    const cloidAt = this.eye.at();
    const bodyYaw = this.cloidBodyYaw;
    // A reviewed film times its own reach. Otherwise the robot carries the cup it was seen to grip.
    const reach = reviewedCloidReach(this,this.reviewedCupMs) ??
      (this.reviewedCupMs === undefined && this.grippedCup?.grip.holder === "cloid" ? {kind:"carry" as const} : undefined);
    this.cloid.draw(cloidAt && !this.interior ? {
      at:cloidAt, yaw:bodyYaw ?? this.cloidYaw, gazeYaw:bodyYaw === null ? undefined : this.cloidYaw,
    } : null, walking, this.cloidMotion, now, reach);
    const lens = this.cloid.cameraOrigin();
    if (lens) this.eye.setLensOrigin(lens);
    const residentMoving = this.resident.tick(now);
    const held = this.grippedCup;
    this.resident.poseCup(reviewedResidentCup(this,this.reviewedCupMs));
    if (held) {
      const at = this.cupGrip(held.grip.holder);
      held.mug.visible = !!at;
      if (at) {
        held.mug.position.set(...at);
        if (held.grip.holder === "resident") {
          const rotation = this.resident.cupRotation();
          if (rotation) held.mug.quaternion.copy(rotation);
          else held.mug.quaternion.identity();
        } else {
          held.mug.rotation.set(0,reviewedCloidCupYaw(this.reviewedCupMs,bodyYaw ?? this.cloidYaw),0);
        }
      }
    }
    this.floorRoutes.visible = !this.interior;
    const fading = this.seeThrough(dt);
    this.renderer.info.reset();
    if (this.captureSurface && this.interior) this.captureSurface.draw(this.renderer,this.box.width,this.box.height);
    else this.renderer.render(this.scene, this.camera);
    if (!this.interior && this.eye.group.visible) {
      // 맞춘 눈은 집 위에: 그림을 지우지 않고 같은 카메라로 그린다
      this.renderer.autoClear = false;
      this.renderer.render(this.eyeLayer, this.camera);
      this.renderer.autoClear = true;
    }
    this.renders++;
    if (this.sent !== this.cur) {
      this.sent = this.cur;
      for (const cb of this.views) cb({ ...this.cur });
    }
    for (const cb of this.draws) cb();
    const more = moving || walking || residentMoving || fading || this.states.spinning();
    this.archiveMoving=more || this.resident.recordedMoving() || !!reach;
    if (!more) this.last = 0;
    return more;
  }
}

/** 노드와 그 위 부모가 모두 보이는가. */
function shownInTree(n: THREE.Object3D): boolean {
  for (let x: THREE.Object3D | null = n; x; x = x.parent) if (!x.visible) return false;
  return true;
}
