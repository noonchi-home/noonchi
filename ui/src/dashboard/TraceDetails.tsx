import type { TraceRow } from "../../../src/contract/trace";
import type { WorldChangeKind } from "../../../src/contract/world";
import { CLASSES, STATES } from "../../../src/world/vocab";

const statuses: Record<TraceRow["state"], string> = {
  pending: "진행 중", done: "완료", failed: "실패", cancelled: "취소",
};

const sources = new Map([
  ["world_change", "World State"], ["photo", "카메라 사진"], ["phone_answer", "사용자 응답"],
  ["hub", "기기 허브"], ["history", "관찰 기록"], ["handoff", "전달 확인"],
]);

const changes: Partial<Record<WorldChangeKind, string>> = {
  appeared: "대상 등장", gone: "대상 사라짐", out_of_view: "시야에서 벗어남", back_in_view: "시야에 다시 들어옴",
  person_appeared: "사람 보임", person_gone: "사람 안 보임", person_room: "사람의 방 이동",
};

function targetLabel(id: string | undefined) {
  if (!id) return;
  for (const [key, entry] of Object.entries(CLASSES)) {
    if (key === id) return entry.label;
    if (!id.startsWith(key + "_")) continue;
    const suffix = id.slice(key.length + 1);
    if (/^\d+$/.test(suffix)) return `${entry.label} ${suffix}`;
    if (entry.role === "fixture" && suffix) return entry.label;
  }
}

export function TraceDetails({ row, cause }: { row: TraceRow; cause?: TraceRow }) {
  const observation = row.observation;
  const evidence = row.refs.evidence;
  const subject = observation?.subject ?? row.refs.object_id ?? evidence?.subjectId;
  const target = targetLabel(subject);
  const source = observation ? "World State" : evidence && sources.get(evidence.source);
  const observed = observation?.state ? STATES[observation.state].label : observation && changes[observation.kind];
  return <dl className="monitor-trace-detail" aria-label="Trace 상세">
    <div><dt>처리 상태</dt><dd data-trace-state={row.state}>{statuses[row.state]}</dd></div>
    {target && <div><dt>대상</dt><dd data-trace-target>{target}</dd></div>}
    {source && <div><dt>근거 출처</dt><dd data-trace-source>{source}</dd></div>}
    {observed && <div><dt>관찰값</dt><dd data-trace-observation>{observed}</dd></div>}
    {cause && <div className="monitor-trace-cause"><dt>선행 기록</dt>
      <dd data-trace-cause>{cause.name}{cause.output && " · " + cause.output}</dd></div>}
  </dl>;
}
