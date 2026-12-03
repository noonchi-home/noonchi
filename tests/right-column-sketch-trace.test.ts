// 서버가 쓰는 사용자 FSM Agent Trace 줄 글(HomeTrace.userFsm)을 대시보드가 보이는 글(원래 이름, ui/src/dashboard/english.ts)이 확정 시안
// (ui/tests/fixtures/right-column-sketch-1203.html, 2026-12-03 사용자 확정)의 Agent Trace 줄과 같다: 시안 장면(person_1이 cup_1을 입에 댐 → drinking started → drinking ongoing).
// 서버 글은 한국어 그대로이고 화면이 같은 표를 거꾸로 읽는다. 칩 칸은 칩 글을 띄어 쓴 근거 글이다.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { HomeTrace } from "../src/server/home/trace.js";
import { traceEnglish } from "../ui/src/dashboard/english.js";

const html = readFileSync(new URL("../ui/tests/fixtures/right-column-sketch-1203.html", import.meta.url), "utf8");
/** 시안 Agent Trace 몸 줄의 칸 글(태그를 빼고 빈칸 하나로, 머리줄 th는 뺀다). */
const sketchRows = [...html.split('<table class="trace">')[1]!.split("</tbody>")[0]!.matchAll(/<tr>([\s\S]*?)<\/tr>/g)]
  .map((tr) => [...tr[1]!.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((td) => td[1]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())).filter((cells) => cells.length);

it("시안 장면의 Trigger 인식·사용자 FSM 판단 줄 글이 확정 시안 앞 두 줄과 같다", () => {
  const trace = new HomeTrace("sketch", () => 5000, () => {});
  trace.userFsm({ observed_ms: 3000, trigger: "drinking started", rejected: [], state: "drinking ongoing",
    // 사용자 FSM 근거의 사람은 번호 없는 낱말로 온다(02 기록 /userfsm/happened evidence.subject "person")
    evidence: { subject: "person", relation: "mouth_on", object: "cup_1", change: "start" },
    happened: [{ t: 3000, kind: "move", trigger: "drinking started", from: "idle", to: "drinking ongoing" }] });
  expect(sketchRows.length).toBe(3);
  const shown = trace.snapshot().rows.map((r) => {
    const { name, input, output } = traceEnglish(r);
    return [r.kind, name, input && "parts" in input ? Object.values(input.parts).join(" ") : input?.text, output];
  });
  expect(shown).toEqual(sketchRows.slice(0, 2));
});
