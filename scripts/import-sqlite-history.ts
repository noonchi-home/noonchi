import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, linkSync, openSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import dotenv from "dotenv";
import { z } from "zod";
import { HISTORY_SPECS } from "../src/brain/history/db.js";
import { MANUAL_SPECS, USER_FSM_SPECS } from "../src/brain/manual/store.js";
import { acquireServerLock } from "../src/server/lock.js";
import { graphConfig, openGraph } from "../src/store/graph.js";
import { toNodes, type TableSpec } from "../src/store/persist.js";
import { DAILY_HISTORY_MODE, DEFAULT_LEARNING_SESSION, runtimeScope } from "../src/store/scope.js";
import type { Change, Row } from "../src/store/tables.js";

const HISTORY_KEYS: Record<string, readonly string[]> = {
  meta: ["key"], events: ["id"], memories: ["version"], photos: ["id"], device_last: ["id"],
  assistance_seen: ["home", "boot", "home_epoch", "attempt_id"], beer_rules: ["version"], assistance_nights: ["day"],
  intervention_preferences: ["home", "user", "action", "context", "origin_id"],
  intervention_policy: ["home", "user", "action", "context", "applies_day", "version"],
  cup_answers: ["home", "resident"], day_skips: ["at_ms"],
};
const HISTORY_JSON: Record<string, string> = {
  events: "data", memories: "memory", device_last: "twin", beer_rules: "rules", assistance_nights: "result", intervention_policy: "policy",
};
const LEARNING_KEYS: Record<string, readonly string[]> = {
  manual_entries: ["home", "session", "seq"], manual_versions: ["home", "session", "kind", "version"],
  manual_click_aliases: ["home", "session", "event_key"], manual_dispatches: ["home", "session", "decision_id"],
  userfsm_records: ["home", "seq"], userfsm_versions: ["home", "version"],
};
const keyPart = z.union([z.string(), z.number()]);
const manualScope = z.tuple([z.string(), z.string()]);
const text = z.string();

function readLegacy<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return read(db); } finally { db.close(); }
}

function readChanges(db: DatabaseSync, specs: readonly TableSpec[]): Change[] {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
  const present = new Set(tables.map(({ name }) => name));
  const changes: Change[] = [];
  for (const { table } of specs) {
    if (!present.has(table) || table === "photo_deletions") continue;
    const fields = HISTORY_KEYS[table] ?? LEARNING_KEYS[table];
    if (!fields) throw new Error(`가져오기 열쇠를 정해야 합니다 (${table})`);
    for (const legacy of db.prepare(`SELECT * FROM ${table}`).iterate()) {
      const row: Row = { ...legacy };
      const jsonField = HISTORY_JSON[table];
      if (jsonField && row[jsonField] !== null) row[jsonField] = JSON.parse(text.parse(row[jsonField]));
      if (table.startsWith("manual_")) {
        const [home, session] = manualScope.parse(JSON.parse(text.parse(row.scope)));
        delete row.scope;
        Object.assign(row, { home, session });
      }
      const parts = fields.map((field) => keyPart.parse(row[field]));
      const key = parts.length === 1 ? String(parts[0]) : JSON.stringify(parts);
      if (table === "intervention_preferences") {
        row.atMs = row.at_ms;
        row.originId = row.origin_id;
        delete row.at_ms;
        delete row.origin_id;
      }
      if (table === "cup_answers") row.single_demo ??= 0;
      if (table === "manual_dispatches") row.selection_seq ??= null;
      changes.push({ table, key, row });
    }
  }
  return changes;
}

async function importHistory(source: string, runtime: string, options: { namedSession?: string; historyFile?: string; replace: boolean }): Promise<void> {
  const session = (options.namedSession ?? DEFAULT_LEARNING_SESSION).trim();
  const config = graphConfig(process.env);
  if (config.url === "memory:") throw new Error("기록을 옮기려면 실행 중인 Neo4j의 NEO4J_URL을 지정하세요");
  const files = { history: join(source, "noonchi.db"), manual: join(source, "manual-learning.db"), fsm: join(source, "userfsm.db") };
  if (options.historyFile) {
    files.history = resolve(options.historyFile);
    if (!existsSync(files.history)) throw new Error(`가져올 기록 파일이 없어요 (${files.history})`);
  } else if (session) {
    const hash = createHash("sha256").update(session).digest("hex");
    const scopedHistory = join(source, "manual-sessions", hash, "noonchi.db");
    if (existsSync(scopedHistory)) files.history = scopedHistory;
    else if (options.namedSession !== undefined && existsSync(files.history)) {
      throw new Error(`세션 ${session}에 해당하는 기록 파일이 없어요. ${files.history}를 이 세션에 옮기려면 --history-file을 지정하세요`);
    }
  }
  const inputs = [
    { file: files.history, specs: HISTORY_SPECS }, { file: files.manual, specs: MANUAL_SPECS }, { file: files.fsm, specs: USER_FSM_SPECS },
  ].filter(({ file }) => existsSync(file));
  if (!inputs.length) throw new Error(`가져올 SQLite 기록 파일이 없어요 (${source})`);
  const lock = acquireServerLock(runtime);
  try {
    const scope = runtimeScope(runtime, session);
    const nodes = inputs.flatMap(({ file, specs }) => {
      const changes = readLegacy(file, (db) => readChanges(db, specs));
      return toNodes(specs, specs === MANUAL_SPECS ? changes.filter(({ row }) => row?.session === session) : changes);
    });
    if (!nodes.length) throw new Error("가져올 기록이 없어요");
    if (!session) nodes.push({ label: "Meta", key: DAILY_HISTORY_MODE, props: { key: DAILY_HISTORY_MODE, value: "1" } });
    const graph = await openGraph(config);
    try {
      const replacing = new Set(inputs.flatMap(({ specs }) => specs.map(({ label }) => label)));
      const stored = await Promise.all([...HISTORY_SPECS, ...MANUAL_SPECS, ...USER_FSM_SPECS].map(async ({ label }) =>
        (await graph.load(scope, label)).map(({ key }) => ({ label, key, props: null }))));
      const existing = stored.flat();
      if (existing.length && !options.replace) throw new Error(`이 범위에 이미 기록이 있어요 (${scope}). 덮어쓰려면 --replace를 지정하세요`);
      await graph.save(scope, [...existing.filter(({ label }) => replacing.has(label)), ...nodes]);
      console.log(`Neo4j에 기록 ${nodes.length}개를 옮겼어요. 범위 ${scope}`);
    } finally { await graph.close(); }
  } finally { lock.release(); }
}

function* footageLines(db: DatabaseSync): Generator<unknown> {
  const source = db.prepare("SELECT identity, numerator, denominator, total, complete FROM source WHERE id = 1").get();
  if (!source) throw new Error("영상 체크포인트의 원본 정보가 없어요");
  const frames = db.prepare("SELECT frame_index, pts FROM frames ORDER BY frame_index").all();
  if (frames.length !== source.total || frames.some(({ frame_index }, i) => frame_index !== i)) throw new Error("영상 프레임 번호가 이어지지 않아요");
  yield { kind: "source", identity: JSON.parse(text.parse(source.identity)), numerator: source.numerator, denominator: source.denominator, pts: frames.map(({ pts }) => pts) };
  for (const { first, last, result } of db.prepare("SELECT first, last, result FROM blocks ORDER BY first").iterate()) {
    yield { kind: "block", first, last, result: JSON.parse(text.parse(result)), complete: source.complete === 1 && Number(last) + 1 === source.total };
  }
}

function exportJsonl(source: string, footage: boolean): void {
  const target = source.slice(0, source.length - extname(source).length) + ".jsonl";
  const temp = join(dirname(target), `.import-${randomUUID()}.tmp`);
  const fd = openSync(temp, "wx");
  try {
    try {
      readLegacy(source, (db) => {
        const lines = footage ? footageLines(db) : db.prepare("SELECT arrival, arrival_ms, stamp, topic, msg, raw FROM bag ORDER BY arrival").iterate();
        for (const line of lines) writeFileSync(fd, `${JSON.stringify(line)}\n`);
      });
      fsyncSync(fd);
    } finally { closeSync(fd); }
    linkSync(temp, target);
    console.log(`녹화를 옮겼어요 (${target})`);
  } finally { rmSync(temp, { force: true }); }
}

dotenv.config({ quiet: true });
const { values } = parseArgs({ options: {
  source: { type: "string" }, runtime: { type: "string" }, session: { type: "string" }, replace: { type: "boolean" }, "history-file": { type: "string" },
  bag: { type: "string" }, footage: { type: "string" },
} });
if ([values.source, values.bag, values.footage].filter(Boolean).length !== 1) {
  throw new Error("사용법: npx tsx scripts/import-sqlite-history.ts --source DIR [--runtime DIR] [--session NAME] [--history-file FILE] [--replace] 또는 --bag FILE / --footage FILE");
}
if (values.source) {
  await importHistory(resolve(values.source), resolve(values.runtime ?? values.source), {
    namedSession: values.session ?? process.env.NOONCHI_LEARNING_SESSION, historyFile: values["history-file"], replace: values.replace ?? false,
  });
} else if (values.bag || values.footage) {
  exportJsonl(resolve(values.bag ?? values.footage!), !!values.footage);
}
