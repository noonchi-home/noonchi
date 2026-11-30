import { type Body, type BusNode, type Clock, type Outbox } from "../../bus/index.js";
import type { DeviceRunner } from "../../act/index.js";
import type { ToolResult } from "../../agent/index.js";
import type { PowerStamp } from "../../contract/devices.js";

type PowerTool = "turn_on" | "turn_off";
type Call = { device: string; tool: PowerTool; until: number; live: () => boolean; finish: (r: ToolResult) => void };
type Reply = Body<"/device/result">;
const UNKNOWN = { ok: false, unverified: true as const, error: "TV 명령의 결과를 확인하지 못했어요." };
const EXPIRED = { ok: false, error: "TV 명령 기한이 지났어요." };

export class TvPowerWire {
  private readonly pending = new Map<string, Call>();
  private readonly completed = new Map<string, { until: number; reply: Reply }>();

  constructor(private readonly clock: Clock, private readonly actOut: () => Outbox | undefined) {}

  request(device: string, tool: PowerTool, id: string, live: () => boolean): Promise<ToolResult> {
    const out = this.actOut();
    if (!out || !live() || this.pending.has(id)) return Promise.resolve(UNKNOWN);
    const until = this.clock.now() + 12_000;
    return new Promise(resolve => {
      const finish = (r: ToolResult) => { cancel(); this.pending.delete(id); resolve(r); };
      const cancel = this.clock.after(until - this.clock.now(), () => finish(UNKNOWN));
      this.pending.set(id, { device, tool, until, live, finish });
      if (!out.push("/device/command", { command_id: id, deadline_ms: until, device_id: device, tool })) finish(UNKNOWN);
    });
  }

  listenAct(node: BusNode): void {
    node.on("/device/result", r => {
      const call = this.pending.get(r.command_id);
      if (!call || r.device_id !== call.device || r.tool !== call.tool) return;
      if (r.status === "done" && (r.power === "on" || r.power === "off"))
        call.finish({ ok: true, state: { power: r.power }, ...(r.disposition === "already_set" ? {data: "already_set"} : {}) });
      else if (r.status === "failed") call.finish({ ok: false, error: typeof r.error === "string" ? r.error : "TV 명령에 실패했어요." });
      else if (r.status === "unknown" && r.disposition === "recording_received") call.finish({ ...UNKNOWN, data: "recording_received" });
      else call.finish(r.status === "expired" ? EXPIRED : UNKNOWN);
    });
  }

  listenDevices(node: BusNode, out: Outbox, runner: Pick<DeviceRunner, "run"> | null, stamp: (device: string) => PowerStamp | undefined): void {
    node.on("/device/command", async (c, ctx) => {
      if (ctx.e.header.node !== "act" || typeof c.device_id !== "string" || (c.tool !== "turn_on" && c.tool !== "turn_off")) return;
      const now = this.clock.now();
      for (const [id, value] of this.completed) if (now >= value.until) this.completed.delete(id);
      const previous = this.completed.get(c.command_id);
      if (previous) {
        if (previous.reply.device_id === c.device_id && previous.reply.tool === c.tool) out.push("/device/result", previous.reply);
        return;
      }
      const call = this.pending.get(c.command_id);
      const live = () => !!call && call === this.pending.get(c.command_id) && call.device === c.device_id && call.tool === c.tool &&
        call.until === c.deadline_ms && this.clock.now() < call.until && !ctx.signal.aborted && call.live();
      const expected = c.tool === "turn_off" ? "off" : "on";
      const before = stamp(c.device_id);
      let status: Reply["status"] = "unknown", error: string | undefined, disposition = "not_sent";
      if (c.deadline_ms <= now) status = "expired";
      else if (!live() || !before) status = "failed";
      else if (!runner) disposition = "recording_received";
      else if (before.power === expected) { status = "done"; disposition = "already_set"; }
      else {
        try {
          disposition = "requested";
          const result = await runner.run(c.tool, c.device_id, {}, live, c.command_id);
          const actual = stamp(c.device_id);
          if (!result.ok) { status = result.unverified ? "unknown" : "failed"; error = result.error; }
          else if (!result.unverified && actual?.command_id === c.command_id && actual.power === expected) status = "done";
        } catch (err) { status = "failed"; error = err instanceof Error ? err.message : "TV 명령에 실패했어요."; }
      }
      const reply: Reply = { command_id: c.command_id, device_id: c.device_id, tool: c.tool, status, disposition,
        at_ms: this.clock.now(), ...(status === "done" ? { power: expected } : {}), ...(error ? { error } : {}) };
      this.completed.set(c.command_id, { until: c.deadline_ms, reply });
      out.push("/device/result", reply);
    });
  }

  close(): void {
    for (const call of this.pending.values()) call.finish(UNKNOWN);
    this.completed.clear();
  }
}
