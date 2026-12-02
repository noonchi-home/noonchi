// 폰 보정 화면의 실시간 트윈(CalibrateTwin): /events의 맞춘 눈을 트윈 엔진에 그대로 넣고(추정 눈이면 null),
// 카메라는 눈 자리(1m 칸 반올림) 둘레 5m 네모를 담는다. 눈이 없으면 그림 전체.
import { act, render } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BAKE_VIEWS, planToPixel, type MapCamera } from "../src/twin";
import { CalibrateTwin } from "../src/setup/CalibrateTwin";

const engine = { setEye: vi.fn() };
let onMessage: ((m: unknown) => void) | null = null;
let views: MapCamera[] = [];

vi.mock("../src/lib/use-events", () => ({ useEvents: (h: (m: unknown) => void) => { onMessage = h; } }));
vi.mock("../src/twin", async (load) => {
  const real = await load<typeof import("../src/twin")>();
  return {
    ...real,
    useLayoutBox: () => ({ width: 800, height: 450 }),
    Twin3D: ({ view, onEngine }: { view: MapCamera; onEngine?: (e: unknown) => void }) => {
      views.push(view);
      useEffect(() => { onEngine?.(engine); }, [onEngine]);
      return null;
    },
  };
});

const HOME = "mokryeon_180b";
const eye = (over: Record<string, unknown> = {}) => ({
  type: "eye", eye: { position: [10.2, 3.1], height_m: 1.2, yaw_deg: 120, pitch_deg: -10, estimated: false, tracking: "normal", ...over },
});

beforeEach(() => { engine.setEye.mockClear(); views = []; onMessage = null; });

describe("폰 보정 실시간 트윈", () => {
  it("맞춘 눈은 엔진에 그대로 넣고, 추정 눈이면 지운다", () => {
    render(<CalibrateTwin home={HOME} />);
    const aligned = eye();
    act(() => { onMessage!(aligned); });
    expect(engine.setEye).toHaveBeenLastCalledWith(aligned.eye);
    act(() => { onMessage!(eye({ estimated: true })); });
    expect(engine.setEye).toHaveBeenLastCalledWith(null);
  });

  it("카메라: 눈이 없으면 그림 전체, 눈이 오면 1m 칸으로 반올림한 눈 자리 둘레 5m를 담는다", () => {
    const v = BAKE_VIEWS[HOME]!;
    render(<CalibrateTwin home={HOME} />);
    expect(views.at(-1)).toEqual({ cx: v.width / 2, cy: v.height / 2, scale: Math.min(800 / v.width, 450 / v.height) });
    act(() => { onMessage!(eye()); });
    const [u, w] = planToPixel(v, [10, 3]);
    const side = 5 * (v.width / v.orthoScale);
    expect(views.at(-1)).toEqual({ cx: u, cy: w, scale: 450 / side });
  });
});
