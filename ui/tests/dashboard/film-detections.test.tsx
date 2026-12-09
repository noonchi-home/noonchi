import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManualFilm } from "../../src/dashboard/ManualSessionPane";
import type { SessionController } from "../../src/dashboard/ManualSessionPane";

const film = "4".repeat(64);
const shape = (label: string, at: [number,number,number,number]) => ({label, score:.9, mask:{at, cols:1, rows:1, bits:"gA=="}});
const seen = {version:1, film, stepMs:100, frame:{width:960,height:540},
  frames:[[shape("person",[100,100,200,300])],[shape("person",[100,100,200,300])],[shape("cup",[500,300,60,60])]]};
const session = (seconds: number) => ({
  latest:null, playing:false, seekKey:null,
  point:{key:"p", playback:{url:`/api/manual-learning/video/${film}.mp4`, seconds}},
}) as unknown as SessionController;
const labels = (root: HTMLElement) => [...root.querySelectorAll("[data-detection-label]")].map(tag => tag.textContent);

let rect: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  rect = vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockReturnValue(DOMRect.fromRect({width:360,height:202.5}));
});
afterEach(() => {
  rect.mockRestore();
  vi.unstubAllGlobals();
  history.replaceState(null,"","/");
});

it("draws the shapes detected on a saved replay's film over the Vision film, following the film time", async () => {
  history.replaceState(null,"","/?replay=04-8&film=" + film);
  const fetched = vi.fn(async (path: string) => path === `/api/replays/04-8/api/manual-learning/seen/${film}`
    ? Response.json(seen) : new Response(null,{status:404}));
  vi.stubGlobal("fetch",fetched);
  const view = render(<ManualFilm session={session(0)} showCommand={false}/>);
  const video = view.container.querySelector("video")!;
  await waitFor(() => expect(labels(view.container)).toEqual(["사람"]));
  expect(view.container.querySelector("canvas[data-masks]")).not.toBeNull();
  video.currentTime = .2;
  act(() => { video.dispatchEvent(new Event("timeupdate")); });
  expect(labels(view.container)).toEqual(["컵"]);
  // Past the last detected frame nothing is drawn.
  video.currentTime = 5;
  act(() => { video.dispatchEvent(new Event("seeked")); });
  expect(labels(view.container)).toEqual([]);
});

it("draws nothing on a film without detections and asks for none outside a saved replay", async () => {
  const fetched = vi.fn(async () => new Response(null,{status:404}));
  vi.stubGlobal("fetch",fetched);
  const live = render(<ManualFilm session={session(0)} showCommand={false}/>);
  expect(fetched).not.toHaveBeenCalled();
  expect(live.container.querySelector("canvas[data-masks]")).toBeNull();
  live.unmount();
  history.replaceState(null,"","/?replay=08-6&film=" + film);
  const view = render(<ManualFilm session={session(0)} showCommand={false}/>);
  await waitFor(() => expect(fetched.mock.calls.map(call => (call as unknown[])[0])).toContain(`/api/replays/08-6/api/manual-learning/seen/${film}`));
  expect(labels(view.container)).toEqual([]);
  expect(view.container.querySelector("canvas[data-masks]")).toBeNull();
});
