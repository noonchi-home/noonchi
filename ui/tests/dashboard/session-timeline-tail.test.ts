// 기록의 마지막 영상 점 뒤에 받은 전달: 02 기록(resident-run-U1203a 02-7)에서 TV 꺼짐(/device/changes 723)은
// 마지막 사진 답(/perception/scene 720, 영상 46.673초) 뒤에 왔다. 영상이 그 뒤로 흘러가면 트윈 말풍선이 TV 꺼짐이 된다.
import { expect, it } from "vitest";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { archiveFrameAt, deliveriesThrough, filmSegment, historyAt, sessionTimeline, stateDeliveriesAt } from "../../src/dashboard/manual-timeline";
import { recordedEntities } from "../../src/dashboard/recorded-entities";

const SESSION = "resident-run-U1203a";
const REF = "sha256:9ecb462fa9f44d2d4f003b06785ab615a38f0dffd4daba84cecf219fdb1f2579";
const TV = "tv_62442cb3";
const at = (offsetMs: number) => ({ ref: REF, offsetMs });
const base = { event: "node_delivery", session: SESSION, seq: 0, from: "perception", to: "world" } as const;
/** 02 기록 그대로(필요한 칸만). */
const EVENTS: StoredNodeDelivery[] = [
  { ...base, id: 258, from: "devices", topic: "/device/changes", issued_ms: 1796260453398, received_ms: 1796260453401, message: "거실·복도 TV 켜짐",
    observed_ms: 1796260451825, recording: at(17035), device_id: TV, power: "on", status: "observed", state_source: "video" },
  { ...base, id: 709, topic: "/perception/scene", issued_ms: 1796260480261, received_ms: 1796260480262, message: "사진 관찰 결과",
    observed_ms: 1796260479968, recording: at(45173), scene_kind: "frame", frame_id: "e115" },
  { ...base, id: 714, topic: "/perception/scene", issued_ms: 1796260481445, received_ms: 1796260481447, message: "사진 관찰 결과",
    observed_ms: 1796260480467, recording: at(45673), scene_kind: "frame", frame_id: "e116" },
  { ...base, id: 717, topic: "/perception/scene", issued_ms: 1796260481771, received_ms: 1796260481783, message: "사진 관찰 결과",
    observed_ms: 1796260480965, recording: at(46173), scene_kind: "frame", frame_id: "e117" },
  { ...base, id: 720, topic: "/perception/scene", issued_ms: 1796260481779, received_ms: 1796260481785, message: "사진 관찰 결과",
    observed_ms: 1796260481462, recording: at(46673), scene_kind: "scene", frame_id: "e118" },
  { ...base, id: 723, from: "devices", topic: "/device/changes", issued_ms: 1796260481786, received_ms: 1796260481787, message: "거실·복도 TV 꺼짐",
    observed_ms: 1796260479461, recording: at(44673), device_id: TV, power: "off", status: "observed", state_source: "video" },
  { ...base, id: 737, from: "userfsm", to: "recorder", topic: "/userfsm/happened", issued_ms: 1796260483603, received_ms: 1796260483610, message: "none",
    observed_ms: 1796260481462, recording: at(46673) },
] as unknown as StoredNodeDelivery[];

/** 영상 ms 시각의 대시보드: 그때까지 받은 전달과 트윈 말풍선 글(use-manual-session.ts 영상 내보내기와 같은 차례). */
function frame(ms: number) {
  const points = filmSegment(sessionTimeline([], EVENTS, []), "latest");
  const { point } = archiveFrameAt(points, ms);
  const through = deliveriesThrough(EVENTS, point);
  const history = historyAt([], point, false);
  const visible = stateDeliveriesAt(EVENTS, through, point, history.seq, history.captureMs);
  const space = recordedEntities({ entries: [], session: SESSION, seq: history.seq }, visible, point.playback, through, TV);
  return { ids: through.map(e => e.id), labels: space?.entities.map(e => e.label) ?? [] };
}

it("02 기록: 마지막 사진 답 뒤에 받은 TV 꺼짐도 영상 시각을 받아(마지막 점 46.673초 + 받은 시각 − 그 사진 시각) 그 뒤 말풍선이 TV 꺼짐이다", () => {
  const off = sessionTimeline([], EVENTS, []).find(p => p.delivery?.id === 723)!;
  expect(off.playback?.seconds).toBeCloseTo(46.673 + (1796260481787 - 1796260481462) / 1000, 6);
  expect(frame(46_900)).toEqual({ ids: [258, 709, 714, 717, 720], labels: ["TV 켜짐"] });
  expect(frame(47_100).labels).toEqual(["TV 꺼짐"]);
  expect(frame(47_100).ids).toContain(723);
  // 그 뒤 받은 전달도 그 전달까지 낸다
  expect(frame(49_000).ids).toEqual([258, 709, 714, 717, 720, 723, 737]);
  expect(frame(49_000).labels).toEqual(["TV 꺼짐"]);
});
