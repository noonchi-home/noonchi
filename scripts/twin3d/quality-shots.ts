// npx tsx scripts/twin3d/quality-shots.ts --out <폴더> [--url http://127.0.0.1:8201] [--gpu headless-gpu|window|swiftshader] [--seconds 6]
// 변경 전후 품질 비교: 같은 지도 카메라·화면 크기(1920x1080, 배율 1)로 실내 전경·가구 근접·인물·CLOiD를 찍고
// 처음 불러오는 시간, 인물·CLOiD가 처음 나오는 시간, 프레임률을 stats.json에 적는다. 서버는 npm run dev3d -- start 로 미리 켠다.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MOKRYEON_MAP_CAMERA, planToPixel } from "../../ui/src/twin/3d/projection";
import { chromePath, closeChrome, devtoolsPort, launchChrome, openPage, type ChromeGpu, type Page } from "./cdp.js";
import { withHeavy } from "./heavy.js";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : d; };
const out = arg("out");
if (!out) { console.error("쓰는 법: npx tsx scripts/twin3d/quality-shots.ts --out <폴더> [--url <주소>] [--gpu headless-gpu]"); process.exit(2); }
const base = arg("url", "http://127.0.0.1:8201")!;
const gpu = arg("gpu", "headless-gpu") as ChromeGpu;
const seconds = Number(arg("seconds", "6"));
const SIZE: [number, number] = [1920, 1080];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 찍을 자리: 대상(집 안 물건 id 앞머리 또는 인물·CLOiD), 높이(m), 지도 배율. 3.2는 대시보드가 허용하는 가장 큰 배율이다. */
const SHOTS: readonly { name: string; at: string; h: number; scale: number }[] = [
  { name: "interior-living", at: "sofa", h: 0.4, scale: 1.3 },
  { name: "interior-kitchen", at: "dining_table", h: 0.4, scale: 1.3 },
  { name: "furniture-sofa", at: "sofa", h: 0.4, scale: 3.2 },
  { name: "furniture-dining", at: "dining_table", h: 0.5, scale: 3.2 },
  { name: "furniture-kitchen-counter", at: "sink_counter", h: 0.8, scale: 3.2 },
  { name: "furniture-bed", at: "bed_queen", h: 0.4, scale: 3.2 },
  { name: "floor-tile-bath", at: "toilet", h: 0.1, scale: 3.2 },
  { name: "resident-full", at: "resident", h: 0.85, scale: 3.2 },
  { name: "resident-face", at: "resident", h: 1.58, scale: 9 },
  { name: "cloid-full", at: "cloid", h: 0.65, scale: 3.2 },
  { name: "cloid-close", at: "cloid", h: 1.0, scale: 7 },
];

/** 페이지 안에서: 인물은 소파 앞, CLOiD는 그 옆에 세우고 찍을 대상들의 세계 좌표를 돌려준다. */
const STAGE = `(async () => {
  const e = window.__twin3d.engine, scene = (await (await fetch('/api/scene')).json()).scene;
  const centers = {};
  const boxOf = (node) => {
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    node.updateWorldMatrix(true, true);
    node.traverse((o) => {
      if (!o.isMesh) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox;
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) {
        const p = o.localToWorld(b.min.clone().set(x, y, z));
        lo = [Math.min(lo[0], p.x), Math.min(lo[1], p.y), Math.min(lo[2], p.z)];
        hi = [Math.max(hi[0], p.x), Math.max(hi[1], p.y), Math.max(hi[2], p.z)];
      }
    });
    return [(lo[0] + hi[0]) / 2, (lo[2] + hi[2]) / 2];
  };
  for (const key of ${JSON.stringify([...new Set(SHOTS.map((s) => s.at))].filter((k) => k !== "resident" && k !== "cloid"))}) {
    const item = scene.objects.find((o) => o.id.startsWith(key + '_') || o.id === key);
    const node = item && e.find(item.id);
    if (!node) throw Error('찾지 못한 물건: ' + key);
    centers[key] = boxOf(node);
  }
  const sofa = centers.sofa, table = centers.dining_table;
  const mid = [(sofa[0] + table[0]) / 2, (sofa[1] + table[1]) / 2];
  centers.resident = [mid[0] - 0.6, mid[1] - 0.5];
  centers.cloid = [mid[0] + 0.7, mid[1] - 0.5];
  const placed = performance.now();
  e.prepareResident();
  e.setResident({kind: 'standing', at: [centers.resident[0], 0, centers.resident[1]], heading: Math.PI / 4}, false);
  e.setEye({position: centers.cloid, height_m: 1.15, yaw_deg: 0, pitch_deg: 0, tracking: 'ok', at: new Date().toISOString()}, null, true, 0);
  e.requestRender();
  const until = performance.now() + 20000;
  const shown = () => { let r = false, c = false; e.scene.traverse((o) => { if (!o.visible) return; if (o.name === 'CLOiD' && o.children.length) c = true; if (o.isSkinnedMesh) r = true; }); return r && c; };
  while (!shown() && performance.now() < until) { e.requestRender(); await new Promise((r) => setTimeout(r, 200)); }
  // 인물과 CLOiD 모델은 처음 그릴 때 불러온다: 둘 다 화면에 나오기까지 걸린 시간
  return {centers, shown: shown(), actorsMs: Math.round(performance.now() - placed)};
})()`;

/** 지도 카메라를 계속 움직여 매 프레임 다시 그리게 하고 그린 장수를 센다. */
const fpsOf = (cx: number, cy: number, scale: number, ms: number) => `(async () => {
  const e = window.__twin3d.engine, t0 = performance.now(), f0 = e.loop.frames, gaps = [];
  let last = t0;
  await new Promise((done) => { const tick = (now) => {
    gaps.push(now - last); last = now;
    e.setView({cx: ${cx} + Math.sin(now / 400) * 30, cy: ${cy}, scale: ${scale}}, 0);
    if (now - t0 < ${ms}) requestAnimationFrame(tick); else done();
  }; requestAnimationFrame(tick); });
  const dt = (performance.now() - t0) / 1000, sorted = gaps.slice(1).sort((a, b) => a - b);
  const info = e.renderer.info;
  return {fps: (e.loop.frames - f0) / dt, frameMsMedian: sorted[Math.floor(sorted.length / 2)], frameMsP95: sorted[Math.floor(sorted.length * 0.95)],
    calls: info.render.calls, triangles: info.render.triangles, textures: info.memory.textures, geometries: info.memory.geometries};
})()`;

await withHeavy(`quality-shots ${base}`, async (lock) => {
  mkdirSync(out, { recursive: true });
  // 화면 주사율에 묶이지 않게 해서 장면이 무거워진 만큼 프레임률이 달라지게 한다.
  const chrome = launchChrome({ path: chromePath(), size: SIZE, gpu, flags: ["--disable-gpu-vsync", "--disable-frame-rate-limit"] });
  lock.note({ chromePid: chrome.proc.pid });
  const errors: string[] = [];
  const stats: Record<string, unknown> = { url: base, size: SIZE, gpu };
  let page: Page | null = null;
  try {
    page = await openPage(await devtoolsPort(chrome), (m) => errors.push(m));
    const run = (expression: string, ms = 60_000) => page!.evaluate(expression, ms);
    await page.send("Emulation.setDeviceMetricsOverride", { width: SIZE[0], height: SIZE[1], deviceScaleFactor: 1, mobile: false });
    await page.send("Network.setCacheDisabled", { cacheDisabled: true });
    const loads: number[] = [];
    for (let i = 0; i < 3; i++) {
      await page.send("Page.navigate", { url: "about:blank" });
      await sleep(300);
      const started = Date.now();
      await page.send("Page.navigate", { url: `${base}/?debug=1` });
      while (!(await run("!!(window.__twin3d && window.__twin3d.ready && document.querySelector('main[data-ready]'))"))) {
        if (Date.now() - started > 300_000) throw new Error("불러오기 시간 초과");
        await sleep(100);
      }
      loads.push(Date.now() - started);
    }
    stats.loadMs = loads;
    stats.loadMsMedian = [...loads].sort((a, b) => a - b)[1];
    stats.transfer = await run(`performance.getEntriesByType('resource').filter((r) => /\\/twin\\/bake\\/|\\/models\\//.test(r.name)).map((r) => ({name: r.name.replace(location.origin, ''), bytes: r.encodedBodySize, ms: Math.round(r.duration)}))`);
    writeFileSync(join(out, "dashboard.png"), await page.screenshot({ format: "png" }, 60_000));
    stats.overviewCamera = await run("window.__twin3d.engine.current()");
    const staged = await run(STAGE) as { centers: Record<string, [number, number]>; shown: boolean; actorsMs: number };
    stats.staged = staged;
    if (!staged.shown) errors.push("인물이나 CLOiD가 화면에 나오지 않았어요");
    await run(`(() => { const s = document.createElement('style'); s.id = 'quality-canvas-only';
      s.textContent = 'body * {visibility:hidden !important} canvas[data-twin3d="ready"] {visibility:visible !important}'; document.head.append(s); })()`);
    const shoot = async (name: string, view: string) => {
      const clip = await run(`(async () => { const e = window.__twin3d.engine; e.setView(${view}, 0); e.requestRender();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))));
        const b = document.querySelector('canvas[data-twin3d="ready"]').getBoundingClientRect();
        return {x: b.x, y: b.y, width: b.width, height: b.height, scale: 1}; })()`) as object;
      const image = await page!.send("Page.captureScreenshot", { format: "png", clip });
      if (!image.result?.data) throw new Error(`사진 실패: ${name}`);
      writeFileSync(join(out, `${name}.png`), Buffer.from(image.result.data, "base64"));
    };
    await shoot("interior-overview", JSON.stringify(stats.overviewCamera));
    const fps: Record<string, unknown> = {};
    for (const s of SHOTS) {
      const [cx, cy] = planToPixel(MOKRYEON_MAP_CAMERA, staged.centers[s.at]!, s.h);
      await shoot(s.name, JSON.stringify({ cx, cy, scale: s.scale }));
      if (["interior-living", "furniture-sofa", "resident-full"].includes(s.name)) fps[s.name] = await run(fpsOf(cx, cy, s.scale, seconds * 1000), seconds * 1000 + 30_000);
    }
    const o = stats.overviewCamera as { cx: number; cy: number; scale: number };
    fps["interior-overview"] = await run(fpsOf(o.cx, o.cy, o.scale, seconds * 1000), seconds * 1000 + 30_000);
    stats.fps = fps;
    stats.renderer = await run(`(() => { const r = window.__twin3d.engine.renderer, gl = r.getContext(), d = gl.getExtension('WEBGL_debug_renderer_info');
      return {gpu: d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : null, buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], pixelRatio: r.getPixelRatio(), maxAnisotropy: r.capabilities.getMaxAnisotropy()}; })()`);
  } catch (e) {
    errors.push(`중단: ${(e as Error).message}`);
  } finally {
    stats.errors = errors;
    writeFileSync(join(out, "stats.json"), JSON.stringify(stats, null, 1));
    page?.close();
    await closeChrome(chrome);
  }
  console.log(JSON.stringify(stats, null, 1));
  if (errors.length) process.exitCode = 1;
});
