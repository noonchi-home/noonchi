// 판단 전 보기(B, src/act/look.ts tick)는 서버에서 대상이 없다(시나리오 우선, 11-28 B1·B14): 컵이 보이고 내용물을 몰라도
// 관찰 모드 LLM을 부르지 않아 Agent Trace에 각본에 없는 「관찰 방법 선택」·「근접 관찰」 줄이 생기지 않는다.
import { afterEach, expect, it } from "vitest";
import { fetchRetry } from "../src/shared/net.js";
import { cupSession } from "./helpers/cup-session.js";
import { isObserving } from "./helpers/observer.js";

let close: (() => Promise<void>) | undefined;
afterEach(async () => { await close?.(); close = undefined; });

it("컵이 보이고 내용물을 몰라도 판단 전 보기가 관찰 모드를 부르지 않고 관찰 방법 선택 줄이 없다", async () => {
  const s = await cupSession();
  close = s.close;
  const until = Date.now() + 8000;
  await s.pump(() => Date.now() > until);
  const status = (await (await fetchRetry(`${s.srv.url}/api/brain`)).json()) as { look: { calls: number } };
  expect(status.look.calls).toBe(0);
  expect(s.fake.requests.filter((r) => isObserving(r.body))).toEqual([]);
  const rows = s.dash.filter((m) => m.type === "trace").flatMap((m) => m.rows as { name: string }[]);
  expect(rows.filter((r) => r.name === "관찰 방법 선택" || r.name === "근접 관찰")).toEqual([]);
}, 30_000);
