import { readFileSync } from "node:fs";
import { join } from "node:path";
import { acquireFileLock, FileLockError, type HeldFileLock } from "../shared/file-lock.js";

export { acquireFileLock } from "../shared/file-lock.js";

export class ServerLockError extends Error {}
export type HeldServerLock = HeldFileLock;

export const serverLockPath = (runtimeDir: string): string => join(runtimeDir, "server.lock");
export const restoreNeededPath = (runtimeDir: string): string => join(runtimeDir, "RESTORE_NEEDED.json");

export function restoreNeeded(runtimeDir: string): string | null {
  const path = restoreNeededPath(runtimeDir);
  let backup = "";
  try {
    const marker: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof marker === "object" && marker && "backup" in marker) backup = String(marker.backup ?? "");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return null;
  }
  return `--fresh 복구가 덜 끝났어요: ${path}${backup ? ` (백업 ${backup})` : ""}. 백업의 항목을 이 폴더로 옮긴 뒤 표시 파일을 지우세요`;
}

export function acquireServerLock(runtimeDir: string): HeldServerLock {
  try { return acquireFileLock(serverLockPath(runtimeDir)); }
  catch (error) {
    if (error instanceof FileLockError) {
      throw new ServerLockError(`이 폴더를 쓰는 서버가 이미 있어요(${runtimeDir}). 그 서버를 끈 뒤 다시 켜세요`, { cause: error });
    }
    throw error;
  }
}
