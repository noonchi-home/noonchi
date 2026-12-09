import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { makeHome } from "./helpers/home.js";

it("opens an installed take, its own clock and seekable film on the normal hub without an active learning session", async () => {
  const runtime = mkdtempSync(join(tmpdir(), "noonchi-replays-"));
  const dir = join(runtime, "replays", "09-7");
  mkdirSync(dir, { recursive: true });
  const meta = {id:"09-7", title:"09-7", home:"mokryeon_180b", film:"1".repeat(64)};
  const snapshot = {session:"recorded", seq:0};
  const file = (name:string, value: unknown) => writeFileSync(join(dir,name), JSON.stringify(value));
  file("take.json", meta);
  file("latest.json", snapshot);
  file("snapshot-0.json", snapshot);
  file("bus.json", {events:[{id:1},{id:3}],trace:[{id:2}]});
  file("start.json", {start:{position:[1,2]}});
  file("camera-track.json", {track:{points:[]}});
  writeFileSync(join(dir,"video.mp4"), "camera-01234567");
  const {hub, policy} = makeHome();
  const app = createApp({hub, policy, sceneRuntimeDir: runtime, log: () => {}});
  try {
    const {url} = await app.listen(0,"127.0.0.1");
    const base = url+"/api/replays/09-7/api";
    expect((await fetch(base+"/surface/"+meta.film)).status).toBe(404);
    file("surface.json",{version:1,film:meta.film,times:[0]});
    expect(await (await fetch(base+"/surface/"+meta.film)).json()).toMatchObject({film:meta.film,times:[0]});
    expect((await fetch(base+"/surface/"+"2".repeat(64))).status).toBe(404);
    // Object shapes detected on the film, drawn over the Vision film.
    expect((await fetch(base+"/manual-learning/seen/"+meta.film)).status).toBe(404);
    file("seen.json",{version:1,film:meta.film,stepMs:100,frame:{width:960,height:540},frames:[[]]});
    expect(await (await fetch(base+"/manual-learning/seen/"+meta.film)).json()).toMatchObject({film:meta.film,stepMs:100,frames:[[]]});
    expect((await fetch(base+"/manual-learning/seen/"+"2".repeat(64))).status).toBe(404);
    // Points followed on the film, drawn over the Vision film.
    expect((await fetch(base+"/manual-learning/points/"+meta.film)).status).toBe(404);
    file("points.json",{version:1,film:meta.film,stepMs:100,frame:{width:320,height:180},frames:[[1,10,20]],turnDeg:[0]});
    expect(await (await fetch(base+"/manual-learning/points/"+meta.film)).json()).toMatchObject({film:meta.film,stepMs:100,frames:[[1,10,20]],turnDeg:[0]});
    expect((await fetch(base+"/manual-learning/points/"+"2".repeat(64))).status).toBe(404);
    expect(await (await fetch(url+"/api/replays")).json()).toEqual({replays:[meta]});
    expect(await (await fetch(base+"/manual-learning?seq=0")).json()).toEqual(snapshot);
    expect(await (await fetch(base+"/manual-learning/bus?afterId=1&limit=1&traceAfterId=0")).json()).toEqual({events:[{id:3}],trace:[{id:2}]});
    const clip = await fetch(base+"/manual-learning/video/"+meta.film+".mp4",{headers:{range:"bytes=7-9"}});
    expect(clip.status).toBe(206);
    expect(await clip.text()).toBe("012");
    expect((await fetch(base+"/manual-learning/video/"+"2".repeat(64)+".mp4")).status).toBe(404);
    expect((await fetch(base+"/manual-learning?seq=1")).status).toBe(404);
    expect((await fetch(url+"/api/manual-learning")).status).toBe(404);
    expect((await fetch(base+"/manual-learning/reflect",{method:"POST"})).ok).toBe(false);
  } finally {
    await app.close();
    rmSync(runtime,{recursive:true,force:true});
  }
});

it("opens the recomputed FSM without changing the original pinned replay", async () => {
  const runtime = mkdtempSync(join(tmpdir(), "noonchi-learned-replay-"));
  const { hub, policy } = makeHome();
  const app = createApp({ hub, policy, sceneRuntimeDir: runtime, log: () => {} });
  const film = "1".repeat(64);
  const original = { id: "09-7", title: "09-7", home: "mokryeon_180b", film };
  const recomputed = { original: original.id, version: 3, day: 3, learnedAtMs: 1796289257654, drinkingTimerSec: 30 };
  const rerun = { ...original, id: "09-7-learned", title: "09-7 · 학습 V3 · 30초", recomputed };
  const status = { version: 3, day: 3, fsm: { states: [{ id: "drinking ongoing", timerSec: 30, next: [] }] } };
  const migrated = {
    ...rerun, id: "09-7-learned-timer", title: "09-7 · 학습 V3 · 컵 30초 · TV 대기 2초",
    recomputed: { ...recomputed, activeVersion: 4, migration: "tv_vacancy_timer", migrationAtMs: 1796621200000, tvVacancyTimerSec: 2 },
  };
  const active = {
    ...status, version: 4, migration: "tv_vacancy_timer", atMs: 1796621200000,
    fsm: { states: [...status.fsm.states, { id: "watching_tv done", timerSec: 2, timerEvidence: "tv_viewing_area", next: [] }] },
  };
  try {
    for (const take of [original, rerun, migrated]) {
      const dir = join(runtime, "replays", take.id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "take.json"), JSON.stringify(take));
      if (take === rerun) writeFileSync(join(dir, "userfsm.json"), JSON.stringify(status));
      if (take === migrated) writeFileSync(join(dir, "userfsm.json"), JSON.stringify(active));
    }
    const { url } = await app.listen(0, "127.0.0.1");
    expect(await (await fetch(url + "/api/replays")).json()).toEqual({ replays: [original, rerun, migrated] });
    expect(await (await fetch(url + "/api/replays/09-7-learned/api/userfsm")).json()).toEqual(status);
    expect(await (await fetch(url + "/api/replays/09-7-learned-timer/api/userfsm")).json()).toEqual(active);
    expect((await fetch(url + "/api/replays/09-7/api/userfsm")).status).toBe(404);
  } finally {
    await app.close();
    rmSync(runtime, { recursive: true, force: true });
  }
});
