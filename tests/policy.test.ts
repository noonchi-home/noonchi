import { describe, expect, it } from "vitest";
import { POLICY_CLOSED, Policy } from "../src/agent/policy.js";
import { MemoryHub } from "../src/devices/hub/memory.js";
import type { DeviceSpec } from "../src/contract/devices.js";
import { describeDevice } from "../src/devices/mapping.js";

const POWER = { power: ["off", "on"] };

function spec(id: string, label: string, twinType: string, twinAttrs: Record<string, unknown[]>): DeviceSpec {
  return { id, label, room: "r", roomLabel: "방", twinType, twinAttrs, ...describeDevice(twinType, twinAttrs)! };
}

const tv = spec("tv_living", "거실 TV", "tv", POWER);
const light = spec("light_living", "거실 천장등", "ceiling_light", POWER);
const lock = spec("door_main", "현관문", "door_main", { door: ["closed", "open"], lock: ["locked", "unlocked"] });
const cooktop = spec("induction_1", "인덕션", "induction_counter", POWER);
const microwave = spec("microwave_1", "전자레인지", "microwave", POWER);
const DEVICES = [tv, light, lock, cooktop, microwave];

function setup() {
  return { policy: new Policy(), hub: new MemoryHub(DEVICES) };
}

describe("guard", () => {
  it("명령은 묻지 않고 바로 실행한다(현관 잠금 풀기·인덕션 켜기·전자레인지 켜기 포함)", async () => {
    const { policy, hub } = setup();
    for (const [id, cmd, attr, value] of [
      ["tv_living", { type: "on" }, "power", "on"],
      ["door_main", { type: "unlock" }, "lock", "unlocked"],
      ["induction_1", { type: "on" }, "power", "on"],
      ["microwave_1", { type: "on" }, "power", "on"],
    ] as const) {
      const r = await policy.guard(hub, id, cmd);
      expect(r.ok, id).toBe(true);
      expect(hub.get(id)!.twin[attr], id).toBe(value);
    }
  });

  it("실행할 수 없는 명령은 오류", async () => {
    const { policy, hub } = setup();
    const r = await policy.guard(hub, "induction_1", { type: "level", percent: 50 });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/지원하지 않는/);
    expect(hub.get("induction_1")!.twin.power).toBe("off");
  });

  it("없는 기기", async () => {
    const { policy, hub } = setup();
    const r = await policy.guard(hub, "ghost", { type: "on" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/찾을 수 없습니다/);
  });

  it("닫은 뒤(집을 닫는 중)에는 실행하지 않는다", async () => {
    const { policy, hub } = setup();
    policy.close();
    const r = await policy.guard(hub, "tv_living", { type: "on" });
    expect(r).toMatchObject({ ok: false, error: POLICY_CLOSED });
    expect(hub.get("tv_living")!.twin.power).toBe("off");
  });
});
