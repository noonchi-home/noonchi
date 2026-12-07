// 영상 하나를 World State에 넣어 2초마다 트리거 판단용 키워드 글(판단 글, src/brain/keyword/text.ts)을 남긴다.
//   npx tsx scripts/keyword-video.ts --clip kw-water.mp4 [--start-at cup|tv|microwave|kitchen] [--every 2000] [--tail 6] [--out runtime/videos/<clip>.keywords.md]
// 사진 AI는 늘 키워드 실험 모드다(VLM_FACTS_ONLY=1): 사진 한 장의 장면그래프를 바로 답한다.
// 판단 글의 장소 칸은 사람·물건 모두 방이다(World State가 트윈으로 채움).
// 서버는 이 프로세스 안에서 띄운다: HUB=memory(가짜 허브라 실제 가전에 명령이 나가지 않는다), 집 한양목련, 새 임시 RUNTIME_DIR, BRAIN=1.
// 판단은 부르지 않는다: 판단 LLM 주소를 막힌 주소(OpenRouter)로 둬서 준비 안 됨으로 끝난다. 계획 AI도 열쇠를 주지 않는다.
// 실제 인식은 이 셸의 PERCEPTION_MODE와 VLM·YOLO 설정을 따른다.
// 영상은 공용 runtime/videos에서 읽고, 화면 없는 크롬의 폰 페이지(영상 모드)가 틀어 엔진 프레임으로 보낸다(scripts/video-check.ts와 같은 길).
// 변화 줄: 노드 통로의 /world/changes를 그룹 「localize」로 받는다(이 토픽을 받는 기존 그룹 brain·act·goal·recorder와 겹치지 않아 가로채지 않는다).
// 결과: <clip>.keywords.md(사람이 읽는 것)와 <clip>.keywords.jsonl(한 줄에 {"t": 한국 시각 ISO, "text": 키워드 글}, fsm 쪽 scripts/userfsm-replay.ts 입력 모양),
// <clip>.keywords.world.jsonl(2초마다의 World State와 들은 말: 판단 글 코드를 고친 뒤 사진 AI를 다시 부르지 않고 scripts/keyword-text-rebuild.ts로 다시 만든다).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openBus, type Bus } from "../src/bus/index.js";
import type { WorldChange, WorldView } from "../src/contract/world.js";
import { KeywordGraph } from "../src/brain/keyword/text.js";
import { startServer } from "../src/server/start.js";
import { chromePath, closeChrome, devtoolsPort, launchChrome, openPage, type Chrome } from "./twin3d/cdp.js";
import { phoneUrl, sendStartPose, waitLoaded } from "./video-check.js";
import type { DemoScene } from "./demo-start.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOME = "mokryeon_180b";
const SIZE: [number, number] = [844, 390];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CLICK_START = `(() => { const b = document.querySelector("button[data-phone-action='start-camera']"); if (!b || b.disabled) return false; b.click(); return true; })()`;
const VIDEO = `(() => { const v = document.querySelector("video[data-phone-video]"); const r = window.__noonchiVideo ?? null;
  return { t0: r?.t0 ?? null, time: v ? v.currentTime : null, ended: v ? v.ended : false, support: document.querySelector("[data-support]")?.textContent ?? null }; })()`;

function argsOf(argv: string[]) {
  const get = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const clip = get("--clip");
  if (!clip) throw new Error("쓰는 법: npx tsx scripts/keyword-video.ts --clip <영상.mp4> [--start-at cup|tv|microwave|kitchen] [--every 2000] [--tail 6] [--out <파일.md>]");
  return {
    clip, startAt: get("--start-at") as DemoScene | undefined, everyMs: Number(get("--every") ?? 2000), tailMs: Number(get("--tail") ?? 6) * 1000,
    out: get("--out") ?? join(ROOT, "runtime", "videos", `${clip.replace(/\.[^.]+$/, "")}.keywords.md`),
  };
}

/** 2초마다 남긴 한 줄: 영상 초, 시각, 판단 글, 그때 World State와 들은 말. */
export interface Row { sec: number; at: number; text: string; world?: WorldView; heard?: WorldChange[] }
const iso = (ms: number) => new Date(ms + 540 * 60_000).toISOString().replace("Z", "+09:00");

/** 사람이 읽는 md와 다시 돌리기 입력 jsonl(한 줄에 {"t": 한국 시각 ISO, "text": 키워드 글})을 쓰고 jsonl 경로를 돌려준다. */
export function writeRecords(out: string, title: string, rows: readonly Row[], tail: string[] = []): string {
  const md = [`# ${title}`, "",
    ...rows.flatMap((r, i) => (i > 0 && rows[i - 1]!.text === r.text ? [`- 영상 ${r.sec.toFixed(1)}초: 앞과 같음`] : [`## 영상 ${r.sec.toFixed(1)}초`, "```", r.text || "(빈 글)", "```"])),
    ...tail];
  writeFileSync(out, md.join("\n"));
  const jsonl = `${out.replace(/\.md$/, "")}.jsonl`;
  writeFileSync(jsonl, rows.map((r) => JSON.stringify({ t: iso(r.at), text: r.text })).join("\n") + "\n");
  return jsonl;
}

async function main(): Promise<number> {
  const a = argsOf(process.argv.slice(2));
  const runtimeDir = mkdtempSync(join(tmpdir(), "keyword-video-"));
  const logs: string[] = [];
  let bus: Bus | null = null;
  const srv = await startServer({
    env: {
      HUB: "memory", PORT: "0", HOST: "127.0.0.1", HOME_ID: HOME, RUNTIME_DIR: runtimeDir, PHONE_PORT: "0", PHONE_HOST: "127.0.0.1",
      PHONE_VIDEO_DIR: join(ROOT, "runtime", "videos"), BRAIN: "1", REFLECT_AT: "off",
      PERCEPTION_MODE: process.env.PERCEPTION_MODE, VLLM_API_KEY: process.env.VLLM_API_KEY,
      VLM_BASE_URL: process.env.VLM_BASE_URL, VLM_MODEL: process.env.VLM_MODEL, VLM_API_KEY: process.env.VLM_API_KEY, VLM_EXTRA_BODY: process.env.VLM_EXTRA_BODY,
      VLM_TIMEOUT_MS: process.env.VLM_TIMEOUT_MS,
      BRAIN_YOLO_PATH: process.env.BRAIN_YOLO_PATH, BRAIN_YOLO_PROVIDER: process.env.BRAIN_YOLO_PROVIDER, BRAIN_YOLO_THREADS: process.env.BRAIN_YOLO_THREADS,
      BRAIN_POSE_PATH: process.env.BRAIN_POSE_PATH, BRAIN_POSE_EVERY: process.env.BRAIN_POSE_EVERY,
      YOLO_BASE_URL: process.env.YOLO_BASE_URL, YOLO_MODEL: process.env.YOLO_MODEL, YOLO_POSE_MODEL: process.env.YOLO_POSE_MODEL,
      YOLO_API_KEY: process.env.YOLO_API_KEY, YOLO_TIMEOUT_MS: process.env.YOLO_TIMEOUT_MS,
      PAM_LLM_BASE_URL: "https://openrouter.ai/api/v1", OPENAI_API_KEY: "",
      VLM_FACTS_ONLY: "1",
    },
    log: (line) => { logs.push(line); if (logs.length > 300) logs.shift(); },
    openBus: async (env, o) => (bus = await openBus(env, o)),
  });
  // 변화 줄: 이 시점 뒤에 낸 /world/changes부터 받는다
  const changes: WorldChange[] = [];
  const sub = await bus!.subscribe("/world/changes", "localize", async (e) => { changes.push(...e.body.changes); return "ack"; });
  sub.start();
  let chrome: Chrome | null = null;
  try {
    if (srv.hubKind !== "memory") throw new Error(`허브가 ${srv.hubKind}로 떴어요. 실제 가전에 닿을 수 있어 멈춥니다.`);
    console.log(`[keyword-video] 허브 ${srv.hubKind} · 서버 ${srv.url}`);
    if (a.startAt) {
      const why = await sendStartPose(srv.url, a.startAt, HOME);
      if (why) throw new Error(why);
      console.log(`[keyword-video] 시작 위치 ${a.startAt}`);
    }
    chrome = launchChrome({ path: chromePath(), size: SIZE });
    const page = await openPage(await devtoolsPort(chrome), () => {});
    await page.send("Emulation.setDeviceMetricsOverride", { width: SIZE[0], height: SIZE[1], deviceScaleFactor: 1, mobile: true });
    const url = phoneUrl(new URL(srv.phoneUrls[0]!).origin, a.clip, []);
    await page.send("Page.navigate", { url });
    await waitLoaded(page, url, { what: "폰 페이지" });
    for (const end = Date.now() + 60_000; !(await page.evaluate(CLICK_START, 10_000).catch(() => false)); await sleep(250)) {
      if (Date.now() > end) throw new Error("60초 안에 「카메라 켜기」를 누를 수 없음");
    }
    type V = { t0: number | null; time: number | null; ended: boolean; support: string | null };
    let v = (await page.evaluate(VIDEO, 10_000)) as V;
    for (const end = Date.now() + 30_000; v.t0 === null; v = (await page.evaluate(VIDEO, 10_000)) as V) {
      if (Date.now() > end) throw new Error(`30초 안에 영상이 시작되지 않음(지원 줄 「${v.support ?? ""}」)`);
      await sleep(250);
    }
    console.log("[keyword-video] 재생 시작");
    const rows: Row[] = [];
    const graph = new KeywordGraph({ offsetMinutes: 540 });
    let endedAt: number | null = null;
    while (endedAt === null || Date.now() - endedAt < a.tailMs) {
      await sleep(a.everyMs);
      v = (await page.evaluate(VIDEO, 10_000)) as V;
      if (v.ended && endedAt === null) endedAt = Date.now();
      const w = await fetch(`${srv.url}/api/world`).then((r) => (r.ok ? (r.json() as Promise<{ world: WorldView }>) : null)).catch(() => null);
      if (!w) continue;
      const at = Date.now();
      const text = graph.text(w.world, changes, at);
      rows.push({ sec: v.time ?? -1, at, text, world: w.world, heard: changes.filter((c) => c.kind === "heard") });
      console.log(`[keyword-video] ${(v.time ?? -1).toFixed(1)}초 · ${text.split("\n").length}줄`);
    }
    const brain = await fetch(`${srv.url}/api/brain`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const jsonl = writeRecords(a.out, `${a.clip} 키워드 글 (${a.everyMs / 1000}초마다)`, rows,
      ["", "## 관찰 흐름 상태(GET /api/brain)", "```json", JSON.stringify(brain, null, 2).slice(0, 4000), "```", "", "## 서버 기록 마지막 40줄", "```", ...logs.slice(-40), "```"]);
    const world = `${a.out.replace(/\.md$/, "")}.world.jsonl`;
    writeFileSync(world, rows.map((r) => JSON.stringify({ t: iso(r.at), sec: r.sec, at: r.at, world: r.world, heard: r.heard })).join("\n") + "\n");
    console.log(`[keyword-video] 저장 ${a.out} · ${jsonl} · ${world} · 변화 ${changes.length}개`);
    return 0;
  } finally {
    await sub.stop().catch(() => {});
    if (chrome) await closeChrome(chrome);
    await srv.close?.().catch(() => {});
    for (let i = 0; i < 10; i++) { try { rmSync(runtimeDir, { recursive: true, force: true }); break; } catch { await sleep(300); } }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then((code) => process.exit(code), (e) => { console.error((e as Error).message); process.exit(1); });
}
