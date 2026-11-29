import { expect, it } from "vitest";
import { filmSegment, START, type SessionPoint } from "../../src/dashboard/manual-timeline";

it("plays one continuous take and keeps the chosen take when another arrives", () => {
  const a = "ab".repeat(32);
  const b = "cd".repeat(32);
  const point = (segment: string, source: string, seconds: number): SessionPoint => ({
    ...START, key: segment + seconds, segment, playback: { url: "/api/manual-learning/video/" + source + ".mp4", seconds },
  });
  const first = [point("original", a, 0), point("original", a, 7)];
  const second = [point("again", a, 0), point("again", a, 4)];
  const third = [point("next", b, 0), point("next", b, 3)];
  const timeline = [START, ...first, ...second, ...third];
  expect(filmSegment(timeline, "latest")).toEqual(third);
  expect(filmSegment(timeline, a)).toEqual(second);
  expect(filmSegment(timeline, "latest", "original")).toEqual(first);
  expect(filmSegment(timeline, "missing")).toEqual([]);
});
