import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import { MonitorMascot } from "../../src/dashboard/MonitorMascot";
import { archivedNodAge, phoneAcknowledgements } from "../../src/dashboard/phone-acknowledgements";

const sent: StoredNodeDelivery = {
  id: 1, event: "node_delivery", session: "resident", seq: 1, from: "phone", to: "recorder",
  topic: "/phone/command_sent", issued_ms: 100, received_ms: 105, message: "", status: "sent",
  task_id: "plan", step_id: "step",
};
const reply: StoredNodeDelivery = {
  ...sent, id: 2, to: "act", topic: "/phone/progress", status: "received", command_id: "button",
  received_ms: 205,
};
function point(delivery: StoredNodeDelivery, segment = "take") {
  return { key: String(delivery.id), seq: delivery.seq, atMs: delivery.received_ms, segment,
    playback: {url: "film.mp4", seconds: 2}, delivery };
}

it("nods once for a matching client response during its take", () => {
  const receipts = phoneAcknowledgements([point(sent), point({...reply, session: "other"}),
    point({...reply, step_id: "other"}), point({...reply, command_id: undefined}), point(reply),
    point({...reply, id: 3}), point({...reply, id: 4}, "other take")]);
  expect(receipts.map(r => r?.id)).toEqual([undefined, undefined, undefined, undefined, 2, 2, undefined]);
  expect(archivedNodAge(receipts[4], 1999)).toBeUndefined();
  expect(archivedNodAge(receipts[4], 2150)).toBe(150);
  expect(archivedNodAge(receipts[4], 2400)).toBeUndefined();
});

it("stays still on initial data and seeking, then nods on a new response", () => {
  const view = render(<MonitorMascot receipt={1} active />);
  const figure = () => view.container.querySelector(".monitor-mascot-figure")!;
  expect(figure()).not.toHaveClass("monitor-mascot-nod");
  view.rerender(<MonitorMascot receipt={2} />);
  view.rerender(<MonitorMascot receipt={2} active />);
  expect(figure()).not.toHaveClass("monitor-mascot-nod");
  view.rerender(<MonitorMascot receipt={3} active />);
  expect(figure()).toHaveClass("monitor-mascot-nod");
});
