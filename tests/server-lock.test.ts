import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ServerLockError, acquireServerLock, serverLockPath, type HeldServerLock } from "../src/server/lock.js";
import { startServer, type RunningServer } from "../src/server/start.js";

const dirs: string[] = [];
const servers: RunningServer[] = [];
const locks: HeldServerLock[] = [];
const kids: ChildProcess[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "rt-lock-"));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  // 자식 프로세스가 끝난 뒤에 폴더를 지운다(열린 파일이 남아 있으면 Windows는 지우지 못한다)
  for (const k of kids.splice(0)) {
    if (k.exitCode === null && k.signalCode === null) {
      const done = new Promise((ok) => k.once("exit", ok));
      k.kill("SIGKILL");
      await done;
    }
  }
  while (servers.length) await servers.pop()!.close();
  while (locks.length) locks.pop()!.release();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const start = async (runtime: string, extra: Record<string, string> = {}) => {
  const srv = await startServer({ env: {
    HUB: "memory", PORT: "0", RUNTIME_DIR: runtime, REFLECT_AT: "off", NEO4J_URL: "memory:",
    VLM_BASE_URL: "http://127.0.0.1:9/v1", PAM_LLM_BASE_URL: "http://127.0.0.1:9/v1", OPENAI_BASE_URL: "http://127.0.0.1:9/v1", ...extra,
  }, log: () => {} });
  servers.push(srv);
  return srv;
};
const hold = (dir: string) => {
  const l = acquireServerLock(dir);
  locks.push(l);
  return l;
};
/** 지금 그 폴더 잠금을 잡을 수 있는가(잡았다가 바로 놓는다). */
const free = (dir: string): boolean => {
  try {
    acquireServerLock(dir).release();
    return true;
  } catch (e) {
    if (e instanceof ServerLockError) return false;
    throw e;
  }
};
const BUSY = /이 폴더를 쓰는 서버가 이미 있어요/;

describe("서버 잠금(RUNTIME_DIR/server.lock)", () => {
  it("같은 폴더를 두 번 잡으면 두 번째는 멈춘다. 놓으면 파일이 지워져 바로 다시 잡는다", () => {
    const dir = tempDir();
    const first = hold(dir);
    expect(() => acquireServerLock(dir)).toThrow(ServerLockError);
    expect(() => acquireServerLock(dir)).toThrow(BUSY);
    first.release();
    first.release();
    expect(existsSync(serverLockPath(dir))).toBe(false);
    expect(free(dir)).toBe(true);
  });

  it("죽은 프로세스의 잠금에 두 자식이 동시에 도전해도 한 자식만 잡는다", async () => {
    const dir = tempDir();
    const exited = spawn(process.execPath, ["-e", "process.exit(0)"]);
    const pid = exited.pid;
    await once(exited,"exit");
    writeFileSync(serverLockPath(dir), JSON.stringify({ pid, host:hostname(), at:Date.now() }));
    const code = `
      import { once } from "node:events";
      import { acquireServerLock, ServerLockError } from "./src/server/lock.ts";
      console.log("ready");
      await once(process.stdin,"data");
      try {
        acquireServerLock(process.argv[1]);
        console.log("held");
        setInterval(() => {},1000);
      } catch (error) {
        if (!(error instanceof ServerLockError)) throw error;
        console.log("busy");
      }
    `;
    const children = Array.from({ length:2 }, () => {
      const child = spawn(process.execPath,["--import","tsx","--input-type=module","-e",code,dir],{ stdio:["pipe","pipe","inherit"] });
      kids.push(child);
      return child;
    });
    await Promise.all(children.map(child => once(child.stdout,"data")));
    const results = children.map(async child => {
      const answer = once(child.stdout,"data");
      child.stdin.end("start");
      return String((await answer)[0]).trim();
    });
    expect((await Promise.all(results)).sort()).toEqual(["busy","held"]);
    expect(free(dir)).toBe(false);
  }, 15_000);

  it("정션(심볼릭 링크)·대소문자가 다른 경로로 열어도 같은 잠금이다", () => {
    const dir = tempDir();
    hold(dir);
    const link = `${dir}-link`;
    symlinkSync(dir, link, process.platform === "win32" ? "junction" : "dir");
    dirs.push(link);
    expect(free(link)).toBe(false);
    if (process.platform === "win32") expect(free(dir.toUpperCase())).toBe(false);
  });

  it("잠금이 잡혀 있으면(시연 준비가 쥔 동안) 서버 시작을 기록 DB를 열기 전에 멈춘다", async () => {
    const runtime = tempDir();
    hold(runtime);
    await expect(start(runtime)).rejects.toThrow(BUSY);
    expect(existsSync(join(runtime, "noonchi.db"))).toBe(false);
  });

  it("같은 폴더의 두 번째 서버는 멈추고, 첫 서버를 끄면 바로 다시 뜬다. 다른 폴더 서버는 같이 뜬다", async () => {
    const runtime = tempDir();
    await start(runtime);
    await expect(start(runtime)).rejects.toThrow(BUSY);
    expect((await start(tempDir())).port).toBeGreaterThan(0);
    await servers.shift()!.close();
    expect(free(runtime)).toBe(true);
    await start(runtime);
    expect(free(runtime)).toBe(false);
  }, 60_000);

  it("시작이 실패하면 잠금을 놓는다", async () => {
    const runtime = tempDir();
    await expect(start(runtime, { HOME_ID: "no_such_home" })).rejects.toThrow(/없는 집입니다/);
    expect(free(runtime)).toBe(true);
  }, 60_000);

  it("서버 프로세스를 강제 종료하면 죽은 잠금 소유자를 확인해 같은 폴더로 바로 다시 뜬다", async () => {
    const runtime = tempDir();
    const kid = spawn(process.execPath, ["--import", "tsx", join("tests", "helpers", "server-child.ts"), runtime], { stdio: ["ignore", "pipe", "inherit"] });
    kids.push(kid);
    await new Promise<void>((ok, fail) => {
      let out = "";
      kid.stdout!.on("data", (d) => { out += String(d); if (/up \d+/.test(out)) ok(); });
      kid.once("exit", (code) => fail(new Error(`자식 서버가 끝났어요(${code}): ${out}`)));
    });
    expect(free(runtime)).toBe(false);
    await expect(start(runtime)).rejects.toThrow(BUSY);
    const exited = new Promise((ok) => kid.once("exit", ok));
    kid.kill("SIGKILL");
    await exited;
    expect(free(runtime)).toBe(true);
    await start(runtime);
  }, 90_000);
});
