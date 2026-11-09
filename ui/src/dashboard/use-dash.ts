import { useCallback, useEffect, useReducer, useState } from "react";
import type { ServerMessage } from "../../../src/contract/events.ts";
import { BOX_TTL_MS, EMPTY_DASH, liveBoxes, reduceDash, type DashData } from "./data";

type DashEvent = { type: "message"; message: ServerMessage; now: number };

function dashEvent(s: DashData, e: DashEvent): DashData {
  return reduceDash(s, e.message, e.now);
}

/**


 */
export function useDash() {
  const [dash, dispatch] = useReducer(dashEvent, EMPTY_DASH);
  const [now, setNow] = useState(() => Date.now());
  const onMessage = useCallback((message: ServerMessage) => dispatch({ type: "message", message, now: Date.now() }), []);
  const at = dash.boxes?.at ?? null;
  const live = at !== null && now - at <= BOX_TTL_MS;
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live, at]);
  const boxes = live && at !== null ? liveBoxes(dash, Math.max(now, at)) : [];
  return { dash, boxes, onMessage };
}
