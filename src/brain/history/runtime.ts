// 런타임 폴더의 기록 DB를 연다(스크립트 · 시험): 서버와 같은 scope(src/store/scope.ts)로 저장소(NEO4J_URL, vitest 안은 memory:)에서 불러온다.
// 직접 쓰기는 커밋마다 저장하고, close가 남은 저장을 기다린 뒤 연결을 닫는다. 서버가 그 폴더를 쓰는 동안에는 쓰지 않는다(서버 잠금을 먼저 잡는다).
import { graphConfig, openGraph, type GraphStore } from "../../store/graph.js";
import { runtimeLearningSession, runtimeScope } from "../../store/scope.js";
import { HistoryDb, historyTzMinutes } from "./db.js";

export interface RuntimeHistory { db: HistoryDb; graph: GraphStore; scope: string; close(): Promise<void> }

export async function openRuntimeHistory(runtimeDir: string, o: { env?: Record<string, string | undefined>; session?: string | null; offsetMinutes?: number; log?: (line: string) => void } = {}): Promise<RuntimeHistory> {
  const env = o.env ?? process.env;
  const tz = o.offsetMinutes ?? historyTzMinutes(env);
  const graph = await openGraph(graphConfig(env));
  try {
    const session = await runtimeLearningSession(graph, runtimeDir, o.session === undefined ? env.NOONCHI_LEARNING_SESSION?.trim() : o.session ?? "");
    const scope = runtimeScope(runtimeDir, session);
    const db = await HistoryDb.load(graph, scope, tz, { log: o.log });
    return {
      db, graph, scope,
      close: async () => {
        try {
          await db.flush();
        } finally {
          try { await db.close(); } finally { await graph.close(); }
        }
      },
    };
  } catch (e) {
    await graph.close();
    throw e;
  }
}

/** 런타임 폴더의 기록을 열어 fn을 돌리고 저장한 뒤 닫는다. */
export async function withRuntimeHistory<T>(runtimeDir: string, fn: (db: HistoryDb) => T | Promise<T>, o: Parameters<typeof openRuntimeHistory>[1] = {}): Promise<T> {
  const h = await openRuntimeHistory(runtimeDir, o);
  try { return await fn(h.db); } finally { await h.close(); }
}
