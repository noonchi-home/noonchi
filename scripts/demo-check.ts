// 촬영 전 확인 명령.
//   npx tsx scripts/demo-check.ts cup --to <⑤ 날> [--from <③ 날>] [--api http://127.0.0.1:8200]
//   npx tsx scripts/demo-check.ts tv --day <TV ③ 날> [--api http://127.0.0.1:8200]
// cup: 판단 비교(GET /api/leave-compare)를 한 줄씩. from이 없으면 서버가 고른 날(첫 선택이 컵 정리 시작인 가장 늦은 날).
// tv: 그 시스템 날 TV 전원 기록 줄(GET /api/tv-check)마다 시각 · 켜짐/꺼짐 · 바꾼 쪽 · 명령 id. 날짜는 모두 시스템 날이다.
import { pathToFileURL } from "node:url";
import type { LeaveChoice, LeaveCompare, LeaveFirst, LeaveOutcome, TvCheck, TvPowerBy } from "../src/contract/leave.js";

const FIRST: Record<LeaveFirst, string> = { clear: "컵 정리 시작", observe: "다음 활동 관찰", ask: "사용자에게 물어보기", none: "선택 없음" };
const OUTCOME: Record<LeaveOutcome, string> = {
  put_away: "사용자가 정리함", reused: "돌아와 다시 마심", missed: "돌아왔는데 컵이 치워져 있음", stayed: "컵이 식탁에 남음", assistance: "계획으로 정리함",
};
const BY: Record<TvPowerBy, string> = { resident: "사용자 리모컨", tv_rule: "TV 규칙(빈 자리 규칙)", plan: "FSM 판단 계획", unknown: "모름" };
const POWER = { on: "켜짐", off: "꺼짐" } as const;

/** 시각(ms) → 기록 시간대(분, 기본 서울 540)의 HH:MM:SS. */
const clock = (ms: number, tzMinutes: number) => new Date(ms + tzMinutes * 60_000).toISOString().slice(11, 19);

function choiceLine(name: string, c: LeaveChoice | null, tzMinutes: number): string {
  if (!c) return `${name}: 컵 떠남 기록 없음`;
  const memory = c.version === null ? "판본 모름" : `판본 ${c.version}${c.since_day ? `(${c.since_day}부터 적용)` : ""}`;
  return `${name}: ${c.day} ${clock(c.at_ms, tzMinutes)} 컵 떠남 · 첫 선택 ${FIRST[c.first]} · ${memory} · 결과 ${c.outcome ? OUTCOME[c.outcome] : "없음"}`;
}

/** 판단 비교 결과 줄. */
export function cupLines(c: LeaveCompare, tzMinutes = 540): string[] {
  return [
    `컵 떠남이 있는 날: ${c.days.length ? c.days.join(", ") : "없음"}`,
    choiceLine("앞 날", c.from, tzMinutes),
    choiceLine("뒤 날", c.to, tzMinutes),
    ...(c.added.length ? c.added.map((a) => `더한 관찰: ${a.day} ${a.at} ${OUTCOME[a.outcome]}`) : ["더한 관찰: 없음"]),
    `판본이 바뀐 날: ${c.changed_on ?? "없음"}`,
  ];
}

/** TV 전원 기록 줄. */
export function tvLines(t: TvCheck, tzMinutes = 540): string[] {
  if (!t.rows.length) return [`${t.day}: TV 전원 기록 없음`];
  return t.rows.map((r) => `${t.day} ${clock(r.at_ms, tzMinutes)} · ${r.device} ${r.power ? POWER[r.power] : "모름"} · ${BY[r.by]}${r.command_id ? ` · ${r.command_id}` : ""}`);
}

/** 인자 → 부를 API 경로. 틀리면 null. */
export function requestOf(argv: readonly string[]): { path: string; kind: "cup" | "tv" } | null {
  // 첫 인자는 확인할 장면 이름(cup·tv)이다(가전 종류가 아니다)
  const [scene, ...rest] = argv;
  const opt = (name: string) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] ?? null : null; };
  if (scene === "cup") {
    const to = opt("to"), from = opt("from");
    return to ? { kind: scene, path: `/api/leave-compare?${new URLSearchParams({ ...(from ? { from } : {}), to })}` } : null;
  }
  if (scene === "tv") {
    const day = opt("day");
    return day ? { kind: scene, path: `/api/tv-check?${new URLSearchParams({ day })}` } : null;
  }
  return null;
}

async function main(argv: string[]): Promise<number> {
  const req = requestOf(argv);
  if (!req) {
    console.error("쓰는 법: demo-check.ts cup --to <날> [--from <날>] [--api <주소>] · demo-check.ts tv --day <날> [--api <주소>]");
    return 2;
  }
  const i = argv.indexOf("--api");
  const api = (i >= 0 ? argv[i + 1] : undefined) ?? "http://127.0.0.1:8200";
  const r = await fetch(`${api}${req.path}`);
  const body = (await r.json()) as LeaveCompare | TvCheck | { error?: string };
  if (!r.ok || !("ok" in body)) {
    console.error(`API 실패(${r.status}): ${(body as { error?: string }).error ?? ""}`);
    return 1;
  }
  for (const line of req.kind === "cup" ? cupLines(body as LeaveCompare) : tvLines(body as TvCheck)) console.log(line);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
}
