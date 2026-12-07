import type { ReactNode } from "react";
import { WORDS } from "./words";

export function MonitorLayout({ summary, stage, evidence }: {
  summary: ReactNode;
  stage?: ReactNode;
  evidence: ReactNode;
}) {
  return <div className="monitor-workspace" data-system-state>
    <div role="group" aria-label={WORDS.system.title} className="monitor-summary">
      {summary}
    </div>
    {stage}
    <aside aria-label="관찰 및 실행 기록" className="monitor-evidence">
      {evidence}
    </aside>
  </div>;
}
