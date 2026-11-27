// 관찰 학습(시연 첫 학습 · 더 배우기): 켜면 NOONCHI는 판단·기록만 하고 돕지 않는다. 서버 메모리 값이라 서버를 다시 켜면 꺼진다.
import { HttpError } from "./app.js";

export class Learning {
  private on = false;
  private readonly subs = new Set<(on: boolean) => void>();
  get(): boolean { return this.on; }
  /** 바뀌었으면 true. */
  set(on: boolean): boolean {
    if (on === this.on) return false;
    this.on = on;
    for (const cb of [...this.subs]) cb(on);
    return true;
  }
  subscribe(cb: (on: boolean) => void): () => void {
    this.subs.add(cb);
    return () => { this.subs.delete(cb); };
  }
}

/** POST /api/learning 몸 → 켤지. 틀리면 HttpError 400. */
export function learningBody(body: unknown): boolean {
  const on = (body as { on?: unknown } | null)?.on;
  if (typeof on !== "boolean") throw new HttpError(400, "on은 true나 false여야 해요.");
  return on;
}
