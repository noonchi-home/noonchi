// API 경로: 말 요청 에이전트(대화).
import { newSessionId } from "../../agent/index.js";
import { HttpError, readJson, type RouteKit } from "./kit.js";
import { headWithin } from "../../shared/cut.js";

export function agentRoutes({ route, agent }: RouteKit): void {
  route("POST", /^\/api\/agent\/chat$/, async (req) => {
    if (!agent) throw new HttpError(503, "에이전트가 설정되지 않았습니다.");
    const body = await readJson(req);
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) throw new HttpError(400, "message(보낼 말)가 필요합니다.");
    if (message.length > 2000) throw new HttpError(400, "message가 너무 깁니다(최대 2000자).");
    const sessionId = typeof body.sessionId === "string" && body.sessionId.trim() ? headWithin(body.sessionId.trim(), 100) : newSessionId();
    return agent.chat(sessionId, message);
  });
}
