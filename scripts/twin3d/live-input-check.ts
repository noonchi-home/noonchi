// npx tsx scripts/twin3d/live-input-check.ts --out <폴더> [--url http://127.0.0.1:8201] [--gpu headless-gpu|window|swiftshader]
// 실시간 대시보드(/)가 실시간 메시지에서 트윈을 갱신하는지 본다: 카메라가 없을 때, 서버가 보내는 것과 같은 형식의
// /events 메시지(눈·로봇 상태·장면 답)를 열린 소켓의 받는 쪽에 실제 흐름처럼 계속 넣고(눈 0.2초, 장면 1초마다),
// 엔진에 그려진 것을 읽고 사진을 남긴다. 실제 카메라 영상은 쓰지 않는다. 서버는 npm run dev3d -- start 로 미리 켠다.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STEP_LABEL } from "../../src/act/labels.js";
import { MOKRYEON_MAP_CAMERA, planToPixel } from "../../ui/src/twin/3d/projection";
import { chromePath, closeChrome, devtoolsPort, launchChrome, openPage, type ChromeGpu, type Page } from "./cdp.js";
import { withHeavy } from "./heavy.js";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : d; };
const out = arg("out");
if (!out) { console.error("쓰는 법: npx tsx scripts/twin3d/live-input-check.ts --out <폴더> [--url <주소>] [--gpu headless-gpu]"); process.exit(2); }
const base = arg("url", "http://127.0.0.1:8201")!;
const gpu = arg("gpu", "headless-gpu") as ChromeGpu;
const SIZE: [number, number] = [1920, 1080];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 페이지가 여는 /events 소켓을 잡아 둔다: 받는 쪽(onmessage)에 메시지를 넣을 수 있게. */
const TAP = `(() => { const Native = window.WebSocket;
  window.WebSocket = new Proxy(Native, { construct(target, args) { const socket = new target(...args);
    if (String(args[0]).endsWith('/events')) window.__events = socket; return socket; } }); })()`;
/**
 * 받는 쪽에 넣는 흐름. 대시보드는 측정된 눈을 받은 뒤 1초만 그리고 장면 사실은 10초만 믿으므로,
 * 폰과 인식 노드처럼 눈은 0.2초마다, 장면 답은 1초마다 새 시각으로 다시 보낸다.
 */
const FEED = (stand: [number, number], yaw: number) => `(() => {
  const send = (m) => window.__events.onmessage({data: JSON.stringify(m)});
  let relations = null;
  const eye = () => send({type: 'eye', eye: {position: ${JSON.stringify(stand)}, height_m: 1.15, yaw_deg: ${yaw}, pitch_deg: -10, tracking: 'ok', at: new Date().toISOString()}});
  const observe = () => { if (!relations) return; const at = Date.now();
    send({type: 'brain', event: {type: 'observe', at_ms: at + 40, captured_at_ms: at, frame_id: 'live-check-' + at, yolo: null, vlm: 'ok', scene: {observations: [], relations}}}); };
  eye(); setInterval(eye, 200); setInterval(observe, 1000);
  window.__feed = {send, see: (next) => { relations = next; observe(); }};
})()`;

/** 엔진에 그려진 것: 인물·CLOiD 자리와 방향, 지금 재생하는 CLOiD 동작, 컵이 있는 곳. */
const DRAWN = `(() => { const e = window.__twin3d.engine, round = (v) => Math.round(v * 1000) / 1000;
  const cloid = e.scene.getObjectByName('CLOiD');
  let resident = null;
  e.scene.traverse((o) => { if (o.isSkinnedMesh && o.visible) { let top = o; while (top.parent && top.parent !== e.scene) top = top.parent;
    if (top.visible) resident = {at: top.position.toArray().map(round), yaw: round(top.rotation.y)}; } });
  const cups = [];
  e.scene.traverse((o) => { if (/^cup(_\\d+)?$/.test(o.name)) cups.push({name: o.name, visible: o.visible, at: o.position.toArray().map(round)}); });
  const grip = e.cupGrip('cloid');
  const action = e.cloid && e.cloid.action;
  return {cloid: cloid && cloid.visible ? {at: cloid.position.toArray().map(round), yaw: round(cloid.rotation.y)} : null,
    clip: action ? {name: action.getClip().name, seconds: round(action.time)} : null,
    resident, cups, cloidGrip: grip && grip.map(round)}; })()`;

await withHeavy(`live-input-check ${base}`, async (lock) => {
  mkdirSync(out, { recursive: true });
  const chrome = launchChrome({ path: chromePath(), size: SIZE, gpu });
  lock.note({ chromePid: chrome.proc.pid });
  const errors: string[] = [];
  const report: Record<string, unknown> = { url: base, input: "서버 형식의 /events 메시지를 소켓 받는 쪽에 넣음(실제 카메라 영상 아님)" };
  let page: Page | null = null;
  try {
    page = await openPage(await devtoolsPort(chrome), (m) => errors.push(m));
    const run = (expression: string, ms = 60_000) => page!.evaluate(expression, ms);
    await page.send("Emulation.setDeviceMetricsOverride", { width: SIZE[0], height: SIZE[1], deviceScaleFactor: 1, mobile: false });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: TAP });
    const started = Date.now();
    await page.send("Page.navigate", { url: `${base}/?debug=1` });
    while (!(await run("!!(window.__twin3d && window.__twin3d.ready && window.__events && window.__events.readyState === 1 && document.querySelector('main[data-ready]'))"))) {
      if (Date.now() - started > 300_000) throw new Error("불러오기 시간 초과");
      await sleep(100);
    }
    const scene = await run("fetch('/api/scene').then((r) => r.json()).then((j) => j.scene)") as { objects: { id: string; type: string; position: [number, number, number] }[] };
    const item = (type: string) => { const o = scene.objects.find((x) => x.type === type); if (!o) throw new Error("장면에 없는 물건: " + type); return o; };
    const table = item("dining_table"), sofa = item("sofa");
    // 클로이드는 식탁에서 거실 쪽으로 1.1 m 떨어져 식탁을 본다
    const toSofa = Math.atan2(sofa.position[2] - table.position[2], sofa.position[0] - table.position[0]);
    const stand: [number, number] = [table.position[0] + Math.cos(toSofa) * 1.1, table.position[2] + Math.sin(toSofa) * 1.1];
    const yaw = (Math.atan2(table.position[2] - stand[1], table.position[0] - stand[0]) * 180) / Math.PI;
    const person = { subject: "person", relation: "sitting_on", object: "couch", place: "living_room" };
    const onTable = { subject: "cup_1", relation: "placed_on", object: "dining_table", place: "living_room" };
    const inHand = { subject: "camera_holder", relation: "holding", object: "cup_1", place: "living_room" };
    const steps: { name: string; relations: object[]; robot: (now: number) => object; waitMs: number }[] = [
      { name: "1-table", waitMs: 1500, relations: [person, onTable], robot: (now) => ({ type: "robot", state: "move", step: null, since_ms: now }) },
      { name: "2-pick", waitMs: 1300, relations: [person, onTable],
        robot: (now) => ({ type: "robot", state: "run", step: { plan_id: "live-check", number: 2, label: STEP_LABEL.pickCup }, since_ms: now }) },
      { name: "3-carry", waitMs: 1500, relations: [person, inHand], robot: (now) => ({ type: "robot", state: "move", step: null, since_ms: now }) },
    ];
    await run(FEED(stand, yaw));
    const [cx, cy] = planToPixel(MOKRYEON_MAP_CAMERA, [(stand[0] + table.position[0]) / 2, (stand[1] + table.position[2]) / 2], 0.8);
    const drawn: Record<string, unknown> = {};
    for (const step of steps) {
      const now = Date.now();
      await run(`window.__feed.see(${JSON.stringify(step.relations)}); window.__feed.send(${JSON.stringify(step.robot(now))})`);
      await sleep(step.waitMs);
      // 인물과 CLOiD 모델은 처음 그릴 때 불러온다
      type Seen = { resident: object | null; cloid: object | null };
      let seen = await run(DRAWN) as Seen;
      while (!(seen.resident && seen.cloid) && Date.now() - now < 20_000) { await sleep(200); seen = await run(DRAWN) as Seen; }
      drawn[step.name] = { afterMs: Date.now() - now, ...seen };
      await run(`(async () => { const e = window.__twin3d.engine; e.setView({cx: ${cx}, cy: ${cy}, scale: 4.2}, 0); e.requestRender();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); })()`);
      writeFileSync(join(out, `live-${step.name}.png`), await page.screenshot({ format: "png" }, 60_000));
    }
    report.drawn = drawn;
  } catch (e) {
    errors.push(`중단: ${(e as Error).message}`);
  } finally {
    report.errors = errors;
    writeFileSync(join(out, "live-input.json"), JSON.stringify(report, null, 1));
    page?.close();
    await closeChrome(chrome);
  }
  console.log(JSON.stringify(report, null, 1));
  if (errors.length) process.exitCode = 1;
});
