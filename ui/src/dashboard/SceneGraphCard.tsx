import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Item } from "../components/ui/item";
import { Status } from "../components/ui/status";
import { GraphChips } from "./GraphChips";
import { keepRows, SCENE_MAX, type SceneRow } from "./scene-graph";
import type { TriggerLine } from "./user-fsm";
import { WORDS } from "./words";

const W = WORDS.manual;

/** 장면 그래프 카드: 가장 최근 VLM 장면 답의 관계 줄(칩)과 사용자 FSM Trigger 띠(「Trigger <이름>」).
 *  카드는 줄 수만큼의 높이다(확정 시안, control 12-03): Trigger 띠는 마지막 관계 줄 바로 아래이고 빈 줄 자리를 두지 않는다. 남는 높이는 Agent Trace가 받는다.
 *  줄은 SCENE_MAX까지이고, 열이 모자라면 들어가는 만큼만 그린다. 트리거 줄은 Trigger가 없어도 자리를 잡는다. */
export function SceneGraphCard({ rows, trigger }: { rows: readonly SceneRow[] | null; trigger: TriggerLine | null }) {
  // SCENE_MAX 줄부터 그려 카드가 열에 들지 않아 넘치면 한 줄씩 뺀다. 열 높이(창 크기)가 바뀌면 다시 잰다
  const card = useRef<HTMLElement>(null);
  const [slots, setSlots] = useState(SCENE_MAX);
  useLayoutEffect(() => {
    const el = card.current;
    if (el && el.scrollHeight > el.clientHeight && slots > 1) setSlots(slots - 1);
  });
  useEffect(() => {
    const column = card.current?.parentElement;
    if (!column || typeof ResizeObserver === "undefined") return;
    let height = column.clientHeight;
    const watch = new ResizeObserver(() => {
      if (column.clientHeight !== height) { height = column.clientHeight; setSlots(SCENE_MAX); }
    });
    watch.observe(column);
    return () => watch.disconnect();
  }, []);
  const shown = rows && keepRows(rows, slots);
  return <Item asChild variant="monitor" aria-label={W.sceneGraph} className="monitor-scene-graph">
    <section ref={card}>
      <h2>{W.sceneGraph}</h2>
      {/* 줄마다 [주어 칩][관계 칩][대상 칩](속성 줄은 「노드.속성 = 값」 글), 바뀐 줄은 「바뀜」 표, 장소(노드 속성)는 줄 오른쪽 끝 작은 글 */}
      <ul className="monitor-scene-rows" aria-label={W.sceneGraph}>{!shown?.length ? <li data-scene-empty>{W.noScene}</li> : shown.map(row => {
        return <li key={row.key} data-scene-row data-changed={row.changed || undefined}>
          {row.attribute ? <span data-graph-attribute>{row.attribute}</span> : <GraphChips subject={row.subject} relation={row.relation} object={row.object} />}
          {row.changed && <Status variant="delivery" data-scene-changed>{W.changed}</Status>}
          <small data-scene-place>{row.place}</small>
        </li>;
      })}</ul>
      <p data-scene-trigger><small>{W.triggerKey}</small>{trigger && <strong data-trigger-signal>{trigger.trigger}</strong>}</p>
    </section>
  </Item>;
}
