import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManualFilm } from "../../src/dashboard/ManualSessionPane";
import type { SessionController } from "../../src/dashboard/ManualSessionPane";

const film = "4".repeat(64);
const points = { version: 1, film, stepMs: 100, frame: { width: 320, height: 180 },
  frames: [[1, 10, 20, 2, 100, 50], [1, 20, 20, 2, 110, 50, 3, 200, 90], []] };
// The phone's WebXR pose recorded on the film clock (the camera track of that film).
const track = { ok: true, replay: { use: "yaw", walks: [] }, track: { version: 1, sha: film, home: "home", points: [
  { ms: 0, position: [1, 2], yaw_deg: 118.8, pitch_deg: -20.6, height_m: 1.5 },
  { ms: 200, position: [1, 2], yaw_deg: 358.8, pitch_deg: 4.4, height_m: 1.5 },
] } };
const session = (seconds: number) => ({
  latest: null, playing: false, seekKey: null,
  point: { key: "p", playback: { url: `/api/manual-learning/video/${film}.mp4`, seconds } },
}) as unknown as SessionController;
const readout = (root: HTMLElement) => root.querySelector("[data-points-readout]")?.textContent ?? null;
const answers = (replay: string, files: Record<string, unknown>) => vi.fn(async (path: string) => {
  const name = path.startsWith(`/api/replays/${replay}/api/`) ? path.slice(`/api/replays/${replay}/api/`.length) : "";
  return name in files ? Response.json(files[name]) : new Response(null, { status: 404 });
});

let rect: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 360, height: 202.5 }));
});
afterEach(() => {
  rect.mockRestore();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

it("shows the points followed on a saved replay's film over the Vision film, with how many and the phone's recorded WebXR pose", async () => {
  history.replaceState(null, "", "/?replay=04-8&film=" + film);
  vi.stubGlobal("fetch", answers("04-8", { [`manual-learning/points/${film}`]: points, [`phone/camera-track/${film}`]: track }));
  const view = render(<ManualFilm session={session(0)} showCommand={false}/>);
  const video = view.container.querySelector("video")!;
  await waitFor(() => expect(readout(view.container)).toBe("특징점 2 · WebXR 방향 119° · 기울기 −21°"));
  expect(view.container.querySelector("canvas[data-points]")).not.toBeNull();
  // Halfway to the next recorded pose the phone has turned the short way round (118.8° → 358.8° is 120° back, not 240° on).
  video.currentTime = .1;
  act(() => { video.dispatchEvent(new Event("timeupdate")); });
  expect(readout(view.container)).toBe("특징점 3 · WebXR 방향 59° · 기울기 −8°");
  // Past the last followed frame nothing is shown.
  video.currentTime = 5;
  act(() => { video.dispatchEvent(new Event("seeked")); });
  expect(readout(view.container)).toBeNull();
});

it("shows only how many points there are on a film whose phone pose was not recorded", async () => {
  history.replaceState(null, "", "/?replay=04-8&film=" + film);
  const fetched = answers("04-8", { [`manual-learning/points/${film}`]: points, [`phone/camera-track/${film}`]: { ok: true, track: null } });
  vi.stubGlobal("fetch", fetched);
  const view = render(<ManualFilm session={session(0)} showCommand={false}/>);
  await waitFor(() => expect(readout(view.container)).toBe("특징점 2"));
  await waitFor(() => expect(fetched.mock.calls.map(call => (call as unknown[])[0])).toContain(`/api/replays/04-8/api/phone/camera-track/${film}`));
  expect(readout(view.container)).toBe("특징점 2");
});

it("shows no points on a film without a points file and asks for none outside a saved replay", async () => {
  const fetched = vi.fn(async () => new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetched);
  const live = render(<ManualFilm session={session(0)} showCommand={false}/>);
  expect(fetched).not.toHaveBeenCalled();
  expect(live.container.querySelector("canvas[data-points]")).toBeNull();
  live.unmount();
  history.replaceState(null, "", "/?replay=08-6&film=" + film);
  const view = render(<ManualFilm session={session(0)} showCommand={false}/>);
  await waitFor(() => expect(fetched.mock.calls.map(call => (call as unknown[])[0])).toContain(`/api/replays/08-6/api/manual-learning/points/${film}`));
  expect(readout(view.container)).toBeNull();
  expect(view.container.querySelector("canvas[data-points]")).toBeNull();
});
