// 대시보드 「시스템 상태」 칸: 사람 상태 FSM · 에이전트 판단 · 로봇 동작 세 줄을 위에서 아래로, 줄 안에서는 상태가 왼쪽에서 오른쪽으로.
// 지금 상태는 brand 칩, 방금 전이는 진한 선, 갈 수 있는 다음 길은 옅은 가는 선(점선은 반성 화면의 후보라 쓰지 않는다). 부품은 Status · LineDrawSvg만.
import { LineDrawSvg, type LineTone } from "../components/ui/line-draw-svg";
import { Status } from "../components/ui/status";
import type { SystemStateView } from "./system-state";
import { WORDS } from "./words";

const ARROW = "M1,7 L37,7 M31,2 L37,7 L31,12";

function Arrow({ tone, width }: { tone: LineTone; width: number }) {
  return <span data-arrow={tone} className="relative inline-block h-[14px] w-[38px] shrink-0">
    <LineDrawSvg width={38} height={14} className="absolute inset-0 h-full w-full" path={ARROW} tone={tone} strokeWidth={width} />
  </span>;
}

function Row({ name, children }: { name: string; children: React.ReactNode }) {
  return <div data-row={name} className="flex min-w-0 flex-wrap items-center gap-2">
    <Status>{name}</Status>
    {children}
  </div>;
}

export function SystemStatePane({ state }: { state: SystemStateView }) {
  const { person, agent, robot } = state;
  const R = WORDS.system.rows;
  return <div data-system-state className="flex h-full flex-col justify-around gap-3 p-3">
    <Row name={R.person}>
      {person.prev && <><Status data-chip="prev">{person.prev}</Status><Arrow tone="routeEdge" width={2.5} /></>}
      {person.edge && <Status data-chip="edge">{person.edge}</Status>}
      {person.now && <Status data-chip="now" variant="brand">{person.now}</Status>}
    </Row>
    <Row name={R.agent}>
      {agent.action && <Status data-chip="action">{agent.action}</Status>}
      <Status data-chip="now" variant="brand">{agent.state}</Status>
      {agent.next.map((t) => <span key={t} className="inline-flex items-center gap-2"><Arrow tone="roomEdge" width={1} /><Status data-chip="next">{t}</Status></span>)}
    </Row>
    <Row name={R.robot}>
      <Status data-chip="now" variant="brand">{robot.state}</Status>
      {robot.step && <><Arrow tone="routeEdge" width={2.5} /><Status data-chip="step">{robot.step}</Status></>}
      {robot.device && <Status data-chip="device" variant="success">{robot.device}</Status>}
    </Row>
  </div>;
}
