// 소개 영상 대본 검사: 촬영 한 편이 소개 영상 대본(바탕화면 「NOONCHI 시연 소개 영상 초안.md」)대로 움직였는지 글 기록으로 본다.
//   npx tsx scripts/intro-script-check.ts <촬영 폴더>              (대시보드 04 · 08 두 판 · 09: 폴더의 evidence.json + 보관본 noonchi.db trace 줄)
//   npx tsx scripts/intro-script-check.ts --night <판본> <촬영 폴더>  (밤 자기반성 V<판본>: evidence.json의 판본 FSM)
// 기대값은 tests/fixtures/intro-script/expectations.json(대본 칸 글과 그 안의 낱말). 08은 기록의 타이머 길이(timerSec)로 두 판을 가른다.
// 줄마다 O/X를 내고 끝 코드 0 = 통과, 1 = 실패, 2 = 그 영상의 대본 없음.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FSM_CANCEL_TEXT } from "../src/act/labels.js";

/** 대본 한 단계: 낱말(word)과 그 낱말이 뜻하는 기록 사건 하나. at은 영상 초 구간(대본 「폰 영상 시각」). */
export interface ScriptStep {
  word: string;
  at?: [number, number];
  trigger?: string;
  state?: string;
  timer?: "start" | "stop";
  action?: string;
  /** action을 낸 Trigger가 이 중 하나 */
  by?: string[];
  phone?: PhoneSpec;
  cancel?: keyof typeof FSM_CANCEL_TEXT;
  robot?: string[];
  trace?: string;
  has?: string;
  /** 밤 자기반성 판본 FSM의 전이 */
  edge?: ScriptEdge;
}
/** 폰 명령 하나: 글에 has가 들어 있음, 글이 text 그대로, 명령 종류 kind, plan = 계획 명령(plan:)인지. */
export interface PhoneSpec { has?: string; text?: string; kind?: string; plan?: boolean }
export interface ScriptEdge { from: string; on?: string; when?: string[]; action?: string; to?: string }
export interface ScriptVideo {
  id: string;
  video: string;
  take?: number;
  timerSec?: number;
  night?: number;
  quotes: string[];
  /** 차례대로 일어날 단계. 배열 칸은 차례 없이 함께 일어나는 묶음이다. */
  steps?: (ScriptStep | ScriptStep[])[];
  /** 일어나면 안 되는 사건 */
  none?: ScriptStep[];
  /** 폰에 보낸 명령(완료 알림 done: 뺌)의 글과 차례. 이것 말고 다른 명령은 없다 */
  commands?: PhoneSpec[];
}
export interface Expectations { source: string; toleranceSec: number; videos: ScriptVideo[] }

/** 검사에 쓰는 기록(evidence.json + trace 줄). 시각은 모두 영상 ms. */
export interface IntroRecord {
  take: number;
  timerSec?: number;
  judgments: { video_ms: number; trigger?: string | null; state?: string | null; happened: { kind: string; trigger?: string; action?: string; to?: string; video_ms: number }[] }[];
  commands: { video_ms: number; id: string; text: string; kind?: string }[];
  history: { kind: string; text?: string; data?: { state?: string } | null; video_ms?: number }[];
  trace: { video_ms: number; name: string; output: string }[];
  versions?: { version: number; fsm: { states: { id: string; next: { on: string[]; when?: string[]; to?: string; action?: string }[] }[] } }[];
}
export interface CheckRow { want: string; ok: boolean; got: string }

const sec = (ms: number) => `${(ms / 1000).toFixed(1)}초`;
const DONE = "done:";
const sent = (r: IntroRecord) => r.commands.filter(c => !c.id.startsWith(DONE)).sort((a, b) => a.video_ms - b.video_ms);
const phoneMatch = (p: PhoneSpec, c: IntroRecord["commands"][number]) =>
  (p.has === undefined || c.text.includes(p.has)) && (p.text === undefined || c.text === p.text) &&
  (p.kind === undefined || c.kind === p.kind) && (p.plan === undefined || c.id.startsWith("plan:") === p.plan);
const phoneWord = (p: PhoneSpec) => [p.text && `「${p.text}」`, p.has && `「…${p.has}…」`, p.kind, p.plan && "계획 명령"].filter(Boolean).join(" ");

/** 그 단계가 기록에 일어난 영상 시각(ms)들. */
export function occurrences(step: ScriptStep, r: IntroRecord): number[] {
  const happened = r.judgments.flatMap(j => j.happened);
  let times: number[] = [];
  if (step.trigger !== undefined)
    times = [...r.judgments.filter(j => j.trigger === step.trigger).map(j => j.video_ms), ...happened.filter(h => h.trigger === step.trigger).map(h => h.video_ms)];
  else if (step.state !== undefined)
    times = [...r.judgments.filter(j => j.state === step.state).map(j => j.video_ms),
      ...happened.filter(h => (h.kind === "move" || h.kind === "align") && h.to === step.state).map(h => h.video_ms)];
  else if (step.timer !== undefined)
    times = happened.filter(h => h.kind === (step.timer === "start" ? "timer_start" : "timer_stop")).map(h => h.video_ms);
  else if (step.action !== undefined)
    times = happened.filter(h => h.kind === "action" && h.action === step.action && (!step.by || step.by.includes(h.trigger ?? ""))).map(h => h.video_ms);
  else if (step.phone !== undefined)
    times = sent(r).filter(c => phoneMatch(step.phone!, c)).map(c => c.video_ms);
  else if (step.cancel !== undefined)
    times = r.history.filter(h => h.kind === "execution" && h.text === FSM_CANCEL_TEXT[step.cancel!] && h.video_ms !== undefined).map(h => h.video_ms!);
  else if (step.robot !== undefined)
    times = r.history.filter(h => h.kind === "robot" && step.robot!.includes(h.data?.state ?? "") && h.video_ms !== undefined).map(h => h.video_ms!);
  else if (step.trace !== undefined)
    times = r.trace.filter(t => t.name === step.trace && (step.has === undefined || t.output.includes(step.has))).map(t => t.video_ms);
  else throw new Error(`대본 단계에 기록 사건이 없어요: ${step.word}`);
  return [...new Set(times)].sort((a, b) => a - b);
}

/** 대본 단계 낱말 + 기록 사건 이름. */
function what(step: ScriptStep) {
  const event = step.trigger ?? step.state ?? (step.timer && `타이머 ${step.timer}`) ?? (step.action && `행동 ${step.action}${step.by ? `(${step.by.join("·")})` : ""}`) ??
    (step.phone && `폰 ${phoneWord(step.phone)}`) ?? (step.cancel && `취소 「${FSM_CANCEL_TEXT[step.cancel]}」`) ??
    (step.robot && `로봇 ${step.robot.join("·")}`) ?? `${step.trace}${step.has ? ` 「${step.has}」` : ""}`;
  return `${step.word}(${event})` + (step.at ? ` ${step.at[0]}~${step.at[1]}초` : "");
}

/** 대본 단계를 차례대로: 단계마다 앞 단계(묶음이면 묶음의 마지막 사건) 뒤에 처음 일어난 때, at이 있으면 그 구간(± 허용 초) 안. */
function stepRows(video: ScriptVideo, r: IntroRecord, tolMs: number): CheckRow[] {
  const rows: CheckRow[] = [];
  let after = -Infinity;
  for (const item of video.steps ?? []) {
    const group = Array.isArray(item) ? item : [item];
    let last = after;
    for (const step of group) {
      const all = occurrences(step, r);
      const hit = all.find(t => t >= after - tolMs && (!step.at || (t >= step.at[0] * 1000 - tolMs && t <= step.at[1] * 1000 + tolMs)));
      rows.push({ want: what(step), ok: hit !== undefined, got: hit !== undefined ? sec(hit) : all.length ? `차례·구간 밖: ${all.map(sec).join(", ")}` : "없음" });
      if (hit !== undefined) last = Math.max(last, hit);
    }
    after = last;
  }
  for (const step of video.none ?? []) {
    const all = occurrences(step, r);
    rows.push({ want: `없음: ${what(step)}`, ok: all.length === 0, got: all.length ? all.map(sec).join(", ") : "없음" });
  }
  if (video.commands) {
    const got = sent(r);
    const ok = got.length === video.commands.length && video.commands.every((p, i) => phoneMatch(p, got[i]!));
    rows.push({ want: `폰 명령 차례: ${video.commands.map(phoneWord).join(" → ")}`, ok,
      got: got.map(c => `${c.text}@${sec(c.video_ms)}`).join(" → ") || "없음" });
  }
  return rows;
}

/** 밤 자기반성 판본 FSM에 대본의 전이가 있는지. */
function edgeRows(video: ScriptVideo, r: IntroRecord): CheckRow[] {
  const fsm = r.versions?.find(v => v.version === video.night)?.fsm;
  return (video.steps ?? []).flat().flatMap(step => step.edge ? [{ word: step.word, e: step.edge }] : []).map(({ word, e }) => {
    const next = fsm?.states.find(s => s.id === e.from)?.next ?? [];
    const ok = next.some(n => (e.on === undefined || n.on.includes(e.on)) && (e.action === undefined || n.action === e.action) &&
      (e.to === undefined || n.to === e.to) && (e.when === undefined || e.when.every(w => (n.when ?? n.on).includes(w))));
    return { want: `${word}(V${video.night} ${e.from}: ${e.on ?? e.when?.join(" · ")} → ${e.action ?? e.to})`, ok,
      got: fsm ? next.map(n => `${n.on.join("|")} → ${n.action ?? n.to}`).join("; ") || "전이 없음" : `판본 V${video.night} 없음` };
  });
}

/** 기록에 맞는 대본 영상: 밤 판본, 아니면 촬영 번호(08은 타이머 길이로 두 판을 가른다). */
export function scriptVideo(x: Expectations, r: IntroRecord, night?: number): ScriptVideo | undefined {
  if (night !== undefined) return x.videos.find(v => v.night === night);
  const same = x.videos.filter(v => v.take === r.take);
  return same.length > 1 ? same.find(v => v.timerSec === r.timerSec) : same[0];
}

export function checkIntroScript(x: Expectations, r: IntroRecord, night?: number): { video?: ScriptVideo; rows: CheckRow[]; passed: boolean } {
  const video = scriptVideo(x, r, night);
  if (!video) return { rows: [], passed: false };
  const rows = video.night !== undefined ? edgeRows(video, r) : stepRows(video, r, x.toleranceSec * 1000);
  return { video, rows, passed: rows.length > 0 && rows.every(row => row.ok) };
}

/** 기록의 사용자 FSM 타이머 길이(fsmNow 어디든 timerSec). */
function timerSec(value: unknown): number | undefined {
  if (!value || typeof value !== "object") return undefined;
  for (const [key, inner] of Object.entries(value)) {
    if (key === "timerSec" && typeof inner === "number") return inner;
    const found = timerSec(inner);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** 촬영 폴더 → 검사 기록: evidence.json과 보관본 noonchi.db의 Agent Trace 줄(household 사건 row, 영상 시각 = 기록 시각 − t0). */
export function loadTake(folder: string): IntroRecord {
  const e = JSON.parse(readFileSync(join(folder, "evidence.json"), "utf8")) as IntroRecord & { t0: number; fsmNow?: unknown };
  const ledgers = join(folder, "runtime", "video-execution", "manual-sessions");
  const trace: IntroRecord["trace"] = [];
  for (const dir of existsSync(ledgers) ? readdirSync(ledgers) : []) {
    const file = join(ledgers, dir, "noonchi.db");
    if (!existsSync(file)) continue;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      for (const { at_ms, data } of db.prepare("SELECT at_ms, data FROM events WHERE kind = 'household' ORDER BY id").all() as { at_ms: number; data: string }[]) {
        const row = (JSON.parse(data) as { row?: { name?: string; output?: string } }).row;
        if (row?.name) trace.push({ video_ms: at_ms - e.t0, name: row.name, output: row.output ?? "" });
      }
    } finally { db.close(); }
  }
  return { take: e.take, timerSec: timerSec(e.fsmNow), judgments: e.judgments, commands: e.commands, history: e.history, trace, versions: e.versions };
}

export const EXPECTATIONS = resolve(dirname(fileURLToPath(import.meta.url)), "../tests/fixtures/intro-script/expectations.json");

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--night");
  const night = at >= 0 ? Number(args.splice(at, 2)[1]) : undefined;
  const folder = args[0];
  if (!folder || (night !== undefined && !Number.isInteger(night))) {
    console.error("npx tsx scripts/intro-script-check.ts [--night <판본>] <촬영 폴더>");
    process.exit(64);
  }
  const x = JSON.parse(readFileSync(EXPECTATIONS, "utf8")) as Expectations;
  const result = checkIntroScript(x, loadTake(folder), night);
  if (!result.video) {
    console.log(`대본 없음: ${night !== undefined ? `V${night}` : "이 촬영"}`);
    process.exit(2);
  }
  for (const row of result.rows) console.log(`  ${row.ok ? "O" : "X"} ${row.want} · ${row.got}`);
  const failed = result.rows.filter(row => !row.ok);
  console.log(`${result.video.video} ${result.passed ? "통과" : `실패: ${failed.map(row => `${row.want}: ${row.got}`).join("; ")}`}`);
  process.exit(result.passed ? 0 : 1);
}
