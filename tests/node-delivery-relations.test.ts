import { expect, it } from "vitest";
import type { Bus, Envelope } from "../src/bus/index.js";
import type { NodeDelivery } from "../src/contract/node-delivery.js";
import type { SceneObservation } from "../src/contract/observe.js";
import { sessionBus } from "../src/server/home/node-deliveries.js";

const epoch = { home: "house#1", boot: "one" };
const relations = [{ subject: "person", relation: "mouth_on", object: "cup", place: "living_room" },
  { subject: "cup", relation: "placed_on", object: "dining_table", place: "living_room" }];
const scene = { observations: [], relations } as unknown as SceneObservation;

function deliver(body: unknown): NodeDelivery[] {
  const written: NodeDelivery[] = [];
  const raw = { publish: () => {}, subscribe: () => () => {}, close: async () => {} } as unknown as Bus;
  const bus = sessionBus(raw, epoch, { session: "s", cursor: 1 }, () => 100, e => written.push(e));
  const header = { home: epoch.home, boot: epoch.boot, node: "perception", inst: "i", seq: 1, stamp: 50 };
  bus.didReceive!({ topic: "/perception/scene", key: "k", header, body } as unknown as Envelope<"/perception/scene">, "world");
  return written;
}

it("/perception/scene 전달 기록에 그 장면 답의 관계(종류 낱말)를 싣는다: 장면 답과 가까이 본 답", () => {
  expect(deliver({ kind: "scene", frame_id: "f1", observed_ms: 40, scene })[0]).toMatchObject({ scene_kind: "scene", frame_id: "f1", relations });
  expect(deliver({ kind: "closer_scene", look: "l1", frame_id: "f2", observed_ms: 45, scene, at: { view: null, width: 1, height: 1, crop: [0, 0, 1, 1] } })[0])
    .toMatchObject({ scene_kind: "closer_scene", relations });
  expect(deliver({ kind: "missing", frame_id: "f3", observed_ms: 47, missing: "timeout" })[0]).not.toHaveProperty("relations");
});

it("/userfsm/happened 전달 기록: 받은 판단에 고른 Trigger·근거·FSM이 한 일·판단 뒤 상태와 사진의 녹화 자리를 싣는다", () => {
  const judgment = { observed_ms: 40, trigger: "left seat", evidence: { class: "person", attribute: "place", to: "not_visible" }, rejected: [],
    happened: [{ t: 40, kind: "timer_start", trigger: "left seat" }], state: "drinking ongoing", timer_end_ms: 45 };
  const written: NodeDelivery[] = [];
  const raw = { publish: () => {}, subscribe: () => () => {}, close: async () => {} } as unknown as Bus;
  const bus = sessionBus(raw, epoch, { session: "s", cursor: 1 }, () => 100, e => written.push(e), (at) => ({ ref: "sha256:clip", offsetMs: at - 10 }));
  const header = { home: epoch.home, boot: epoch.boot, node: "userfsm", inst: "i", seq: 1, stamp: 50 };
  for (const to of ["recorder", "act"] as const) bus.didReceive!({ topic: "/userfsm/happened", key: "", header, body: judgment } as unknown as Envelope<"/userfsm/happened">, to);
  // 받는 노드마다 같은 판단이다(Node Bus는 받은 노드를 보이고, 화면 카드는 마지막 판단만 읽는다)
  expect(written.map((w) => w.to)).toEqual(["recorder", "act"]);
  for (const w of written) expect(w).toMatchObject({ from: "userfsm", topic: "/userfsm/happened", observed_ms: 40, message: "left seat",
    recording: { ref: "sha256:clip", offsetMs: 30 },
    userfsm: { trigger: "left seat", evidence: judgment.evidence, happened: judgment.happened, state: "drinking ongoing", timer_end_ms: 45 } });
});

it("/userfsm/happened 전달 기록: 켜진 활동(activities)도 싣는다", () => {
  const judgment = { observed_ms: 40, trigger: "left seat", evidence: { class: "person", attribute: "place", to: "not_visible" }, rejected: [],
    happened: [{ t: 40, kind: "timer_start", trigger: "left seat" }], state: "watching_tv ongoing", timer_end_ms: 45,
    activities: { drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" } };
  const written: NodeDelivery[] = [];
  const raw = { publish: () => {}, subscribe: () => () => {}, close: async () => {} } as unknown as Bus;
  const bus = sessionBus(raw, epoch, { session: "s", cursor: 1 }, () => 100, e => written.push(e), (at) => ({ ref: "sha256:clip", offsetMs: at - 10 }));
  const header = { home: epoch.home, boot: epoch.boot, node: "userfsm", inst: "i", seq: 1, stamp: 50 };
  bus.didReceive!({ topic: "/userfsm/happened", key: "", header, body: judgment } as unknown as Envelope<"/userfsm/happened">, "recorder");
  expect(written[0]).toMatchObject({ userfsm: { activities: { drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" } } });
});
