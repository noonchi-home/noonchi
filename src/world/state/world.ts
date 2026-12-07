// World State: 엔진 프레임마다 YOLO 감지(사람·가전 설비·관절)와 장면 VLM 답(물건·사실)을 합치고, 시간에 따른 변화(등장·사라짐·시야 밖·상태·가전)를 낸다.
// 종류·사실 값·면·신뢰도는 낱말 표(src/world/vocab.ts)를 따른다.
// - 물건: 장면 VLM 답(objects)으로만 생기고·확정되고·사라진다. YOLO 물건 감지는 World State에 들어가지 않는다
//   (미니맵 표시·폰 위치 맞추기만 쓴다). 같은 물건은 트윈 자리 + 종류(마시는 그릇 무리), 확정은 VLM 사진 2장, 사라짐은 시야 안 VLM 사진 3장.
// - 사람: YOLO 사람 감지로 등장·사라짐(Confirmer, 등장 2초·사라짐 4초)·자리·방, 관절로 자세. 관절은 물건을 보지 않는다.
// - 가전 설비(TV·냉장고·전자레인지·오븐·토스터·싱크대): 보임·사라짐 없이 방(클로이드 눈의 방)마다 종류 하나. VLM 사실만 쌓고 같은 방 트윈 가전 id를 붙인다.
// - VLM 사실: 면(facet)마다 하나. 그 종류에 없는 면·그 대상에 붙지 않는 값은 버린다. 촬영 시각이 더 오래된 답은 버리고, 같은 값이 연속 두 번이면 confirmed.
//   지금만 맞는 면(vocab NOW_FACETS: 쓰는 중, 사람 들고 있음·하는 일·자리)은 그 대상을 본 프레임의 VLM 답에 없으면 지운다. 사람이 안 보이면 사람 사실을 지운다.
// - 사람 자리·방: 맞춘 뒤 가장 큰 사람 상자의 발(상자 아래가 프레임 끝에 닿지 않음)이 보이면 그 바닥 자리와 방. 눈의 방으로 대신하지 않는다. 바뀌면 변화 하나.
// - 분석 없음(applyMissing): 셈과 변화 하나만 남기고 등장·사라짐 셈에는 넣지 않는다.
// - 늦게 온 전체 사진: 이미 넣은 가장 새 전체 사진보다 옛 촬영(감지 대기열에서 늦게 나온 프레임)은 통째로 넣지 않는다. 등장·사라짐 셈·자리·보임·사람·가전 설비·관절이
//   그대로이고 감지 번호도 잇지 않는다(그 프레임 VLM 답은 대상 사실을 넣지 않는다). 전체 사진끼리는 촬영 순서로만 들어간다.
// - 가까이 보기(applyCloser, src/observe/pipeline.ts closer): 잘라 본 몇 장의 물건 감지를 묶어 그 장의 VLM 답(applyCloserScene)까지 들고 있는다. VLM 물건과 이어진
//   묶음만 그 물건 자리로 넣고, VLM 물건은 YOLO가 못 봤어도 넣는다(가까이 본 VLM 1장은 바로 확정). VLM 답이 없거나 끊기면(endCloser) 넣지 않는다.
//   안 보인 물건은 그대로 둔다. 이미 있는 물건도 가림을 답한 상자의 사실은 넣지 않는다.
//   가까이 보기와 전체 사진은 서로 촬영 순서가 섞여 들어오므로 물건마다 자리를 마지막으로 고친 촬영 시각과 보임(있음·시야 밖·사라짐)을 마지막으로 판단한
//   촬영 시각·원본 프레임·출처를 둔다. 그보다 옛 촬영은 자리·보임을 되돌리지 않고, 가까이 보기가 더 새 촬영으로 본 물건은 옛 전체 사진의 등장·사라짐 셈에도
//   넣지 않는다. 같은 원본 프레임이면 잘라 본 자리·양성이 앞선다.
//   가까이 보기로 찾거나 고친 물건은 30초(CLOSER_HOLD_MS) 동안 전체 사진에서 못 봐도 사라짐으로 세지 않는다(지킴). 같은 종류 새 물건이 다른 자리에 생기면
//   지킴을 풀고, 한 촬영(전체 사진 한 장·가까이 보기 한 번)에 그런 새 물건이 하나면 옛 물건에 그 id(followed_by)를 남긴다(실행 추적이 새 물건으로 바로 이어 간다.
//   여럿이면 어느 것인지 몰라 남기지 않는다). 옛 물건을 마지막으로 본 촬영·보임 판단보다 옛(같은 촬영 포함)
//   등장은 지킴·옮김 표시를 바꾸지 않는다. 표시를 붙인 촬영보다 새 촬영이나 같은 원본 프레임에서 옛 물건을 다시 보면 표시를 지운다
//   (보임 판단보다 옛 가까이 보기여도: 보임은 되돌리지 않고 표시만 지운다).
//   VLM 답은 원본 프레임·대상·면마다 한 번만 센다(같은 사진을 두 번 판정해 확신으로 오르지 않게). 같은 원본 프레임·대상·면이면 오는 순서와 상관없이
//   잘라 본 사진의 답(applyCloserScene)이 전체 사진 답보다 앞선다. 잘라 본 답은 그 사진에서 잡은 물건 사실만 넣고 요약·다른 사실을 지우지 않는다.
//   잘라 본 답이 면 값을 새로 넣거나 바꾸면 그 면의 가까이 보기 횟수(closer_rev)를 올린다. 지금 값의 출처와 따로 남아 전체 사진이 값을 바꿔도 줄지 않는다.
// - 가전: 모든 가전의 상태 키(vocab DEVICE_STATES), 바뀐 속성의 이력, 사건 줄(세탁 끝남), 남은 시간, 오래 이어진 상태(tick: 냉장고 문 1분).
// - 카메라로 가전 상태 맞추기(src/world/sight.ts): 가전 설비 상자마다 그 사진의 방·시야·상자 방향으로 트윈 가전 하나를 고르고(못 고르면 설비 link에 까닭),
//   그 프레임 VLM 답의 값이 연속으로 이어지면 see(허브 observe)로 넘긴다. 카메라로 본 값이 상태가 된 가전 줄은 「카메라로 봄」을 붙이고, 실제 상태와 다르면 다름 줄 하나.
// 파일 나눔(src/world/state/): world.ts 겉 클래스 WorldState·공개 메서드·view, core.ts 안쪽 공유 객체 WorldCore(물건·가전 설비·사람·등장 셈·관절 사실)와 작은 도우미,
// objects.ts 감지 합치기·물건 움직임·들고 감 보호, people.ts 사람 자리·방·관절, facts.ts VLM 사실, closer.ts 가까이 보기·지킴·옮김 표시,
// devices.ts 가전 설비·카메라로 본 가전·가전 상태. 다른 도메인은 src/world/index.ts로 가져온다.
import type { EyePose } from "../../contract/events.js";
import type { VlmMissing, WorldChange, WorldEye, WorldFixture, WorldObject, WorldPerson, WorldSurfaceSeen, WorldView, YoloMissing } from "../../contract/world.js";
import type { Detection, FrameMeta, Pose, SceneObservation } from "../../contract/observe.js";
import { PicturedCupMotion } from "./pictured-cup-motion.js";
import { activeClearedCup, nextClearedCup, type ClearedCupState } from "./cleared-cup.js";
import { headWithin } from "../../shared/cut.js";
import type { DeviceState, SightEvidence, VisionResult } from "../../contract/devices.js";
import { CHANGE_TEXT, HEARD_MAX } from "../labels.js";
import { inView, type PlaneSurface } from "../place.js";
import { relatedDeviceIds } from "../relations.js";
import { cameraKindOf } from "../../devices/kinds.js";
import { FRESH_MS, FURNITURE, INSIDE_VISIBLE, NEAR_M, POSE_HOLD, ROOMS, STATES, sameDrinkware, type RoomKey } from "../vocab.js";
/** 시청 자리(소파 등 앉는 자리)에 있는 사람의 자리 사실. */
const SEAT_PLACES = Object.values(FURNITURE).flatMap(f => "seat" in f && "person" in f ? [f.person] : []);
/** 사람이 놓이는 가구 낱말 → 자세 관계 대상 낱말(couch → sofa, chair → chair). */
const SEAT_WORDS = new Map<string, string>(Object.entries(FURNITURE).flatMap(([k, f]) => "person" in f ? [[k, f.person.replace(/^on_/, "")] as const] : []));
import { canRelink } from "../accept.js";
import { PERSON, WorldCore, type Plan2, type V3 } from "./core.js";
import { Detections } from "./objects.js";
import { People, spotInCameraView } from "./people.js";
import { SceneFacts } from "./facts.js";
import { CloserLook, type CloserDetection, type CloserLookAt, type CloserPass, type CloserPending } from "./closer.js";
import { SceneObjects, type SceneLook } from "./sceneobjects.js";
import { DeviceSight } from "./devices.js";
import { ContentsBook } from "./contents.js";

export { CLOSER_HOLD_MS } from "./core.js";
export { CLOSER_NEW_FRAMES, type CloserDetection, type CloserLookAt, type CloserPass, type CloserPending } from "./closer.js";

export interface WorldStateOptions {
  surfaces: () => PlaneSurface[];
  floorAt: (p: Plan2) => number;
  /** 평면 위 점이 있는 방(id와 이름). 집 밖이면 null. */
  roomAt: (p: Plan2) => { id: string; label: string } | null;
  /** 방 이름(장면 그래프 답의 「거실」 등)의 방(id와 이름). 없거나 모르면 null. 없으면 답이 말한 사람 장소를 사용자 방으로 남기지 않는다. */
  roomNamed?: (name: string) => { id: string; label: string } | null;
  /** 가전 목록. room은 방 id(가전 설비를 같은 방 가전에 붙인다), twinAttrs는 트윈 속성(카메라로 넘길 속성이 있는지). */
  devices: () => readonly { id: string; kind: string; label: string; room?: string; twinAttrs?: Readonly<Record<string, readonly unknown[]>> }[];
  /** 가전 평면 자리 [x, y](사람 가까이). 모르면 null. */
  locate?: (id: string) => Plan2 | null;
  /** 가전 가운데 트윈 자리 [x, 높이, y](카메라로 가전을 고를 때 시야·방향). 없거나 모르면 그 가전을 고르지 않는다. */
  place?: (id: string) => V3 | null;
  /** 카메라로 이어 본 가전 상태를 허브에 넘긴다(src/devices/hub/signals.ts observe). 없으면 넘기지 않는다. */
  see?: (id: string, twin: Record<string, unknown>, atMs: number, evidence?: Record<string, SightEvidence>) => VisionResult;
  /** 같은 물체로 볼 기본 거리(m, 기본 0.25). 종류에 identityM이 있으면 그 값. */
  identityM?: number;
  /** 등장·사라짐·관절 사실 확인에서 한 장으로 치는 시간(ms, 기본 EVIDENCE_STEP_MS 2000). 장면을 다른 간격(1초)으로 적은 시험이 그 간격을 준다. */
  evidenceStepMs?: number;
  /** 방·평면 점이 든 사람 구역(자리·구역 지도). 있으면 보기의 사람에 zone 칸을 싣는다(Vision 「장소」 칩). */
  zoneAt?: (room: string | null, p: Plan2) => { id: string; name: string } | null;
}

/** 잰 크기들의 가운데값(높이·폭 따로, mm까지)과 바닥 가운데: 지금 자리(가까운 바닥 가장자리)에서 그 자리를 잰 카메라 반대쪽(from)으로 반 폭 옮긴 점.
 *  from을 모르면 가운데를 내지 않는다. */
function sizeView(xs: readonly { height: number; width: number }[], at: [number, number, number], from: [number, number] | null): { height: number; width: number; center?: [number, number, number] } {
  const mid = (v: number[]) => { const a = [...v].sort((x, y) => x - y); const n = a.length; return n % 2 ? a[(n - 1) / 2]! : (a[n / 2 - 1]! + a[n / 2]!) / 2; };
  const r = (v: number) => Math.round(v * 1000) / 1000;
  const width = r(mid(xs.map((x) => x.width)));
  return { height: r(mid(xs.map((x) => x.height))), width, ...(from ? { center: [r(at[0] + from[0] * width / 2), at[1], r(at[2] + from[1] * width / 2)] as [number, number, number] } : {}) };
}

export class WorldState {
  private readonly core: WorldCore;
  private householdPhoto: WorldView["household_photo"];
  private cleared: ClearedCupState = { tableAt: null, cleared: null };
  /** The latest pictured grip over the basin and the household photo before the current one. */
  private basinReach: { cup: string; surface: string; label: string; at: number; stream: string } | null = null;
  private priorPhotoAt: number | null = null;
  private sceneAt = -Infinity;
  private tableContinuityBreakAt = -Infinity;
  private picturedTable: {cup:string; surface:string; stream:string; at:number; since:number} | null = null;
  private readonly picturedCups = new PicturedCupMotion();
  private carrierStream: string | undefined;
  private readonly picturedCarries = new Map<number,string>();
  /** 본 트윈 면(면 id → 가장 새로 본 사진). */
  private readonly seenSurfaces = new Map<string, WorldSurfaceSeen>();
  private eye: WorldEye | null = null;
  private vlmMissing = 0;
  private yoloMissing = 0;

  constructor(o: WorldStateOptions) {
    const core = new WorldCore(o);
    core.merge = new Detections(core);
    core.scene = new SceneObjects(core);
    core.people = new People(core);
    core.vlm = new SceneFacts(core);
    core.closer = new CloserLook(core);
    core.contents = new ContentsBook(core);
    core.sight = new DeviceSight(core);
    this.core = core;
  }

  /** 이 감지를 받는가: 낱말 표의 사람·물건·가전 설비 종류이고 그 종류의 최소 신뢰도 이상. 관찰 흐름은 받는 감지만 상자·YOLO 글·VLM 감지 목록에 싣는다. */
  accepts(d: Pick<Detection, "label" | "score">): boolean {
    return this.core.accepts(d);
  }

  /** poses: 이 프레임의 관절(YOLO26-pose). 없으면(관절 모델이 없거나 사람이 없어 돌리지 않음) 자세·손에 듦을 보지 않는다.
   *  이미 넣은 가장 새 전체 사진보다 옛 촬영(감지 대기열에서 늦게 나온 프레임)은 넣지 않고 변화·감지 번호 없이 돌려준다(objects.ts). */
  /** 로봇 실행 단계 중인가(폰에 명령이 떠 있다, 집 상태 노드가 /act/phone_changes로 정한다): 그동안 아래 가장자리에 닿고 얼굴 관절이 없는 사람 상자를 사용자로 세지 않는다. */
  robotActing(on: boolean): void {
    this.core.acting = on;
  }

  applyDetections(frame: FrameMeta, dets: Detection[], poses?: Pose[]): { changes: WorldChange[]; ids: Map<string, string> } {
    return this.core.merge.applyDetections(frame, dets, poses);
  }

  /** 전체 사진의 VLM 답(facts.ts). */
  /** 장면 VLM 답: 물건 목록(sceneobjects.ts, VLM 무조건 우선)을 먼저 넣어 답 번호를 물건 id에 잇고, 사실을 넣는다(facts.ts). look: 그 사진의 카메라·크기. */
  /** answeredMs: 이 답을 넣는 때(집 상태 노드 시계). 집 사진에 answered_ms로 싣는다. */
  applyScene(frameId: string, capturedAtMs: number, scene: SceneObservation, ids: Map<string, string>, look?: SceneLook, fromMs = capturedAtMs, answeredMs?: number, onWatching?: (device: string) => void, sourceStream?: string): WorldChange[] {
    if(capturedAtMs<this.sceneAt) this.tableContinuityBreakAt=Math.max(this.tableContinuityBreakAt,capturedAtMs);
    const watching = this.noteHousehold(frameId, capturedAtMs, scene, look, false, answeredMs, ids, !!sourceStream);
    if (watching) onWatching?.(watching);
    this.noteSurfaces(capturedAtMs, look);
    const back = this.revertGone(capturedAtMs, scene, look);
    const linked = this.core.scene.link(frameId, capturedAtMs, scene, ids, look);
    this.core.placeDups();
    for (const [k, v] of ids) { const o = this.core.objects.get(v); if (o?.status === "gone" && o.followed) ids.set(k, o.followed.id); }
    const facts = this.core.vlm.applyScene(frameId, capturedAtMs, scene, ids, fromMs);
    if (capturedAtMs === this.sceneAt) this.notePicturedTable(capturedAtMs, scene, ids, sourceStream);
    this.noteDrinkingCup(frameId, capturedAtMs, scene, ids, look, !!sourceStream);
    if (sourceStream) this.noteCupMotion(frameId, capturedAtMs, sourceStream, scene, ids);
    if (capturedAtMs===this.sceneAt) this.noteBasinReach(frameId,capturedAtMs,sourceStream,scene,ids);
    if (capturedAtMs===this.sceneAt) this.noteBasinRelease(frameId,capturedAtMs,sourceStream,scene);
    if (capturedAtMs===this.sceneAt) this.noteClearedCup(frameId,capturedAtMs,scene,ids);
    return [...back, ...linked, ...facts];
  }

  /** The next scene question carries the cleared-cup memory. A return answer counts only for the one person in this photo. */
  private noteClearedCup(frame:string, at:number, scene:SceneObservation, ids:ReadonlyMap<string,string>) {
    const photo=this.householdPhoto, h=scene.household;
    const own=photo?.id===frame && photo.at_ms===at ? photo : undefined;
    if (own && h?.cup_missing_on_return && h.people.length===1 && ids.get(h.cup_missing_on_return)===PERSON) own.cup_missing_on_return=true;
    this.cleared=nextClearedCup(this.cleared,scene,at);
    const active=activeClearedCup(this.cleared,at);
    if (own && active) own.cleared_cup={...active};
  }

  private noteBasinReach(frame:string, at:number, stream:string | undefined, scene:SceneObservation, ids:ReadonlyMap<string,string>) {
    const h=scene.household, photo=this.householdPhoto;
    if (stream!==this.carrierStream) { this.carrierStream=stream; this.picturedCarries.clear(); }
    if (!stream || photo?.id!==frame || photo.at_ms!==at || h?.held_cup_over_basin===undefined) return;
    for (const time of this.picturedCarries.keys()) {
      if (at-time<=300_000) break;
      this.picturedCarries.delete(time);
    }
    const boxes=(scene.objects ?? []).filter(o=>o.cls==="cup");
    const holding=h.cup_handling;
    if (boxes.length>1 || h.people.length>1 || this.core.crowdAt===at || (holding && (holding.action!=="carry" || holding.by!=="camera_holder"))) {
      this.picturedCarries.clear(); return;
    }
    const box=boxes[0], target=box && this.core.objects.get(ids.get(box.id) ?? "");
    if (!box || !target || !target.confirmed || target.status!=="present" || target.lastSeen!==at) return;
    for (const [time,cup] of this.picturedCarries) if (target.id!==cup) this.picturedCarries.delete(time);
    const states=scene.observations.filter(o=>ids.get(o.object_id)===target.id).map(o=>o.state);
    if (states.some(s=>s!=="not_visible" && s!==INSIDE_VISIBLE && STATES[s].facet==="place" && s!=="in_hand")) {
      this.picturedCarries.clear(); return;
    }
    if (!states.includes("in_hand") || states.includes("not_visible")) return;
    if (target.handling?.at_ms===at && target.handling.action==="carry" && target.handling.actor==="performer")
      this.picturedCarries.set(at,target.id);
    const reach=h.held_cup_over_basin;
    if (reach?.identity!=="same_camera_holder_and_cup" || reach.contact!=="gripped_at_open_kitchen_basin_rim" || ids.get(reach.cup)!==target.id) return;
    const sinks=[...ids.entries()].filter(([,id])=>this.core.fixtures.get(id)?.cls==="sink");
    const surfaces=this.core.o.surfaces().filter(s=>s.kind==="sink");
    const sink=surfaces.length===1 ? surfaces[0] : null;
    if (sinks.length!==1 || sinks[0]![0]!==reach.sink || !sink?.basin) return;
    // The grip itself is enough for the release in the next photo; exposing the reach also needs the cited earlier carry.
    this.basinReach={cup:target.id,surface:sink.id,label:sink.label,at,stream};
    photo.basin_grip={cup:target.id,surface:sink.id};
    // The cited carry photo lies in this performer's uninterrupted carry of the same cup (the map is cleared on any break).
    const carried=[...this.picturedCarries].filter(([,cup])=>cup===target.id).map(([time])=>time);
    if (reach.carry_ms<at && carried.some(time=>time<=reach.carry_ms))
      photo.held_cup_over_basin={cup:target.id,surface:sink.id,carry_ms:reach.carry_ms};
  }

  /** The photo right after a pictured grip over the basin: the scene model says the camera holder released a cup into the sink.
   *  The cup itself may be out of the shot, so the gripped cup is in the sink (pure VLM reading). */
  private noteBasinRelease(frame:string, at:number, stream:string | undefined, scene:SceneObservation) {
    const reach=this.basinReach, photo=this.householdPhoto, release=scene.household?.cup_handling;
    if (!reach || at<=reach.at || photo?.id!==frame || photo.at_ms!==at) return;
    this.basinReach=null;
    if (stream!==reach.stream || this.priorPhotoAt!==reach.at || release?.action!=="place_in_sink" ||
        (release.by!=="camera_holder" && release.by!=="previous_carrier")) return;
    const target=this.core.objects.get(reach.cup);
    if (!target || target.cls!=="cup" || target.status==="gone" || (target.facts.place?.at_ms ?? -Infinity) > at) return;
    // A boxed cup in this photo goes through the normal handling facts instead.
    if ((scene.objects ?? []).some(o=>o.cls==="cup")) return;
    target.facts.place={value:"in_sink",certainty:"confirmed",at_ms:at,since_ms:at};
    target.surface=reach.surface;
    target.surfaceLabel=reach.label;
    target.handling={actor:"performer",action:"place_in_sink",at_ms:at};
  }

  private noteCupMotion(frame:string, at:number, stream:string, scene:SceneObservation, ids:ReadonlyMap<string,string>) {
    const photo=this.householdPhoto, h=scene.household;
    if (!photo || photo.id!==frame || photo.at_ms!==at || h?.cup_motion===undefined) return;
    const cups=(scene.objects ?? []).filter(o=>o.cls==="cup");
    const picturedCup=(id:string | null | undefined)=>{
      const boxed=id && cups.find(o=>o.id===id || o.det===id);
      const cup=boxed && this.core.objects.get(ids.get(boxed.id) ?? "");
      return cup && cup.confirmed && cup.status==="present" && cup.lastSeen===at ? cup : null;
    };
    const tracked=picturedCup(h.cup_motion?.cup), supported=picturedCup(h.cup_on_dining_table);
    const pictured=this.picturedTable;
    const p=h.cup_pouring;
    const receiver=p && p.by===h.people[0]?.id && ids.get(p.by)===PERSON ? picturedCup(p.cup) : null;
    // The cup the one visible person holds (in hand) in this photo: a return may pick up the cup left on the table.
    const inHand=cups.filter(o=>scene.observations.some(ob=>(ob.object_id===o.id || ob.object_id===o.det) && ob.state==="in_hand"));
    const held=h.people.length===1 && inHand.length===1 ? picturedCup(inHand[0]!.id) : null;
    const detections=[...ids.values()].filter(id=>id===PERSON).length;
    const people=Math.max(h.people.length,detections,this.core.crowdAt===at ? 2 : 0);
    // Cups as World State tracks them: two boxes the scene model gave for one tracked cup are one cup; an unlinked box stays its own.
    const tracked_cups=new Set(cups.map(o=>ids.get(o.id) ?? "box:"+o.id));
    // The one tracked cup outside a hand, when every other cup in this photo is in a hand.
    const loose=cups.filter(o=>!inHand.includes(o)), looseIds=new Set(loose.map(o=>ids.get(o.id) ?? "box:"+o.id));
    const unheld=looseIds.size===1 ? picturedCup(loose[0]!.id)?.id ?? null : null;
    photo.image_cup_motion=this.picturedCups.observe({
      at,stream,people,cups:tracked_cups.size,singleCup:tracked_cups.size===1 ? picturedCup(cups[0]!.id)?.id ?? null : null,
      drinking:photo.image_drinking_cup ?? null,pourInto:receiver?.id ?? null,held:held?.id ?? null,unheld,
      supported:supported?.surface && supported.facts.place?.value==="on_table" && supported.facts.place.certainty==="confirmed"
        ? {cup:supported.id,table:supported.surface,
          ...(pictured?.at===at && pictured.cup===supported.id && pictured.surface===supported.surface && pictured.stream===stream
            ? {picturedSince:pictured.since} : {}),
          // A measured cup: its confirmed table place began at the first answer that saw it there.
          ...(supported.position ? {placedSince:supported.facts.place.since_ms} : {})} : null,
    },tracked && h.cup_motion ? {...h.cup_motion,cup:tracked.id} : null);
  }

  /** Two original photos can identify a uniquely registered furnishing without measuring a point on it. */
  private notePicturedTable(at:number, scene:SceneObservation, ids:ReadonlyMap<string,string>, stream?:string) {
    const old=this.picturedTable;
    if(old && at <= old.at)return;
    // The camera holder looked elsewhere: a photo of the same stream whose answer does not show that cup keeps its table (control rule, 05 kitchen photos).
    // A bound cup that is gone or no longer kept has left the table: its binding no longer holds (07: the mug came back on the table as another cup id).
    const bound=old ? this.core.objects.get(old.cup) : undefined;
    if(old && old.stream===stream && bound && bound.status!=="gone" && !(scene.objects ?? []).some(o=>ids.get(o.id)===old.cup))return;
    this.picturedTable=null;
    const oldCup=old && this.core.objects.get(old.cup);
    if(old && oldCup && oldCup.position === null && oldCup.surface === old.surface) {
      oldCup.surface=null;
      oldCup.surfaceLabel=null;
    }
    const cited=stream && scene.household?.cup_on_dining_table;
    if(!cited || !scene.objects?.some(o=>(o.id===cited || o.det===cited) && o.cls==="cup"))return;
    const cup=this.core.objects.get(ids.get(cited) ?? "");
    const tables=this.core.o.surfaces().filter(s=>s.dining);
    const table=tables[0];
    if(!cup || cup.cls!=="cup" || cup.position || cup.lastSeen!==at || !table || tables.length!==1)return;
    const current=scene.observations.filter(o=>ids.get(o.object_id)===cup.id);
    if(!current.some(o=>o.state==="on_table") || current.some(o=>o.state==="in_hand" || o.state==="not_visible"))return;
    const sameTable=old?.cup===cup.id && old.surface===table.id && old.stream===stream;
    this.picturedTable={cup:cup.id,surface:table.id,stream:stream!,at,since:sameTable && old.since > this.tableContinuityBreakAt ? old.since : at};
    if(sameTable && cup.confirmed && cup.facts.place?.certainty==="confirmed" && cup.facts.place.value==="on_table") {
      cup.surface=table.id;
      cup.surfaceLabel=table.label;
    }
  }

  private noteDrinkingCup(frameId: string, at: number, scene: SceneObservation, ids: ReadonlyMap<string,string>, look?: SceneLook, verifiedImage = false) {
    const photo = this.householdPhoto;
    if (photo?.id !== frameId || photo.at_ms !== at || (!verifiedImage && !photo.proof)) return;
    const relation = scene.household?.cup_drinking;
    const geometric = photo.proof;
    if (relation !== undefined && geometric) geometric.drinking_cup = null;
    if (verifiedImage) photo.image_drinking_cup = null;
    const person = scene.household?.people[0]?.id;
    if (!person || this.core.crowdAt === at || ids.get(person) !== PERSON) return;
    const measured = geometric?.person_count === 1 && look?.person_ids?.[0] === person;
    const pictured = verifiedImage && !!relation && scene.household?.people.length === 1 &&
      [...ids.values()].filter(id=>id===PERSON).length === 1;
    if (!measured && !pictured) return;
    if (scene.observations.some(o => ids.get(o.object_id) === PERSON &&
      (o.state === "not_visible" || (o.state !== "drinking" && o.state !== INSIDE_VISIBLE && STATES[o.state].facet === "activity")))) return;
    const held = new Set(scene.observations.filter(o => o.state === "in_hand").map(o => ids.get(o.object_id)));
    if (relation === null || held.size > 1) return;
    const id = relation ? ids.get(relation.cup) : [...held][0];
    if (relation && (relation.by !== person || (held.size && !held.has(id)) || !scene.objects?.some(o =>
      o.cls === "cup" && (o.id === relation.cup || o.det === relation.cup)))) return;
    const cup = id && this.core.objects.get(id);
    if (!cup || cup.cls !== "cup" || !cup.confirmed || cup.status !== "present" || cup.lastSeen !== at) return;
    const states = scene.observations.filter(o => ids.get(o.object_id) === id).map(o => o.state);
    if (states.includes("not_visible") || states.some(s => s !== "in_hand" && s !== "drinking" && s !== "not_visible" && s !== INSIDE_VISIBLE &&
        (STATES[s].facet === "place" || STATES[s].facet === "activity"))) return;
    if (relation === undefined) {
      const activity = this.core.person.facts.activity;
      if (activity?.at_ms !== at || activity.value !== "drinking") return;
      const namedDrinker = scene.observations.some(o => o.object_id === person && o.state === "drinking");
      if (!(namedDrinker && states.includes("drank")) && !(activity.certainty === "confirmed" && states.includes("drinking"))) return;
    }
    if (measured) geometric.drinking_cup = cup.id;
    if (pictured) photo.image_drinking_cup = cup.id;
  }

  /** 빠른 떠남(objects.ts, YOLO만으로 정한 안 보임) 뒤에 찍힌 전체 사진의 VLM 답에 사람이 있으면 그 전 사람 상태로 되돌린다.
   *  되돌린 뒤에는 YOLO가 그 사람을 다시 볼 때까지 빠른 떠남을 쓰지 않는다(사라짐 확정 규칙만). */
  private revertGone(at: number, scene: SceneObservation, look?: SceneLook): WorldChange[] {
    const c = this.core, g = c.fastGone;
    // 로봇 실행 단계 중(acting)에는 VLM이 폰을 든 시연자를 사람으로 답할 수 있어 되돌리지 않는다
    if (!g || c.person.visible || c.acting || at < g.at || !look?.fresh || !scene.household?.people.length) return [];
    // 빠른 떠남은 떠난 자리가 화면 안인데 YOLO가 못 볼 때만 정한다. 그 자리가 안 보이는 사진(폰이 다른 곳을 봄)에 사람이 있으면 YOLO가 놓친 것이 아니라
    // 사람이 자리를 옮긴 것이다: 되돌리지 않고 새 등장으로 센다(떠나기 전 사실·등장 시각을 이어 붙이지 않는다).
    const spot = c.person.position;
    if (!spot || !spotInCameraView(look.view, spot, c.o.floorAt)) return [];
    c.fastGone = null;
    c.fastBlocked = true;
    c.person.visible = true;
    c.person.since_ms = g.since;
    c.person.count = g.count;
    c.person.facts = g.facts;
    c.confirmer.mark(PERSON);
    return [{ kind: "person_appeared", at_ms: at, subject: PERSON, meaningful: true, text: CHANGE_TEXT.personAppeared }];
  }

  /** 가까이 보기 묶기(closer.ts applyCloser): 넣기는 그 장의 VLM 답(applyCloserScene)이 한다. */
  applyCloser(looks: readonly CloserPass[]): { changes: WorldChange[]; ids: Map<string, string>; pending?: CloserPending } {
    return this.core.closer.applyCloser(looks);
  }

  /** 가까이 보기 한 번이 VLM 답 없이 끝났다(closer.ts endCloser): 묶음을 버린다. */
  endCloser(pending: CloserPending): WorldChange[] {
    return this.core.closer.endCloser(pending);
  }

  /** 가까이 본 감지가 물건 감지인가(closer.ts closerObject). */
  closerObject(d: CloserDetection): boolean {
    return this.core.closer.closerObject(d);
  }

  /** 위에서 본 장의 내용물 값(closer.ts applyTop): 대상 확인을 거친 장만 넣는다(src/observe/pipeline.ts topLook). */
  applyTop(objectId: string, sourceFrameId: string, capturedAtMs: number, value: "empty" | "has_contents"): WorldChange[] {
    return this.core.closer.applyTop(objectId, sourceFrameId, capturedAtMs, value);
  }

  /** 실행 추적이 지금 집기·내려놓기 하는 대상(src/act/robot/steps.ts): 그 단계 동안 대상은 사라짐으로 세지 않고, 맞는 물건이 없는 같은 종류 감지(들린 컵, 목적지
   *  NEAR_M 안에 놓인 컵)는 그 대상 id로 잇는다(가로 유리컵 r5: 집기·내려놓기 중 새 id가 생겨 단계가 늦거나 끝나지 않았다). null이면 푼다. */
  focus(objectId: string | null, f: { step: "pick" | "place" | "carry"; spot: [number, number] | null } | null = null): void {
    const core = this.core;
    const prev = core.focusOn;
    core.focusOn = objectId && f ? { id: objectId, step: f.step, spot: f.spot } : null;
    if (!core.focusOn) core.focusFrom = null;
    else if (prev?.id !== objectId) core.focusFrom = core.frameAt ?? 0;
    if (core.focusOn?.step !== "place") core.placeFrom = null;
    else if (prev?.step !== "place" || prev.id !== objectId) core.placeFrom = core.frameAt ?? 0;
    if (core.focusOn?.step === "place") this.mergeAtPlace(core.focusOn.id, core.focusOn.spot);
  }

  /** 내려놓기 시작: 든 물건을 알린 뒤 목적지 NEAR_M 안에 생긴 같은 무리 확인 물건이 하나면 그것은 대상이다(가로 머그 r4: 싱크대로 가는 중 든 머그가 cup_11이 됐다).
   *  대상이 그 자리·보임·더 새 사실을 받고, 둘째 id는 사라짐과 옮김 표시(followed_by: 대상)를 남긴다. */
  private mergeAtPlace(id: string, spot: [number, number] | null): void {
    const core = this.core;
    const t = core.objects.get(id);
    if (!t || !spot || core.focusFrom === null) return;
    // 옮긴 컵이라는 근거(손에 있음으로 보인 적 있음)가 있는 것만: 싱크대에 원래 있던 컵은 대상이 아니다(Codex 4e682c8 1)
    const dups = [...core.objects.values()].filter((o) => o !== t && o.confirmed && o.status !== "gone" && sameDrinkware(o.cls, t.cls) && o.firstSeen > core.focusFrom!
      && o.heldSeen && o.position && Math.hypot(o.position[0] - spot[0], o.position[2] - spot[1]) <= NEAR_M);
    if (dups.length !== 1) return;
    const d = dups[0]!;
    if (d.posAt >= t.posAt) Object.assign(t, { position: d.position, surface: d.surface, surfaceLabel: d.surfaceLabel, part: d.part, room: d.room, errorM: d.errorM, posAt: d.posAt, posCloser: d.posCloser });
    for (const [facet, fact] of Object.entries(d.facts)) if (fact && (!t.facts[facet as keyof typeof t.facts] || fact.at_ms > t.facts[facet as keyof typeof t.facts]!.at_ms)) (t.facts as Record<string, unknown>)[facet] = fact;
    t.status = "present";
    t.goneAt = null;
    t.lastSeen = Math.max(t.lastSeen, d.lastSeen);
    d.status = "gone";
    d.goneAt = d.lastSeen;
    d.followed = { id: t.id, at: d.lastSeen, frame: d.judgedFrame };
  }

  /** 찾기가 겨눈 자리에서 찾은 다른 id의 같은 무리 물건(fromId)을 계획 대상(toId)으로 잇는다(src/act/robot/find.ts): 대상이 그 자리·보임·더 새 사실·본 시각과
   *  그 물건의 내용물 갱신기 상태를 받고(대상의 옛 확인 값은 버린다) 확인된 물건이 되며, 그 물건은 사라짐과 옮김 표시(followed_by: 대상)를 남기고 자리를 잃어
   *  식별 후보에서 빠진다(Codex P2 5f230c5: 남은 원본이 같은 종류 먼저인 자리 잇기로 되살아났다). 대상 id가 유령이었어도 계획은 그 id로 이어 간다.
   *  둘 중 하나가 없거나, 같은 무리가 아니거나, 그 물건이 사라졌으면 false. */
  relink(fromId: string, toId: string, atMs: number): boolean {
    const core = this.core;
    const d = core.objects.get(fromId), t = core.objects.get(toId);
    if (!d || !t || !canRelink(d, t)) return false;
    Object.assign(t, { position: d.position, surface: d.surface, surfaceLabel: d.surfaceLabel, part: d.part, room: d.room, errorM: d.errorM, posAt: d.posAt, posCloser: d.posCloser, posFrom: d.posFrom });
    for (const [facet, fact] of Object.entries(d.facts)) if (fact && (!t.facts[facet as keyof typeof t.facts] || fact.at_ms > t.facts[facet as keyof typeof t.facts]!.at_ms)) (t.facts as Record<string, unknown>)[facet] = fact;
    // 내용물은 지금 본 그 물건 것이다: 갱신기 상태와 사실을 함께 옮긴다(그 물건에 없으면 대상 것도 지운다)
    t.contents = d.contents;
    if (d.facts.contents) t.facts.contents = d.facts.contents;
    else delete t.facts.contents;
    d.contents = null;
    core.vlm.moveEvents(d.id, t.id);
    if (d.handling && d.handling.at_ms > (t.handling?.at_ms ?? -Infinity)) t.handling = d.handling;
    t.confirmed = true;
    t.status = d.status;
    t.goneAt = null;
    t.missGone = false;
    t.vlmMiss = [];
    t.lastSeen = Math.max(t.lastSeen, d.lastSeen);
    t.lastInView = Math.max(t.lastInView, d.lastInView);
    t.vlmSeen = Math.max(t.vlmSeen ?? d.vlmSeen ?? 0, d.vlmSeen ?? 0);
    t.judgedAt = Math.max(t.judgedAt, d.judgedAt);
    d.status = "gone";
    d.goneAt = atMs;
    d.followed = { id: t.id, at: atMs, frame: d.judgedFrame };
    d.position = null;
    d.posVote = null;
    return true;
  }

  /** 보기 지킴(가까이 가서 위에서 비추는 동안, 실행 추적이 건다): on이면 그 물건을 그동안(PEEK_GUARD_MS 한도) 사라짐으로 세지 않고, off면 푼다.
   *  확인된 관측의 지킴(closer_hold)과 다른 칸이다. 물건이 없으면 아무것도 하지 않는다. */
  guard(objectId: string, atMs: number, on: boolean): void {
    const obj = this.core.objects.get(objectId);
    if (obj) obj.peekGuard = on ? atMs : null;
  }

  /** 가까이 본 사진의 VLM 답(closer.ts applyCloserScene). */
  applyCloserScene(sourceFrameId: string, capturedAtMs: number, scene: SceneObservation, ids: Map<string, string>, pending?: CloserPending, look?: CloserLookAt): WorldChange[] {
    return this.core.closer.applyCloserScene(sourceFrameId, capturedAtMs, scene, ids, pending, look);
  }

  /** 계획의 따르기 단계 창(contents.ts window): on이면 확인 값을 보관하고 다시 열어(그 뒤 사진만) 다 이어진 값이 확인 값을 바꾸게 한다. off면 닫는다(값은 둔다).
   *  물건이 없으면 false. */
  contentsAction(id: string, atMs: number, on: boolean): boolean {
    const obj = this.core.objects.get(id);
    if (!obj) return false;
    this.core.contents.window(obj, atMs, on);
    return true;
  }

  /** 전체 사진 VLM 답: 그 사진(지금 자세)에 윗면 가운데가 든 트윈 면을 적는다. 눈과 다른 방 면은 벽 뒤일 수 있어 적지 않는다. */
  private noteSurfaces(at: number, look?: SceneLook) {
    if (!look?.fresh) return;
    const eyeRoom = this.core.o.roomAt([look.view.origin[0], look.view.origin[2]])?.id ?? null;
    for (const s of this.core.o.surfaces()) {
      const room = this.core.o.roomAt(s.center)?.id ?? null;
      if (room !== eyeRoom || !inView(look.view, [s.center[0], s.top, s.center[1]])) continue;
      if ((this.seenSurfaces.get(s.id)?.seen_ms ?? -Infinity) < at) this.seenSurfaces.set(s.id, { id: s.id, label: s.label, room, center: s.center, seen_ms: at });
    }
  }

  private noteHousehold(id: string, at: number, scene?: SceneObservation, look?: SceneLook, capped = false, answeredMs?: number, ids?: Map<string,string>, originalPhoto=false) {
    const answered = answeredMs === undefined ? {} : { answered_ms: answeredMs };
    const h = scene?.household;
    const old = this.householdPhoto;
    const personIds=look?.fresh ? look.person_ids : originalPhoto && ids ? [...ids].filter(([,v])=>v===PERSON).map(([k])=>k) : undefined;
    const match = h?.people.length === 1 && personIds?.length === 1 && h.people[0]!.id === personIds[0] ? h.people[0] : null;
    const states = match && scene ? scene.observations.filter(o => o.object_id === match.id).map(o => o.state) : [];
    const postures = new Set(states.filter(s => s === "sitting" || s === "standing" || s === "lying"));
    const seated = postures.size === 1 && !states.includes("not_visible") ? postures.has("sitting") : null;
    const activities = new Set(states.filter(s => s !== "not_visible" && s !== INSIDE_VISIBLE && STATES[s].facet === "activity"));
    // 시청(기획서 #15 「TV 켜짐 & 사용자 위치 확인」): 혼자 보이는 사용자가 시청 자리(소파)에 앉아 다른 일(마심·먹음 등)을 하지 않고, World의 TV가 켜짐이다.
    // TV 켜짐은 이 사진의 비전 상태 켜짐이거나 신호 상태 켜짐이다. 사진 밖 TV는 신호가 없으면 켜짐으로 치지 않는다
    const atSeat = states.some(s => (SEAT_PLACES as readonly string[]).includes(s));
    const busy = [...activities].some(a => a !== "watching_tv");
    const watching = match?.id != null && ids?.get(match.id) === PERSON && this.core.crowdAt !== at && seated && atSeat && !busy
      ? this.core.sight.litTv(id, scene!, !look?.fresh) ?? this.core.sight.signalOnTv() : undefined;
    if (at <= this.sceneAt) {
      // A late interruption can disprove continuous vacancy without replacing the latest capture.
      if (old && old.id !== id && (old.proof?.person_count === 0 || old.cap_from_ms !== undefined)) {
        this.householdPhoto = {id:old.id, at_ms:old.at_ms, serial:old.serial + 1, proof:null, ...answered};
      }
      return watching;
    }
    this.sceneAt = at;
    if (!h && !old) return;
    this.priorPhotoAt = old?.at_ms ?? null;
    const photo: NonNullable<WorldView["household_photo"]> = {id, at_ms:at, serial:(old?.serial ?? 0)+1, proof:null, ...answered};
    const attention = h?.tv_attention;
    const reviewed = originalPhoto ? scene?.reviewed_tv_attention : undefined;
    const darkScreens = new Set(scene?.observations.filter(o => o.state === "screen_off")
      .flatMap(o => this.core.sight.tvTarget(id, o.object_id, !look?.fresh) ?? []));
    const darkDevice = darkScreens.size === 1 ? [...darkScreens][0] : undefined;
    if (darkDevice) photo.sofa_viewing = { kind: "screen_off", device_id: darkDevice };
    if (match?.id && ids?.get(match.id) === PERSON && this.core.crowdAt !== at) {
      const onSofa = states.includes("on_sofa") || states.includes("sitting_on.sofa");
      const otherSeat = states.some(s => s.startsWith("sitting_on.") && s !== "sitting_on.sofa")
        || states.some(s => s === "on_chair" || s === "on_bed" || s === "on_floor");
      const gaze = attention?.person === match.id ? attention.target : undefined;
      const lookingAway = gaze === null || (!scene?.relations && match.attention === "elsewhere");
      const dark = gaze != null && scene?.observations.some(o => o.object_id === gaze && o.state === "screen_off");
      if (seated === false || otherSeat || busy || lookingAway || dark) photo.sofa_viewing = { kind: "not_watching" };
      else if (onSofa && seated === true) {
        const target = gaze ? this.core.sight.tvTarget(id, gaze, !look?.fresh)
          : reviewed?.person === match.id && reviewed.device === watching ? reviewed.device
          : !scene?.relations && match.attention === "toward_tv" ? this.core.sight.litTv(id, scene!, !look?.fresh) : undefined;
        if (target) photo.sofa_viewing = { kind: "watching", device_id: target, person_id: PERSON };
      }
    } else if (!scene?.relations && h?.seats === "clear" && h.people.length === 0 && personIds?.length === 0) {
      photo.sofa_viewing = { kind: "not_watching" };
    }
    // 이 답에 나온 앉는 자리(장면 그래프 답만 관계를 싣는다): 판단 글이 카메라가 자리를 벗어난 것과 자리를 비운 것을 가른다
    if (scene?.relations) photo.seats_seen = [...new Set(scene.relations.flatMap(r => [r.subject, r.object]).flatMap(w => SEAT_WORDS.has(w) ? [SEAT_WORDS.get(w)!] : []))];
    // 이 답이 사람 장소(place 속성)로 말한 방: 사람 → 방 줄이 먼저, 없으면 사람 관계 줄의 장소 칸. 방이 둘 이상이면(사람이 여럿) 싣지 않는다
    const room = (w: string | undefined) => w !== undefined && w !== "unknown" && Object.hasOwn(ROOMS, w);
    const own = scene?.relations?.filter(r => r.subject === PERSON) ?? [];
    const said = new Set(own.filter(r => room(r.relation)).map(r => r.relation));
    const rooms = said.size ? said : new Set(own.flatMap(r => room(r.place) ? [r.place] : []));
    if (rooms.size === 1) photo.person_room = [...rooms][0]!;
    // 혼자 보이는 사용자 사진(match)이 말한 방은 사용자 방이다: 발 자리를 모를 때 쓴다(녹화 원본 프레임은 카메라 자세가 없다, src/world/user-room.ts).
    // 사용자 감지가 없는 사진의 「사람」(폰을 든 시연자)은 남기지 않는다
    const saidRoom = match && photo.person_room ? this.core.o.roomNamed?.(ROOMS[photo.person_room as RoomKey].label) : null;
    if (saidRoom) this.core.people.said = { room: saidRoom.id, at_ms: at };
    // Carry the previous capture across one capacity skip, even if a STATE subscriber misses that update.
    if (capped && old?.proof && old.id !== id) photo.cap_from_ms = old.at_ms;
    this.householdPhoto = photo;
    if (!h || !look?.fresh || !look.person_ids || old?.id === id) return watching;
    if (old?.proof === null && old.cap_from_ms !== undefined) photo.cap_from_ms = old.cap_from_ms;
    const det = match && look.dets?.find(d => d.id === match.id);
    const position = det && this.core.people.feet(look.view, det.box, look);
    const fixtures = new Set<string>();
    if (look.localized_position && ids) {
      for (const [det,id] of ids) {
        const fix=this.core.fixtures.get(id);
        const states=scene!.observations.filter(o=>o.object_id===det).map(o=>o.state);
        if(fix && states.length && !states.includes("not_visible")) fixtures.add(fix.cls);
      }
    }
    photo.proof = {...(watching ? {watching_tv:watching} : {}), ...(look.localized_position ? {localized_position:look.localized_position, localized_fixtures:[...fixtures]} : {}), camera:look.view, seats:h.seats, dining_food:h.dining_food, person_count:Math.max(h.people.length, look.person_ids.length),
      person: position && match ? {position, room:this.core.o.roomAt(position)?.id ?? null, seated, attention:watching ? "toward_tv" : match.attention} : null};
    return watching;
  }

  /** 분석 없음 프레임: 셈을 늘리고 변화 하나. 등장·사라짐 셈은 그대로다. VLM 답이 없으면 그 프레임의 가전 맞춤도 버린다(값이 아니다). */
  applyMissing(frameId: string, capturedAtMs: number, m: { yolo?: YoloMissing; vlm?: VlmMissing }, answeredMs?: number): WorldChange[] {
    this.core.start(capturedAtMs);
    if (m.yolo) this.yoloMissing++;
    if (m.vlm) {
      this.vlmMissing++;
      this.tableContinuityBreakAt = Math.max(this.tableContinuityBreakAt, capturedAtMs);
      this.noteHousehold(frameId, capturedAtMs, undefined, undefined, m.vlm === "cap", answeredMs);
      this.core.sight.dropLinks(frameId);
    }
    if (m.yolo) return [{ kind: "yolo_missing", at_ms: capturedAtMs, subject: frameId, meaningful: false, text: CHANGE_TEXT.yoloMissing[m.yolo] }];
    if (m.vlm) return [{ kind: "vlm_missing", at_ms: capturedAtMs, subject: frameId, meaningful: false, text: CHANGE_TEXT.vlmMissing[m.vlm] }];
    return [];
  }

  /** 실제 폰이 들은 말 한 마디를 변화 줄로 남긴다(판단 계기). HEARD_MAX자에서 자르고 줄바꿈·「」를 뺀다. 빈 말은 남기지 않는다.
   *  World State에는 쌓지 않는다: 판단 호출(src/brain/decide.ts)이 최근 변화 줄로 60초 동안만 관찰 텍스트에 넣는다. */
  heard(text: string, atMs: number): WorldChange[] {
    const said = headWithin(text.replace(/[「」]/g, "").replace(/\s+/g, " ").trim(), HEARD_MAX);
    return said ? [{ kind: "heard", at_ms: atMs, subject: "person", text: CHANGE_TEXT.heard(said), meaningful: true }] : [];
  }

  /** 가전 상태(devices.ts applyDevice). */
  applyDevice(s: DeviceState, atMs: number, evidence?: Record<string, SightEvidence>): WorldChange[] {
    return this.core.sight.applyDevice(s, atMs, evidence);
  }

  /** 시간이 지나야 나는 사건(devices.ts tick). 판단 타이머가 부른다. */
  tick(nowMs: number): WorldChange[] {
    return this.core.sight.tick(nowMs);
  }

  setEye(eye: EyePose | null, atMs: number): void {
    const room = eye ? this.core.o.roomAt(eye.position) : null;
    this.eye = eye
      ? { position: [eye.position[0], eye.position[1]], height_m: eye.height_m, yaw_deg: eye.yaw_deg, pitch_deg: eye.pitch_deg, room: room?.id ?? null, room_label: room?.label ?? null, at_ms: atMs }
      : null;
  }

  /** 지금 집 사진의 serial(없으면 null). 집 상태 노드가 새 사진을 넣었는지 볼 때 쓴다(보기 전체를 만들지 않고). */
  householdSerial(): number | null {
    return this.householdPhoto?.serial ?? null;
  }

  /** 지금 집 사진(없으면 null). 집 상태 노드가 새 사진을 /world/household_photo로 낼 때 쓴다(보기의 household_photo와 같은 값). */
  householdNow(): NonNullable<WorldView["household_photo"]> | null {
    return this.householdPhoto ? structuredClone(this.householdPhoto) : null;
  }

  view(nowMs: number): WorldView {
    const core = this.core;
    const devices = core.o.devices();
    const objects: WorldObject[] = [...core.objects.values()].filter((x) => x.confirmed).map((x) => ({
      id: x.id, cls: x.cls, position: x.position, surface: x.surface, surface_label: x.surfaceLabel, ...(x.part ? { surface_part: x.part } : {}), room: x.room, error_m: x.errorM, status: x.status,
      ...(x.status === "gone" && x.goneAt !== null ? {gone_at_ms:x.goneAt} : {}),
      first_seen_ms: x.firstSeen, last_seen_ms: x.lastSeen, last_in_view_ms: x.lastInView, facts: { ...x.facts }, answered_ms: x.answered, devices: relatedDeviceIds(x.cls, devices),
      ...core.vlm.lastUse(x.id),
      ...(x.handling ? {handling:{...x.handling}} : {}),
      closer_hold: core.held(x, nowMs), followed_by: x.followed?.id ?? null, ...(Object.keys(x.closerRev).length ? { closer_rev: { ...x.closerRev } } : {}),
      ...(x.carried ? { carried: true as const } : {}),
      ...(x.sizes.length && x.position ? { size_m: sizeView(x.sizes, x.position, x.posFrom) } : {}),
      ...(x.contents ? { contents_gen: x.contents.gen, ...(x.contents.past.length ? { contents_past: x.contents.past.map((p) => ({ value: p.value, at_ms: p.atMs })) } : {}) } : {}),
    }));
    const fixtures: WorldFixture[] = [...core.fixtures.values()].map((f) => ({
      id: f.id, cls: f.cls, room: f.room, room_label: f.roomLabel, first_seen_ms: f.firstSeen, last_seen_ms: f.lastSeen, facts: { ...f.facts }, answered_ms: f.answered,
      device: devices.find((d) => d.kind === cameraKindOf(f.cls) && d.room !== undefined && d.room === f.room)?.id ?? null,
      ...(f.link ? { link: { device: f.link.device, miss: f.link.miss, at_ms: f.link.at_ms } } : {}),
    }));
    const p = core.person;
    const near = p.visible && p.position && p.positionAt !== null && nowMs - p.positionAt <= FRESH_MS && core.o.locate
      ? devices.filter((d) => { const at = core.o.locate!(d.id); return !!at && Math.hypot(at[0] - p.position![0], at[1] - p.position![1]) <= NEAR_M; }).map((d) => d.id)
      : [];
    const person: WorldPerson = {
      visible: p.visible, since_ms: p.since_ms, last_seen_ms: p.last_seen_ms, count: p.visible ? p.count : 0,
      position: p.position, position_ms: p.positionAt, room: p.room?.id ?? null, room_label: p.room?.label ?? null, near,
      holding: objects.filter((o) => o.status !== "gone" && o.facts.place?.value === POSE_HOLD.object).map((o) => o.id),
      facts: { ...p.facts }, answered_ms: p.answered,
      ...(core.o.zoneAt ? { zone: p.visible && p.position ? core.o.zoneAt(p.room?.id ?? null, p.position) : null } : {}),
      // 되돌린 뒤(fastBlocked)에는 VLM이 사람을 봤으니 못 본 구간을 내지 않는다
      ...(core.vacantFrom !== null && !core.fastBlocked && p.position ? { vacant: { since_ms: core.vacantFrom, position: p.position, room: p.room?.id ?? null } } : {}),
      ...(!p.visible && p.position && core.spotOut ? { out_of_view: true as const } : {}),
    };
    const sightings = core.sightingsAt(nowMs);
    return {
      at_ms: nowMs, objects, ...(sightings.length ? { sightings } : {}), person, fixtures,
      ...(this.householdPhoto ? {household_photo:this.householdPhoto} : {}),
      ...(this.seenSurfaces.size ? { surfaces_seen: [...this.seenSurfaces.values()].map((s) => ({ ...s })) } : {}),
      ...(core.people.trail.length ? {person_trail:core.people.trail} : {}),
      ...(core.people.said ? {person_said_room:{ ...core.people.said }} : {}),
      devices: core.sight.deviceViews(nowMs),
      eye: this.eye, frame_ms: core.frameAt, vlm_missing: this.vlmMissing, yolo_missing: this.yoloMissing,
    };
  }
}
