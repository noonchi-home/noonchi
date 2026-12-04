import { Status } from "../components/ui/status";
import type { SceneAttribute } from "./scene-graph";

/** 장면 그래프 한 줄의 그래프 표현: 노드 칩 · 관계 칩(강조 칩) · 노드 칩, 근거 줄이면 시작/끝 표.
 *  장면 그래프 카드 줄과 Agent Trace INPUT 칸이 같이 쓴다(대시보드 오른쪽 열 시안 2026-12-03). 대상이 빈 글이면(속성 관계) 대상 칩은 없다. */
export function GraphChips({ subject, relation, object, change }: { subject: string; relation: string; object: string; change?: string }) {
  return <span data-graph-chips className="monitor-graph-chips">
    <Status data-graph-node>{subject}</Status>
    <Status variant="brand" data-graph-relation>{relation}</Status>
    {object && <Status data-graph-node>{object}</Status>}
    {change && <Status variant="delivery" data-graph-change>{change}</Status>}
  </span>;
}

/** 장면 그래프 속성 줄: 노드 칩 · 「.」 · 속성 칩(강조 칩) · 「=」 · 값 칩(노드 칩 모양). 「.」 · 「=」는 칩이 아닌 작은 글이다(사용자 12-04). */
export function AttributeChips({ node, name, value }: SceneAttribute) {
  return <span data-graph-chips className="monitor-graph-chips">
    <Status data-graph-node>{node}</Status>
    <small data-graph-mark>.</small>
    <Status variant="brand" data-graph-attribute>{name}</Status>
    <small data-graph-mark>=</small>
    <Status data-graph-node>{value}</Status>
  </span>;
}
