import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { z } from "zod";
import { repoPath } from "../shared/paths.js";
import type { KeywordFrame, KeywordWorker } from "./photo-keywords.js";

const response = z.object({ at_ms: z.number().int().nonnegative(), text: z.string().nullable(), judgment_ms: z.number().int().nonnegative().optional() });
const failure = z.object({ error: z.string() });
type Response = z.infer<typeof response>;
type Pending = { at: number; resolve: (value: Response) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
type Process = { child: ChildProcessWithoutNullStreams; closed: Promise<void>; pending?: Pending };

export class PhotoKeywordWorker implements KeywordWorker {
  private process: Process | undefined;
  private closed = false;

  constructor(private readonly o: { command: string; args: string[]; env?: NodeJS.ProcessEnv; log: (message: string) => void }) {}

  async analyze(frame: KeywordFrame): Promise<Response> {
    if (this.closed) throw new Error("photo keyword worker is closed");
    const process = this.process ??= this.start();
    if (process.pending) throw new Error("photo keyword worker is processing another frame");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(process, new Error("photo keyword worker timed out")), 120_000);
      process.pending = { at: frame.at_ms, resolve, reject, timer };
      process.child.stdin.write(JSON.stringify(frame) + "\n", (e) => { if (e) this.fail(process, e); });
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    const process = this.process;
    if (!process) return;
    this.fail(process, new Error("photo keyword worker closed"));
    await process.closed;
  }

  private start(): Process {
    const child = spawn(this.o.command, this.o.args, { env: this.o.env, windowsHide: true, stdio: "pipe" });
    const process: Process = { child, closed: new Promise(resolve => child.once("close", () => resolve())) };
    child.once("error", error => this.fail(process, error));
    child.once("close", (code, signal) => this.fail(process, new Error(`photo keyword worker exited (${code ?? signal})`)));
    child.stdin.on("error", error => this.fail(process, error));
    createInterface({ input: child.stderr }).on("line", line => this.o.log(`[photo-keywords] ${line}`));
    createInterface({ input: child.stdout }).on("line", line => this.receive(process, line));
    return process;
  }

  private receive(process: Process, line: string): void {
    const pending = process.pending;
    if (!pending) return;
    try {
      const raw: unknown = JSON.parse(line);
      const error = failure.safeParse(raw);
      if (error.success) throw new Error(error.data.error);
      const parsed = response.safeParse(raw);
      if (!parsed.success || parsed.data.at_ms !== pending.at || (parsed.data.judgment_ms ?? pending.at) > pending.at)
        throw new Error("invalid photo keyword worker response");
      clearTimeout(pending.timer);
      delete process.pending;
      pending.resolve(parsed.data);
    } catch (e) {
      this.fail(process, e instanceof Error ? e : new Error(String(e)));
    }
  }

  private fail(process: Process, error: Error): void {
    if (this.process === process) {
      this.process = undefined;
      process.child.kill();
    }
    if (process.pending) {
      clearTimeout(process.pending.timer);
      process.pending.reject(error);
      delete process.pending;
    }
  }
}

export function createPhotoKeywordWorker(env: NodeJS.ProcessEnv, log: (message: string) => void): KeywordWorker {
  return new PhotoKeywordWorker({ command: env.PHOTO_KEYWORDS_PYTHON?.trim() || "python",
    args: ["-u", repoPath("services/photo-keywords/worker.py")], env: { ...process.env, ...env, PYTHONIOENCODING: "utf-8" }, log });
}
