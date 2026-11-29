import { z } from "zod";
import { StaleManualCursor } from "../../brain/index.js";
import { MANUAL_SIGNALS } from "../../shared/manual-learning.js";
import { HttpError, readJson, type RouteKit } from "./kit.js";

const id = z.string().trim().min(1).max(512);
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const observation = z.strictObject({
  atMs: integer, scene: id, actor: z.enum(["resident","performer","agent","device","unknown"]), signal: z.enum(MANUAL_SIGNALS),
  target: id, timerId: z.string().max(2048).optional(),
  evidence: z.strictObject({ ref: id, offsetMs: integer, medium: z.enum(["phone","device","video","external","simulated","clock"]) }),
}).refine(o => o.signal === "timeout" ? !!o.timerId && o.evidence.medium === "clock" : o.timerId === undefined)
  .refine(o => o.signal !== "cup_carried" || o.actor === "resident" || o.actor === "performer" || o.actor === "agent");
const request = z.strictObject({ requestId: id, expectedSeq: integer });
const restore = request.extend({ versions: z.strictObject({ fsm: integer, policy: integer }) });

export function manualRoutes({ opts, route }: RouteKit): void {
  const store = () => {
    if (!opts.manual) throw new HttpError(404, "수동 학습 세션이 열려 있지 않습니다.");
    return opts.manual;
  };
  const checked = <T>(f: () => T) => {
    try { return f(); } catch (error) {
      if (error instanceof StaleManualCursor) throw new HttpError(409, error.message);
      if (error instanceof z.ZodError) throw new HttpError(400, "학습 기록의 값이나 시점을 확인하세요.");
      throw error;
    }
  };
  route("GET", /^\/api\/manual-learning$/, async (_req, url) => {
    const raw = url.searchParams.get("seq");
    const seq = raw === null ? undefined : checked(() => z.string().regex(/^\d+$/).transform(Number).pipe(integer).parse(raw));
    return checked(() => store().snapshot(seq));
  });
  route("POST", /^\/api\/manual-learning\/observation$/, async req => {
    const body = await readJson(req);
    return checked(() => store().observe(observation.parse(body), false));
  });
  route("POST", /^\/api\/manual-learning\/reflect$/, async req => {
    const body = await readJson(req);
    return checked(() => {
      const {requestId, expectedSeq} = request.parse(body);
      return store().reflect(requestId, expectedSeq, Date.now());
    });
  });
  route("POST", /^\/api\/manual-learning\/restore$/, async req => {
    const body = await readJson(req);
    return checked(() => {
      const {requestId, expectedSeq, versions} = restore.parse(body);
      return store().restore(requestId, expectedSeq, versions, Date.now());
    });
  });
}
