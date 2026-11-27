// 관찰 키워드(대시보드 Vision 칩): World State 사람 사실을 낱말 표 글 네 칸으로. 지금만 맞는 면(하는 일·순간·든 물건)은 10초까지.
import type { WorldView } from "../contract/world.js";
import { josa } from "../shared/korean.js";
import { OBJECT_NAME, STATE_TEXT } from "./labels.js";
import { DRINKWARE } from "./vocab.js";

const NOW_MS = 10_000;
export interface PersonKeywords { place: string | null; posture: string | null; object: string | null; action: string | null }

export function personKeywords(world: WorldView): PersonKeywords {
  const p = world.person;
  if (!p.visible) return { place: null, posture: null, object: null, action: null };
  const fresh = (at: number | undefined) => at !== undefined && world.at_ms - at <= NOW_MS;
  const held = world.objects.filter((o) => p.holding.includes(o.id) && o.facts.place?.value === "in_hand" && fresh(o.facts.place.at_ms));
  const first = held[0];
  const act = p.facts.activity && fresh(p.facts.activity.at_ms) ? p.facts.activity.value : null;
  const drinkware = held.find((o) => (DRINKWARE as readonly string[]).includes(o.cls));
  const action = act === "drinking" && drinkware ? `${josa(OBJECT_NAME[drinkware.cls]!, "을/를")} 들어 마심`
    : act && act !== "unknown" ? STATE_TEXT[act] ?? null
    : p.facts.moment && fresh(p.facts.moment.at_ms) ? STATE_TEXT[p.facts.moment.value] ?? null : null;
  return {
    place: p.zone?.name ?? p.room_label,
    posture: p.facts.posture ? STATE_TEXT[p.facts.posture.value] ?? null : null,
    object: first ? OBJECT_NAME[first.cls] ?? null : null,
    action,
  };
}
