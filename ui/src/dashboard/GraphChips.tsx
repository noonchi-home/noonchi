import { Fragment, type ReactNode } from "react";
import { Status } from "../components/ui/status";
import type { TraceInput } from "./english";
import type { SceneAttribute } from "./scene-graph";

/** 장면 그래프 한 줄의 그래프 표현: 노드 칩 · 관계 칩(강조 칩) · 노드 칩, 근거 줄이면 시작/끝 표.
 *  장면 그래프 카드 줄과 Agent Trace INPUT 칸이 같이 쓴다. 대상이 빈 글이면(속성 관계) 대상 칩은 없다. */
export function GraphChips({ subject, relation, object, change, children }: { subject: string; relation: string; object: string; change?: string; children?: ReactNode }) {
  return <span data-graph-chips className="monitor-graph-chips">
    <Status data-graph-node>{subject}</Status>
    <Status variant="brand" data-graph-relation>{relation}</Status>
    {object && <Status data-graph-node>{object}</Status>}
    {change && <Status variant="delivery" data-graph-change>{change}</Status>}
    {children}
  </span>;
}

export function AttributeChips({ node, name, value }: SceneAttribute) {
  return <span data-graph-chips className="monitor-graph-chips">
    <Status data-graph-node>{node}</Status>
    <Status variant="brand" data-graph-attribute>{name}</Status>
    <small data-graph-mark>=</small>
    <Status data-graph-node data-graph-value>{value}</Status>
  </span>;
}

export function TraceInputChips({ input }: { input: TraceInput }) {
  if ("parts" in input) return <GraphChips {...input.parts} />;
  if ("attribute" in input) return <AttributeChips {...input.attribute} />;
  return <span className="monitor-graph-chips" data-graph-chips>
    {input.tokens.map(({ kind, value }, index) => <Fragment key={index}>
      {index > 0 && <span className="sr-only">{" · "}</span>}
      <Status data-trace-token={kind} data-graph-node={kind === "entity" || undefined}>{value}</Status>
    </Fragment>)}
  </span>;
}
