import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runFootageBatches } from "../scripts/footage-batches.js";
import { ProductionSceneCache } from "../scripts/production-scene-cache.js";

const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");

it("attributes a remote operation only after the same viewer, physical TV and source photos agree", async () => {
  const work = mkdtempSync(join(tmpdir(), "pictured-remote-"));
  try {
    const movie = join(work, "source.mkv");
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x32:r=10",
      "-frames:v", "3", "-c:v", "ffv1", "-threads", "1", movie], { windowsHide: true });
    const source = sha(readFileSync(movie)), clip = source + ".mp4";
    const output = join(work, source), packets = join(output, "packets"), box = [3, 2, 12, 8];
    mkdirSync(packets, { recursive: true });
    const photos: { index: number; offsetMs: number; sha: string }[] = [];
    await runFootageBatches({ file: movie, output, sourceRef: source, batchSize: 3, overlap: 0,
      profile: "production-scene-" + sha("fixture"), analyze: async ({frames}) => ({
        packets: frames.map(f => {
          const jpegSha = sha(f.jpeg);
          photos.push({index: f.index, offsetMs: f.ptsMs, sha: jpegSha});
          const body = JSON.stringify({ offsetMs: f.ptsMs, firstOffsetMs: 0,
            detection: {detections: [{label:"person",score:1,box:[0,0,2,2]}, {label:"tv",score:1,box}]},
            scene: {observations: [{object_id:"d2",state:f.index === 0 ? "screen_on" : "screen_off"}],
              household:{people:[{id:"d1",attention:"toward_tv"}],remote_off_tv:null}} });
          writeFileSync(join(packets, f.index + ".json"), body);
          writeFileSync(join(packets, f.index + ".jpg"), f.jpeg);
          return {index:f.index,offsetMs:f.ptsMs,jpegSha,dataSha:sha(body),width:f.width,height:f.height,scene:true};
        }),
      }) });
    const file = join(work, "panels.json"), remoteFile = join(work, "remote.json");
    const home = "home", device = "living-room-TV", profile = sha("remote-review");
    const records = photos.map(p => ({index:p.index,at:p.offsetMs,sha:p.sha,box,
      accepted:[{ref:"tv-photo"}],sameRegisteredHomePanel:device}));
    const report = {home, source, homeTvInventory:[device], registeredReferenceDevices:{"tv-photo":{device}},
      originalFrameChecks:photos.map(p=>({index:p.index,at:p.offsetMs,shot:0,matchesPhoneImage:true})), records};
    const request = {source,profile,shot:0,device,tvId:"d2",person:"d1",inputs:photos};
    const result = {reading:"viewer_operates_remote",aimedMs:photos[1]!.offsetMs,litMs:0,evidence:"Viewer aims at the lit panel."};
    function play(indices: number[], change = {}) {
      writeFileSync(remoteFile, JSON.stringify({source,profile,readings:[{request:{...request,...change},result}]}));
      const cache = new ProductionSceneCache(work, {file,home,remoteFile});
      cache.begin(clip);
      return indices.map(i => cache.match(clip, photos[i]!.offsetMs, photos[i]!.sha)?.scene?.household?.remote_off_tv).at(-1);
    }
    writeFileSync(file, JSON.stringify(report));
    expect(play([0,1,2])).toBe("d2");
    expect(play([0,2])).toBeNull();
    expect(play([0,1,2], {person:"d2"})).toBeNull();
    expect(play([0,1,2], {tvId:"d1"})).toBeNull();
    expect(play([0,1,2], {inputs:[{...photos[0],sha:sha("foreign photo")}, ...photos.slice(1)]})).toBeNull();
    writeFileSync(file, JSON.stringify({...report,records:records.slice(1)}));
    expect(play([0,1,2])).toBeNull();
  } finally {
    rmSync(work, { recursive:true, force:true });
  }
}, 30_000);
