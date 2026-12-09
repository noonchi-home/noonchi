import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { footageCheckpointPath, readFootageCoverage, readFootageResults, readFootageSettings, readFootageTimeline, runFootageBatches } from "../scripts/footage-batches.js";
import { FileLockError } from "../src/shared/file-lock.js";

function sevenFrames(temp: string) {
  const file = join(temp, "seven.mkv");
  execFileSync("ffmpeg", [
    "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=32x24:r=10",
    "-vf", "setpts='if(lt(N,3),N,2*N-2)'", "-frames:v", "7",
    "-fps_mode", "vfr", "-threads", "1", "-c:v", "ffv1", file,
  ], { windowsHide: true });
  return file;
}

it("resumes only unaccepted ordinals, including identical frames at VFR timestamps", async () => {
  const temp = mkdtempSync(join(tmpdir(), "footage-vfr-"));
  try {
    const file = sevenFrames(temp);
    const options = { file, output: join(temp, "output"), profile: "test/1", sourceRef: "source/1", batchSize: 2, overlap: 1 };
    const attempts: number[][] = [];
    await expect(runFootageBatches({ ...options, analyze: async (block, previous) => {
      attempts.push(block.frames.map(f => f.index));
      if (block.first === 0) {
        expect(previous).toBeUndefined();
        await expect(runFootageBatches({ ...options, analyze: async () => ({unexpected: true}) })).rejects.toThrow(FileLockError);
        return { acceptedThrough: block.last };
      }
      expect(previous).toEqual({ acceptedThrough: 1 });
      throw Error("provider interrupted");
    } })).rejects.toThrow("provider interrupted");
    expect(attempts).toEqual([[0, 1], [1, 2, 3]]);
    expect(readFootageCoverage(options.output)).toMatchObject({ frames: 7, covered: 2, blocks: 1, complete: false });
    expect(readFootageSettings(options.output)).toEqual({ batchSize: 2, overlap: 1, width: 480 });
    const invalid = async () => ({});
    await expect(runFootageBatches({ ...options, analyze: invalid })).rejects.toThrow(/no analysis result/i);
    await expect(runFootageBatches({ ...options, profile: "other", analyze: invalid })).rejects.toThrow(/differs/i);
    expect([...readFootageResults(options.output)]).toEqual([{ first: 0, last: 1, result: { acceptedThrough: 1 } }]);
    const windows: number[][] = [];
    const state = await runFootageBatches({ ...options, analyze: async (block, previous) => {
      windows.push(block.frames.map(f => f.index));
      expect(previous).toEqual({ acceptedThrough: block.first - 1 });
      expect(block.frames.every(f => f.width === 32 && f.height === 24 && f.jpeg.equals(block.frames[0].jpeg))).toBe(true);
      return { acceptedThrough: block.last };
    } });
    expect(windows).toEqual([[1, 2, 3], [3, 4, 5], [5, 6]]);
    expect(state).toMatchObject({ frames: 7, covered: 7, blocks: 4, complete: true, sourceRef: "source/1" });
    expect([...readFootageTimeline(options.output)].map(f => f.ptsMs)).toEqual([0, 100, 200, 400, 600, 800, 1000]);
    expect([...readFootageResults(options.output)].map(({first, last}) => [first, last])).toEqual([[0, 1], [2, 3], [4, 5], [6, 6]]);
    expect(await runFootageBatches({ ...options, analyze: invalid })).toEqual(state);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 30_000);

it("releases its writer lock after a process dies inside the next analysis call", async () => {
  const temp = mkdtempSync(join(tmpdir(), "footage-crash-"));
  try {
    const options = { file: sevenFrames(temp), output: join(temp, "checkpoints"), profile: "crash-test", batchSize: 3, overlap: 2 };
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { runFootageBatches } from "./scripts/footage-batches.ts";
      await runFootageBatches({
        ...JSON.parse(process.argv[1]),
        analyze: async block => {
          if (block.first === 3) process.exit(91);
          return { acceptedThrough: block.last };
        },
      });
    `, JSON.stringify(options)], { encoding: "utf8", timeout: 15_000, windowsHide: true });
    expect(child.status, child.error?.message ?? child.stderr).toBe(91);
    appendFileSync(footageCheckpointPath(options.output), '{"kind":"block","incomplete');
    expect(readFootageCoverage(options.output)).toMatchObject({ covered: 3, complete: false });
    const ranges: number[][] = [];
    const state = await runFootageBatches({ ...options, analyze: async ({ first, last }, previous) => {
      expect(previous).toEqual({ acceptedThrough: first - 1 });
      ranges.push([first, last]);
      return { acceptedThrough: last };
    } });
    expect(ranges).toEqual([[3, 5], [6, 6]]);
    expect(state).toMatchObject({ covered: 7, frames: 7, complete: true });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 30_000);
