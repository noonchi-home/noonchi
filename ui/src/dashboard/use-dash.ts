import { useCallback, useEffect, useMemo, useReducer } from "react";
import type { ServerMessage } from "../../../src/contract/events.ts";
import { EMPTY_DASH, reduceDash, type DashData } from "./data";
import { createSeenStore } from "./masks";

type DashEvent = { message: ServerMessage; receivedMs: number };

function dashEvent(s: DashData, e: DashEvent): DashData {
  return reduceDash(s, e.message, e.receivedMs);
}

/**
 * /events 메시지를 대시보드 리듀서와 물체 모양 저장소에 전달한다.
 * seen 메시지는 초당 10번 오므로 리듀서에 넣지 않고 저장소에만 둔다: 대시보드 폰 칸의 마스크 층만 다시 그린다.
 * 저장소는 seen이 600ms 넘게 안 오거나 hello(다시 접속)가 오면 비운다.
 */
export function useDash() {
  const [dash, dispatch] = useReducer(dashEvent, EMPTY_DASH);
  const seen = useMemo(() => createSeenStore(), []);
  useEffect(() => () => seen.clear(), [seen]);
  const onMessage = useCallback((message: ServerMessage) => {
    if (message.type === "seen") {
      seen.set(message);
      return;
    }
    if (message.type === "hello") seen.clear();
    dispatch({ message, receivedMs: Date.now() });
  }, [seen]);
  return { dash, seen, onMessage };
}
