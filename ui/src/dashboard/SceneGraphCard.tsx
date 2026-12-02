import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Item } from "../components/ui/item";
import { Status } from "../components/ui/status";
import { Table, TableBody, TableHeader, TableRow } from "../components/ui/table";
import { keepRows, SCENE_MAX, type SceneRow } from "./scene-graph";
import type { TriggerLine } from "./user-fsm";
import { WORDS } from "./words";

const W = WORDS.manual;

/** 장면 그래프 카드: 가장 최근 VLM 장면 답의 관계 표와 사용자 FSM Trigger 줄(Trigger와 그 근거).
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
      <Table className="monitor-trace-table monitor-scene-table" aria-label={W.sceneGraph}>
        <TableHeader><TableRow>{W.sceneColumns.map(name => <th key={name} scope="col">{name}</th>)}</TableRow></TableHeader>
        <TableBody>{Array.from({ length: slots }, (_, i) => {
          const row = shown?.[i];
          if (!row) return <TableRow key={"empty-" + i} data-scene-empty>
            <td colSpan={4}>{i === 0 && !shown?.length ? W.noScene : ""}</td>
          </TableRow>;
          return <TableRow key={row.key} data-scene-row data-changed={row.changed || undefined}>
            <td>{row.subject}</td><td>{row.relation}</td><td>{row.object}</td>
            <td>{row.place}{row.changed && <Status variant="brand" data-scene-changed>{W.changed}</Status>}</td>
          </TableRow>;
        })}</TableBody>
      </Table>
      {/* Trigger · 근거 · 앞 값 · 뒤 값을 따로 놓는다: 화면 글 검사(흐름 나열)가 화살표를 이은 한 덩어리 글을 막는다 */}
      <p data-scene-trigger>{trigger && <>
        <span data-trigger-signal>{trigger.trigger}</span>
        {trigger.evidence && <> · <span data-trigger-evidence>{trigger.evidence.what}</span>{" "}
          {trigger.evidence.kind === "relation" ? <span data-trigger-change>{trigger.evidence.change}</span> : <>
            {trigger.evidence.from !== null && <><span data-trigger-from>{trigger.evidence.from}</span> → </>}
            <span data-trigger-to>{trigger.evidence.to}</span>
          </>}
        </>}
      </>}</p>
    </section>
  </Item>;
}
