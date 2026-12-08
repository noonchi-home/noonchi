import type { Body, Bus, Envelope, NodeName, TopicName } from "../../bus/index.js";
import { captionOf } from "../../act/index.js";
import { captureDetails } from "../../record/index.js";
import type { NodeDelivery, SpatialFrame, StoredNodeDelivery } from "../../contract/node-delivery.js";
import type { CameraInput } from "../../contract/manual-learning.js";
import type { WorldView } from "../../contract/world.js";
import { observedPower } from "../../devices/index.js";
import { HOUSEHOLD_KINDS, kindEntry } from "../../devices/kinds.js";
import { cameraSource } from "../../shared/manual-learning.js";
import type { HistoryDb } from "../../brain/index.js";
import type { SessionTraceRevision } from "../../contract/trace.js";

type Details = Pick<NodeDelivery, "message"> & Partial<NodeDelivery>;
function details(e: Envelope<TopicName>, to: NodeName, kindOf?: (id: string) => string | undefined): Details | null {
  // A recorder subscribes to state transitions that have no other receiver. It does not represent a product node.
  if (to === "recorder" && e.topic !== "/robot/changes" && e.topic !== "/brain/goal_changes" && e.topic !== "/device/power_intent" && e.topic !== "/act/directive_result" && e.topic !== "/phone/command_sent" && e.topic !== "/userfsm/happened") return null;
  switch (e.topic) {
    case "/userfsm/happened": {
      const b = e.body as Body<"/userfsm/happened">;
      return { observed_ms:b.observed_ms, userfsm:{ trigger:b.trigger, ...(b.evidence ? {evidence:b.evidence} : {}),
        ...(b.sofa_viewing ? {sofa_viewing:b.sofa_viewing} : {}), happened:b.happened, state:b.state,
        ...(b.activities ? {activities:b.activities} : {}), ...(b.timer_end_ms !== undefined ? {timer_end_ms:b.timer_end_ms} : {}), ...(b.timer_ends ? {timer_ends:b.timer_ends} : {}) }, message:b.trigger };
    }
    case "/device/command": {
      const b = e.body as Body<"/device/command">;
      const device_id = typeof b.device_id === "string" ? b.device_id : undefined;
      const kind = device_id ? kindOf?.(device_id) : undefined;
      const device = kind === HOUSEHOLD_KINDS.viewerPower ? "TV" : kindEntry(kind)?.label ?? "가전";
      const command = b.tool === "turn_on" ? "켜기" : b.tool === "turn_off" ? "끄기" : "제어";
      return { device_id, command_id:b.command_id, status:"requested", message:`${device} ${command} 요청` };
    }
    case "/device/power_intent": {
      const b = e.body as Body<"/device/power_intent">;
      return { device_id:b.device_id, command_id:b.command_id ?? undefined, status:"requested", observed_ms:b.at_ms, message:"가전 어댑터 전원 요청" };
    }
    case "/act/directive_result": {
      const b = e.body as Body<"/act/directive_result">;
      return { task_id:b.id, command_id:b.outcome === "applied" ? b.command_id : undefined, status:b.outcome, observed_ms:b.at_ms, message:"실행 지시 결과" };
    }
    case "/device/result": {
      const b = e.body as Body<"/device/result">;
      return { device_id:typeof b.device_id === "string" ? b.device_id : undefined, command_id:b.command_id, status:b.status, disposition:typeof b.disposition === "string" ? b.disposition : undefined, message:"가전 명령 결과" };
    }
    case "/device/changes": {
      const event = e.body as Body<"/device/changes">;
      const fact = observedPower(event);
      if (!fact) return null;
      return { device_id:event.id, observed_ms:fact.observed, command_id:fact.commandId ?? undefined,
        power:fact.power, state_source:fact.source, status:fact.status, message:(event.note.label ?? event.id) + (fact.power === "on" ? " 켜짐" : " 꺼짐") };
    }
    case "/world/tv_watching": {
      const b = e.body as Body<"/world/tv_watching">;
      return {device_id:b.device_id, observed_ms:b.observed_ms, message:"사용자가 TV를 시청함"};
    }
    case "/goal/tv_evidence": {
      const b = e.body as Body<"/goal/tv_evidence">;
      return { device_id:b.device_id, observed_ms:b.observed_ms, message:({watching:"TV 시청 확인",viewer_left:"시청 자리 이탈",viewer_present:"시청 자리 사람 있음",viewing_area_empty:"빈 시청 자리 확인"})[b.signal] };
    }
    case "/brain/tv_intent":
    case "/goal/intent":
    case "/manager/directive": {
      const b = e.body as Body<"/manager/directive"> | Body<"/goal/intent">;
      return { task_id:b.id, goal_id:"goal_id" in b ? b.goal_id ?? undefined : undefined,
        device_id: "kind" in b && (b.kind === "tv_off" || b.kind === "tv_on") ? b.target_id : undefined,
        status:b.op, message:"kind" in b ? ({tv_off:"TV 끄기",tv_on:"TV 켜기",visit:"관찰 자리 방문",choose_station:"관찰 자리 선택"})[b.kind] : "요청 취소" };
    }
    case "/brain/goal_changes": {
      const { goal:g } = e.body as Body<"/brain/goal_changes">;
      return { goal_id:g.id, task_id:g.id, status:g.status, goal:{id:g.id,status:g.status,action:g.action,object:g.object}, message:g.action };
    }
    case "/robot/changes": {
      const r = e.body as Body<"/robot/changes">;
      return { robot_state:r.state, step:r.step, task_id:r.step?.plan_id, message:r.step?.label ?? "로봇 상태 변경" };
    }
    case "/act/phone_changes": {
      const b = e.body as Body<"/act/phone_changes">;
      if ("plan" in b) return b.plan ? { task_id:b.plan.id, status:b.plan.status, message:"계획 상태 변경" } : null;
      if (!("cmd" in b) || !b.cmd) return null;
      if (b.cmd.type === "command_clear")
        return to === "phone" ? { task_id:b.cmd.id, status:"cleared", message:"폰 명령 해제" } : null;
      return { task_id:b.cmd.id, step_id:b.cmd.step, message:captionOf(b.cmd) ?? "폰 요청 수신", status:"received" };
    }
    case "/phone/command_sent": {
      const b = e.body as Body<"/phone/command_sent">;
      return { task_id:b.plan_id, step_id:b.step, caption:b.caption, observed_ms:b.at_ms, status:"sent", message:"폰 연결에 명령 전송" };
    }
    case "/phone/progress": {
      const p = e.body as Body<"/phone/progress">;
      const step = p.kind === "button" ? {id:p.plan_id, step:p.step} : p.at?.kind === "command" ? p.at : null;
      return { command_id:p.req, task_id:step?.id, step_id:step?.step, status:"received", message:"폰 응답 수신" };
    }
    case "/act/progress_result": {
      const p = e.body as Body<"/act/progress_result">;
      return { command_id:p.req, status:p.status, message:"폰 응답 처리 결과" };
    }
    case "/manager/order": {
      const r = e.body as Body<"/manager/order">;
      return { task_id:r.input.decision.id, status:r.gate, message:r.input.decision.action ?? "대기" };
    }
    case "/brain/decision": {
      const r = e.body as Body<"/brain/decision">;
      return { task_id:r.decision.id, status:r.decision.status, message:r.decision.action ?? "대기",
        ...(r.decision.manualCup?.userFsm ? { observed_ms: r.decision.seq } : {}) };
    }
    case "/perception/scene": {
      const s = e.body as Body<"/perception/scene">;
      return {scene_kind:s.kind, frame_id:s.kind === "frame" ? s.frame.id : "frame_id" in s ? s.frame_id : null,
        ...(s.kind === "frame" ? {camera:s.frame.eye, camera_source:s.frame.fresh_position ? "localized" : "estimated"} : {}),
        observed_ms:s.kind === "frame" ? s.frame.capturedAtMs : "observed_ms" in s ? s.observed_ms : undefined,message:"사진 관찰 결과",
        ...(s.kind === "scene" || s.kind === "closer_scene" ? {relations:s.scene.relations ?? []} : {})};
    }
    case "/world/changes": return { message:"집 상태 변경" };
    case "/perception/frame": return { observed_ms:(e.body as Body<"/perception/frame">).observed_ms, message:"카메라 프레임 수신" };
    default: return null;
  }
}

type Spatial = NonNullable<NodeDelivery["spatial"]>;

function spatialState(view: WorldView, sourceAt: (at:number|null) => SpatialFrame | undefined): Spatial {
  const { person } = view;
  const visible = person.visible && !!sourceAt(person.last_seen_ms);
  const positioned = visible && !!sourceAt(person.position_ms);
  const since = visible ? sourceAt(person.since_ms) : undefined;
  return {
    person: {visible, position:positioned ? person.position : null, room_label:positioned ? person.room_label : null,
      count:person.count, ...(since && {since})},
    objects: view.objects.filter(object => sourceAt(object.last_seen_ms)).map(({id,cls,position,surface,surface_label,status,facts,gone_at_ms}) => {
      const place = facts.place;
      const source = cls === "cup" && place?.certainty === "confirmed" ? sourceAt(place.at_ms) : undefined;
      const gone = cls === "cup" && status === "gone" && gone_at_ms !== undefined ? sourceAt(gone_at_ms) : undefined;
      return {id,cls,position,surface,surface_label,status,
        ...(place && source ? {place:{value:place.value,...source}} : {}),...(gone && {gone})};
    }),
  };
}

export function sessionBus(bus: Bus, epoch: { home:string; boot:string }, session: { readonly session:string; readonly cursor:number }, now: () => number,
  write: (event: NodeDelivery) => void, recordingAt?: (captureMs:number) => NodeDelivery["recording"],
  inputAt?: (captureMs:number) => CameraInput["source"] | undefined, runAt?: (captureMs:number) => string | undefined,
  kindOf?: (id: string) => string | undefined): Bus {
  let previousSpatial: { source:string; run?:string; offset:number; start:number; value:string } | undefined;
  function worldDetails(body: Body<"/world/state">, to: NodeName): Details | null {
    if (to !== "brain" || !recordingAt || body.view.frame_ms === null) return null;
    const at = Math.max(body.view.frame_ms, body.view.household_photo?.at_ms ?? body.view.frame_ms);
    const recording = recordingAt(at) ?? null;
    if (!recording && inputAt?.(at) !== "camera") return null;
    const source = recording?.ref ?? "camera";
    const run = recording ? runAt?.(at) : undefined;
    const offset = recording?.offsetMs ?? at;
    const continuing = previousSpatial?.source === source && previousSpatial.run === run && previousSpatial.offset <= offset;
    const start = continuing ? previousSpatial!.start : at;
    const spatial = spatialState(body.view, time => {
      if (time === null || time < start || time > at) return;
      if (!recording) return inputAt?.(time) === "camera" ? {at_ms:time,ref:"live:"+epoch.boot,offsetMs:time} : undefined;
      const earlier = time === at ? recording : recordingAt(time);
      if (earlier?.ref !== recording.ref || earlier.offsetMs > offset || (time !== at && runAt?.(time) !== run)) return;
      return {at_ms:time,ref:earlier.ref,offsetMs:earlier.offsetMs,...(run && {videoRun:run})};
    });
    // The world node republishes its state every 250 ms. A seek needs the first state of each clip and changes only.
    const value = JSON.stringify(spatial);
    const same = continuing && previousSpatial?.value === value;
    previousSpatial = {source,run,offset,start,value};
    return same ? null : {message:"촬영 시점 집 상태",observed_ms:at,recording,spatial};
  }
  return {
    publish:e => bus.publish(e), subscribe:(t,n,f,o) => bus.subscribe(t,n,f,o), close:() => bus.close(),
    didReceive(e, to) {
      bus.didReceive?.(e, to);
      if (e.header.home !== epoch.home || e.header.boot !== epoch.boot || e.header.node === to) return;
      const d = e.topic === "/world/state" ? worldDetails(e.body as Body<"/world/state">, to) : details(e, to, kindOf);
      if (!d) return;
      // 카메라로 본 전원 변화는 사진처럼 그 사진의 녹화 자리를 단다(실시간 폰 사진이면 녹화 없음)
      const cameraPower = e.topic === "/device/changes" && cameraSource(d.state_source);
      if (recordingAt && (e.topic === "/perception/frame" || e.topic === "/perception/scene" || e.topic === "/world/tv_watching" || e.topic === "/userfsm/happened" || cameraPower) && d.observed_ms !== undefined) {
        const clip = recordingAt(d.observed_ms);
        Object.assign(d, captureDetails(clip, inputAt?.(d.observed_ms), "camera" in d));
      }
      write({event:"node_delivery", session:session.session, seq:session.cursor, from:e.header.node, to, topic:e.topic,
        issued_ms:e.header.stamp, received_ms:now(), ...d});
    },
  };
}

export interface DeliveryQuery { seq?:number; atMs?:number; afterId:number; limit:number }
export function traceRevisions(db:HistoryDb, session:string, home:string, q:DeliveryQuery):SessionTraceRevision[] {
  const rows=db.db.prepare(`SELECT id,at_ms,data FROM events WHERE kind='household' AND subject=?
    AND json_extract(data,'$.home_id')=? AND json_extract(data,'$.event')='agent_trace'
    AND id>? AND at_ms<=? AND json_extract(data,'$.seq')<=? ORDER BY id LIMIT ?`)
    .all(session,home,q.afterId,q.atMs??Number.MAX_SAFE_INTEGER,q.seq??Number.MAX_SAFE_INTEGER,q.limit);
  return rows.map(r=>{
    const {seq,row}=JSON.parse(String(r.data));
    return {id:Number(r.id),atMs:Number(r.at_ms),seq,row,session};
  });
}
export function deliveries(db: HistoryDb, session: string, home: string, q: DeliveryQuery): StoredNodeDelivery[] {
  const rows = db.db.prepare(`SELECT id,data FROM events WHERE kind='household' AND subject=? AND json_extract(data,'$.home_id')=? AND json_extract(data,'$.event')='node_delivery'
    AND id>? AND at_ms<=? AND json_extract(data,'$.seq')<=? ORDER BY id LIMIT ?`)
    .all(session,home,q.afterId,q.atMs ?? Number.MAX_SAFE_INTEGER,q.seq ?? Number.MAX_SAFE_INTEGER,q.limit);
  return rows.map(row => ({ ...(JSON.parse(String(row.data)) as NodeDelivery), id:Number(row.id) }));
}
