import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Item } from "../components/ui/item";
import { Status } from "../components/ui/status";
import { GraphChips } from "./GraphChips";
import { keepRows, SCENE_MAX, type SceneRow } from "./scene-graph";
import type { TriggerLine } from "./user-fsm";
import { WORDS } from "./words";

const W = WORDS.manual;

/** 장면 그래프 카드: 가장 최근 VLM 장면 답의 관계 줄(칩)과 사용자 FSM Trigger 띠(「Trigger <이름>」).
 *  카드 크기는 고정이다(2026-12-01 사용자 결정): 카드는 System Monitor의 남는 높이를 받고, 줄 자리 수는 그 높이에 들어가는 만큼이다(답과 상관없다).
 *  트리거 줄은 바뀜이 없어도 자리를 잡는다. */
export function SceneGraphCard({ rows, trigger }: { rows: readonly SceneRow[] | null; trigger: TriggerLine | null }) {
  // SCENE_MAX 줄 자리부터 그려 카드를 넘치면 한 자리씩 뺀다. 카드 높이(창 크기)가 바뀌면 다시 잰다
  const card = useRef<HTMLElement>(null);
  const [slots, setSlots] = useState(SCENE_MAX);
  useLayoutEffect(() => {
    const el = card.current;
    if (el && el.scrollHeight > el.clientHeight && slots > 1) setSlots(slots - 1);
  });
  useEffect(() => {
    const el = card.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let height = el.clientHeight;
    const watch = new ResizeObserver(() => {
      if (el.clientHeight !== height) { height = el.clientHeight; setSlots(SCENE_MAX); }
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const shown = rows && keepRows(rows, slots);
  return <Item asChild variant="monitor" aria-label={W.sceneGraph} className="monitor-scene-graph">
    <section ref={card}>
      <h2>{W.sceneGraph}</h2>
      {/* 줄마다 [주어 칩][관계 칩][대상 칩](속성 줄은 「노드.속성 = 값」 글), 바뀐 줄은 「바뀜」 표, 장소(노드 속성)는 줄 오른쪽 끝 작은 글 */}
      <ul className="monitor-scene-rows" aria-label={W.sceneGraph}>{Array.from({ length: slots }, (_, i) => {
        const row = shown?.[i];
        if (!row) return <li key={"empty-" + i} data-scene-empty>{i === 0 && !shown?.length ? W.noScene : ""}</li>;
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
