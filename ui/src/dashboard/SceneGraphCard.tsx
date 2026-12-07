import type { CSSProperties } from "react";
import { Item } from "../components/ui/item";
import { Status } from "../components/ui/status";
import { AttributeChips, GraphChips } from "./GraphChips";
import { keepRows, SCENE_MAX, type SceneRow } from "./scene-graph";
import type { TriggerLine } from "./user-fsm";
import { EN } from "./english";

export function SceneGraphCard({ rows, trigger }: { rows: readonly SceneRow[] | null; trigger: TriggerLine | null }) {
  const shown = rows && keepRows(rows, SCENE_MAX);
  return <Item asChild variant="monitor" aria-label={EN.sceneGraph} className="monitor-scene-graph">
    <section>
      <h2>{EN.sceneGraph}</h2>
      <ul className="monitor-scene-rows" aria-label={EN.sceneGraph} style={{ "--scene-rows": SCENE_MAX } as CSSProperties}>
        {shown?.length ? shown.map(row => (
          <li key={row.key} data-scene-row data-changed={row.changed || undefined}>
            {row.attribute ? <AttributeChips {...row.attribute} /> : <GraphChips subject={row.subject} relation={row.relation} object={row.object} />}
            {row.changed && <Status variant="delivery" data-scene-changed>{EN.changed}</Status>}
            <small data-scene-place>{row.place}</small>
          </li>
        )) : <li data-scene-empty>{rows === null ? EN.noScene : EN.noVisibleRelations}</li>}
      </ul>
      <p data-scene-trigger><small>{EN.trigger}</small>{trigger && <strong data-trigger-signal>{trigger.trigger}</strong>}</p>
    </section>
  </Item>;
}
