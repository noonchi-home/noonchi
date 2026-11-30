import { expect, it } from "vitest";
import { archiveFrameAt, filmSegment, START, type SessionPoint } from "../../src/dashboard/manual-timeline";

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

it("uses every requested source time and reveals only journal entries that have already arrived", () => {
  const at = (seq:number,seconds:number):SessionPoint => ({key:"entry-"+seq,seq,atMs:1000+seconds*1000,
    segment:"one-pass",playbackCaptureMs:1000+seconds*1000,playback:{url:"one.mp4",seconds}});
  const points=[at(7,2.888),at(8,5.2)];
  expect(archiveFrameAt(points,0).point).toMatchObject({seq:6,archiveStartSeq:7,playback:{url:"one.mp4",seconds:0}});
  expect(archiveFrameAt(points,2888).point).toMatchObject({seq:7,playbackCaptureMs:3888});
  expect(archiveFrameAt(points,3321).point).toMatchObject({seq:7,playback:{seconds:3.321}});
  expect(archiveFrameAt(points,5903).point).toMatchObject({seq:8,segment:"one-pass",playback:{seconds:5.903}});
});
