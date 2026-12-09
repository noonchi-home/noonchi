import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LivePoints, grayOf, sampleSize, type LivePointsDeps } from "../../src/dashboard/LivePoints";

const readout = (root: HTMLElement) => root.querySelector("[data-points-readout]")?.textContent ?? null;
const picture = () => ({ width: 1280, height: 720 }) as HTMLCanvasElement;
const eye = (yaw_deg: number, pitch_deg: number) => ({ position: [1, 2] as [number, number], height_m: 1.4, yaw_deg, pitch_deg, tracking: "ok" as const, at: "2026-12-09T00:00:00.000Z" });

/** A tracker whose answers the test gives one at a time. */
function tracker() {
  const asked: { gray: Uint8Array; width: number; height: number; answer: (points: { x: number; y: number }[]) => void }[] = [];
  const deps: LivePointsDeps = {
    read: (_picture, size) => new Uint8Array(size.width * size.height),
    tracker: () => ({
      step: (gray, width, height) => new Promise(answer => { asked.push({ gray, width, height, answer }); }),
      close: vi.fn(),
    }),
  };
  return { asked, deps };
}

let rect: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 360, height: 202.5 }));
});
afterEach(() => {
  rect.mockRestore();
  vi.useRealTimers();
});

it("reads the picture small: 320 wide, the same shape, an even height", () => {
  expect(sampleSize({ width: 1280, height: 720 })).toEqual({ width: 320, height: 180 });
  expect(sampleSize({ width: 780, height: 439 })).toEqual({ width: 320, height: 180 });
  expect(sampleSize({ width: 480, height: 640 })).toEqual({ width: 320, height: 426 });
  expect(sampleSize({ width: 0, height: 720 })).toBeNull();
});

it("turns colour pixels to brightness", () => {
  expect([...grayOf(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255]))]).toEqual([255, 0, 76, 149]);
});

it("follows points on the live picture ten times a second and shows how many with the phone's WebXR pose", async () => {
  const { asked, deps } = tracker();
  const view = render(<LivePoints picture={picture} eye={eye(212.4, -9.6)} deps={deps}/>);
  expect(readout(view.container)).toBeNull();
  await act(async () => { vi.advanceTimersByTime(100); });
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ width: 320, height: 180 });
  expect(asked[0]!.gray).toHaveLength(320 * 180);
  // The next picture waits until the last one is answered.
  await act(async () => { vi.advanceTimersByTime(300); });
  expect(asked).toHaveLength(1);
  expect(readout(view.container)).toBeNull();
  await act(async () => { asked[0]!.answer([{ x: 10, y: 20 }, { x: 100, y: 50 }, { x: 300, y: 170 }]); });
  expect(readout(view.container)).toBe("특징점 3 · WebXR 방향 212° · 기울기 −10°");
  expect(view.container.querySelector("canvas[data-points]")).not.toBeNull();
  await act(async () => { vi.advanceTimersByTime(100); });
  expect(asked).toHaveLength(2);
  // The pose is the phone's latest, also between two pictures.
  view.rerender(<LivePoints picture={picture} eye={eye(-0.4, 0.2)} deps={deps}/>);
  expect(readout(view.container)).toBe("특징점 3 · WebXR 방향 0° · 기울기 0°");
});

it("shows only how many points there are while the phone's place in the home is not known", async () => {
  const { asked, deps } = tracker();
  const view = render(<LivePoints picture={picture} eye={null} deps={deps}/>);
  await act(async () => { vi.advanceTimersByTime(100); });
  await act(async () => { asked[0]!.answer([{ x: 10, y: 20 }]); });
  expect(readout(view.container)).toBe("특징점 1");
});

it("waits while there is no picture, starts over when the picture changes shape and stops with the pane", async () => {
  const { asked, deps } = tracker();
  const made = vi.spyOn(deps, "tracker");
  let shown: HTMLCanvasElement | null = null;
  const view = render(<LivePoints picture={() => shown} eye={null} deps={deps}/>);
  await act(async () => { vi.advanceTimersByTime(300); });
  expect(asked).toHaveLength(0);
  shown = picture();
  await act(async () => { vi.advanceTimersByTime(100); });
  await act(async () => { asked[0]!.answer([{ x: 10, y: 20 }]); });
  shown = { width: 480, height: 640 } as HTMLCanvasElement;
  await act(async () => { vi.advanceTimersByTime(100); });
  expect(asked[1]).toMatchObject({ width: 320, height: 426 });
  const closed = made.mock.results[0]!.value.close;
  view.unmount();
  expect(closed).toHaveBeenCalled();
  await act(async () => { vi.advanceTimersByTime(300); });
  expect(asked).toHaveLength(2);
});
