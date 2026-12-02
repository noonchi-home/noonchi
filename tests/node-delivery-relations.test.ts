import { expect, it } from "vitest";
import type { Bus, Envelope } from "../src/bus/index.js";
import type { NodeDelivery } from "../src/contract/node-delivery.js";
import type { SceneObservation } from "../src/contract/observe.js";
import { sessionBus } from "../src/server/home/node-deliveries.js";

const epoch = { home: "house#1", boot: "one" };
const relations = [{ subject: "person", relation: "mouth_on", object: "cup", place: "dining_table" },
  { subject: "cup", relation: "placed_on", object: "dining_table", place: "dining_table" }];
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
