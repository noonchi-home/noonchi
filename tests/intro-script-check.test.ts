// 소개 영상 대본 검사(scripts/intro-script-check.ts): 촬영 기록이 대본 낱말대로 움직였는지, 폰 명령 글과 차례가 대본대로인지.
// 자료는 실제 촬영 기록을 검사가 읽는 칸만 남긴 것이다(tests/fixtures/intro-script): U1203a = 대본 전 옛 기록(실패해야 한다), U1203t = 대본대로 다시 찍은 기록.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkIntroScript, EXPECTATIONS, loadTake, type Expectations, type IntroRecord } from "../scripts/intro-script-check.js";

const dir = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/intro-script");
const record = (name: string) => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as IntroRecord;
const x = JSON.parse(readFileSync(EXPECTATIONS, "utf8")) as Expectations;
const failed = (name: string, night?: number) => checkIntroScript(x, record(name), night).rows.filter(r => !r.ok).map(r => r.want);
const PHONE = /^폰 명령 차례/;

describe("대본 동작", () => {
  it("대본대로 다시 찍은 기록(U1203t 08 타이머 뒤 복귀 · U1203t30 08 타이머 안 복귀 · U1203t 09)은 통과한다", () => {
    for (const name of ["U1203t-08", "U1203t30-08", "U1203t-09"]) {
      const result = checkIntroScript(x, record(name));
      expect([name, result.passed, result.rows.filter(r => !r.ok)]).toEqual([name, true, []]);
    }
  });

  it("08은 기록의 타이머 길이로 두 판을 가른다: 16초 = 타이머 뒤 복귀판, 30초 = 타이머 안 복귀판", () => {
    expect(checkIntroScript(x, record("U1203t-08")).video?.id).toBe("08-타이머 뒤 복귀");
    expect(checkIntroScript(x, record("U1203t30-08")).video?.id).toBe("08-타이머 안 복귀");
    // 30초판 기록을 16초판 대본으로 보면 실패한다(컵 치우기 · 출발 · 취소가 없다)
    expect(checkIntroScript(x, { ...record("U1203t30-08"), timerSec: 16 }).passed).toBe(false);
  });

  it("옛 기록 U1203a 08은 실패한다: 앉음(의자) 실행 취소가 없고, 병을 들어 취소했다", () => {
    expect(failed("U1203a-08")).toEqual(expect.arrayContaining([
      "실행 취소(취소 「사용자가 돌아와 앉아서 멈췄어요.」)", "없음: 병을 들어도 취소 없음(취소 「사람이 그 물건을 쓰는 중이라 멈췄어요.」)"]));
  });

  it("옛 기록 U1203a 09는 실패한다: 시청 중 · 타이머 멈춤 · 컵 치우기가 38초에 없고 Timeout으로 치웠으며, 치운 뒤 거실 대기 자리로 가지 않았다(H-6)", () => {
    expect(failed("U1203a-09")).toEqual(expect.arrayContaining([
      "시청 중(watching_tv ongoing) 38~38초", "타이머 멈춤(타이머 stop) 38~38초", "없음: Timeout 치우기 없음(행동 clear cup(Timeout))",
      "거실 대기자리 이동(로봇 return_room·standby) 80~99초", "거실 대기자리 이동(폰 「거실 대기 자리로 가서 소파를 비춰 주세요」) 80~99초"]));
  });
});

it("단계는 대본 차례대로다: 08 타이머 안 복귀판의 「다시 마심」이 「타이머 멈춤」 앞에만 있으면 실패한다", () => {
  const r = record("U1203t30-08");
  const stop = Math.min(...r.judgments.flatMap(j => j.happened).filter(h => h.kind === "timer_stop").map(h => h.video_ms));
  const early = (j: IntroRecord["judgments"][number]) => !(j.trigger === "drinking started" && j.video_ms > stop);
  const judgments = r.judgments.filter(early).map(j => ({ ...j, happened: j.happened.filter(h => !(h.trigger === "drinking started" && h.video_ms > stop)) }));
  expect(checkIntroScript(x, r).passed).toBe(true);
  expect(checkIntroScript(x, { ...r, judgments }).rows.filter(row => !row.ok).map(row => row.want)).toEqual(["다시 마심(drinking started)"]);
});

describe("폰 명령 글과 차례", () => {
  it("대본대로 다시 찍은 기록은 폰 명령 차례가 맞다: 08 타이머 안 = 대기 알림만, 08 타이머 뒤 = 대기 알림 → 식탁으로 이동, 09 = 대기 알림 → 치우기 넷 → 거실 대기 자리", () => {
    for (const name of ["U1203t-08", "U1203t30-08", "U1203t-09"]) {
      const row = checkIntroScript(x, record(name)).rows.find(r => PHONE.test(r.want));
      expect([name, row?.ok]).toEqual([name, true]);
    }
    expect(checkIntroScript(x, record("U1203t-09")).rows.find(r => PHONE.test(r.want))?.got).toBe(
      "사용자가 다시 돌아올 수 있으니 잠시 대기해 주세요@34.7초 → 식탁으로 이동해 주세요@45.1초 → 컵을 들어 주세요@63.6초 → 싱크대로 이동해 주세요@64.0초 → " +
      "컵을 놓아 주세요@72.7초 → 거실 대기 자리로 가서 소파를 비춰 주세요@81.7초");
  });

  it("옛 기록 U1203a 08 · 09는 폰 명령 차례에서도 실패한다: 타이머를 켤 때 대기 알림이 없고, 09는 거실 대기 자리 명령이 없다", () => {
    for (const name of ["U1203a-08", "U1203a-09"]) expect([name, failed(name).some(want => PHONE.test(want))]).toEqual([name, true]);
  });

  it("명령이 하나 더 있거나 빠지거나 차례가 바뀌면 실패한다", () => {
    const base = record("U1203t-08");
    const [wait, go] = base.commands;
    const phone = (commands: IntroRecord["commands"]) => checkIntroScript(x, { ...base, commands }).rows.find(r => PHONE.test(r.want))?.ok;
    expect(phone(base.commands)).toBe(true);
    expect(phone([go!, wait!].map((c, i) => ({ ...c, video_ms: i })))).toBe(false);
    expect(phone([wait!])).toBe(false);
    expect(phone([...base.commands, { video_ms: 50_000, id: "plan:x", text: "컵을 들어 주세요", kind: "pick" }])).toBe(false);
    // 완료 알림(done:)은 명령이 아니다
    expect(phone([...base.commands, { video_ms: 50_000, id: "done:plan:x", text: "컵을 다 치웠어요." }])).toBe(true);
  });
});

it("밤 자기반성 V3: 판본 3 FSM에 대본의 전이(자리 떠남 → 타이머, 다시 앉음 → 타이머 멈춤, 시간이 다 되면 → 컵 치우기, TV 켜짐 · 앉음(소파) → 시청 중)가 있다", () => {
  const r = record("U1203t-09");
  expect(checkIntroScript(x, r, 3)).toMatchObject({ passed: true });
  // 판본 2(자리 떠나면 바로 치우기)에는 그 전이가 없다
  const v2 = { ...r, versions: r.versions!.filter(v => v.version === 2).map(v => ({ ...v, version: 3 })) };
  expect(checkIntroScript(x, v2, 3).passed).toBe(false);
  expect(checkIntroScript(x, r, 2).video).toBeUndefined();
});

it("촬영 폴더를 읽는다: evidence.json + 보관본 noonchi.db의 Agent Trace 줄(영상 시각 = 기록 시각 − t0), 타이머 길이는 fsmNow 안의 timerSec", () => {
  const folder = mkdtempSync(join(tmpdir(), "intro-script-"));
  try {
    writeFileSync(join(folder, "evidence.json"), JSON.stringify({ take: 8, t0: 1_000_000, fsmNow: { version: 3, fsm: { timerSec: 30 } },
      judgments: [], commands: [], history: [] }));
    const ledger = join(folder, "runtime", "video-execution", "manual-sessions", "s1");
    mkdirSync(ledger, { recursive: true });
    const db = new DatabaseSync(join(ledger, "noonchi.db"));
    db.exec("CREATE TABLE events (id INTEGER PRIMARY KEY, at_ms INTEGER, kind TEXT, data TEXT)");
    db.prepare("INSERT INTO events (at_ms, kind, data) VALUES (?, ?, ?)").run(1_017_200, "household", JSON.stringify({ row: { name: "목표 준비", output: "미리 만든 계획 준비됨" } }));
    db.prepare("INSERT INTO events (at_ms, kind, data) VALUES (?, ?, ?)").run(1_018_000, "observation", JSON.stringify({ row: { name: "다른 사건" } }));
    db.close();
    expect(loadTake(folder)).toMatchObject({ take: 8, timerSec: 30, trace: [{ video_ms: 17_200, name: "목표 준비", output: "미리 만든 계획 준비됨" }] });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
