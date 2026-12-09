// 저장소 scope: 런타임 폴더 하나(+ 학습 세션)가 한 Neo4j 안에서 쓰는 기록의 이름.
// 같은 폴더는 늘 같은 이름이다(실제 경로, Windows는 대소문자와 빗금을 맞춘다). 서버 잠금(src/server/lock.ts)도 같은 폴더를 한 서버만 쓰게 한다.
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { GraphStore } from "./graph.js";

export const DEFAULT_LEARNING_SESSION = "resident";
export const DAILY_HISTORY_MODE = "daily_history_mode";

export function runtimeScope(runtimeDir: string, session: string | null = DEFAULT_LEARNING_SESSION): string {
  mkdirSync(runtimeDir, { recursive: true });
  let dir = realpathSync.native(resolve(runtimeDir)).replace(/\\/g, "/");
  if (process.platform === "win32") dir = dir.toLowerCase();
  return session ? `${dir}#${createHash("sha256").update(session).digest("hex").slice(0, 16)}` : dir;
}

export async function runtimeLearningSession(graph: GraphStore, runtimeDir: string, requested?: string): Promise<string> {
  if (requested !== undefined) return requested;
  const meta = await graph.load(runtimeScope(runtimeDir, ""), "Meta");
  return meta.some(({ key }) => key === DAILY_HISTORY_MODE) ? "" : DEFAULT_LEARNING_SESSION;
}
