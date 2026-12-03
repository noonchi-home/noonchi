// 밤 자기반성 화면 입구: /night/?src=<세션 기록 JSON 주소>&night=<1부터>. 세션 기록은 FSM 판본과 촬영 기록(night-view.ts SessionRecord)이다.
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "../styles.css";
import { NightReflection } from "./NightReflection";
import { nightView, type NightView, type SessionRecord } from "./night-view";

function Page() {
  const q = new URLSearchParams(location.search);
  const [view, setView] = useState<NightView | null>(null);
  useEffect(() => {
    void fetch(q.get("src") ?? "").then((r) => r.json() as Promise<SessionRecord>).then((s) => setView(nightView(s, Number(q.get("night")))));
  }, []);
  return view ? <NightReflection view={view} /> : null;
}

createRoot(document.getElementById("root")!).render(<StrictMode><Page /></StrictMode>);
