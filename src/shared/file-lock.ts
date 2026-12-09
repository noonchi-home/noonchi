import { createHash, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";

export class FileLockError extends Error {}
export interface HeldFileLock { release(): void }

function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

const host = hostname();

function readOwner(path: string): string | undefined {
  try { return readFileSync(path, "utf8"); }
  catch (error) { if (!hasCode(error, "ENOENT")) throw error; }
}

function isDead(raw: string): boolean {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { return false; }
  if (typeof parsed !== "object" || parsed === null || !("pid" in parsed) || !("host" in parsed) || parsed.host !== host) return false;
  const { pid } = parsed;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0 || pid > 2_147_483_647) return false;
  try { process.kill(pid, 0); }
  catch (error) { return hasCode(error, "ESRCH"); }
  return false;
}

function claim(path: string): HeldFileLock {
  const token = randomUUID();
  const raw = JSON.stringify({ pid: process.pid, host, at: Date.now(), token });
  for (;;) {
    const current = readOwner(path);
    if (current !== undefined) {
      if (!isDead(current)) throw new FileLockError(`이미 사용 중인 잠금입니다(${path})`);
      // Serialize removal of this particular dead owner, then check it still owns the path.
      // A dead reaper is handled the same way, without letting another reaper unlink a new owner.
      const name = createHash("sha256").update(path).update("\0").update(current).digest("hex").slice(0, 32);
      const reaper = claim(join(dirname(path), `.noonchi-lock-${name}.reap`));
      try { if (readOwner(path) === current) unlinkSync(path); }
      finally { reaper.release(); }
    }

    const temp = `${path}.${token}.tmp`;
    writeFileSync(temp, raw, { flag: "wx", flush: true });
    try {
      // Publish a complete owner record atomically. A crash can never leave a half-written owner.
      linkSync(temp, path);
    } catch (error) {
      if (hasCode(error, "EEXIST")) continue;
      throw error;
    } finally {
      unlinkSync(temp);
    }
    let released = false;
    return { release() {
      if (released) return;
      if (readOwner(path) === raw) unlinkSync(path);
      released = true;
    } };
  }
}

export function acquireFileLock(path: string): HeldFileLock {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const actual = join(realpathSync.native(dir), basename(path));
  return claim(process.platform === "win32" ? actual.toLowerCase() : actual);
}
