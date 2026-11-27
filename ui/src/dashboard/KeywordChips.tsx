// Vision 영상 위 관찰 키워드 칩(Status): 장소 · 자세 · 물체 · 행동. 값이 있는 칸만, 다 비면 줄이 없다.
// 값은 서버 World State 사람 칸에서 고른 고정 글이다(src/world/keywords.ts personKeywords). 칩 이름은 WORDS.keyword.
import { Status } from "../components/ui/status";
import { WORDS } from "./words";

/** 관찰 키워드 네 칸(personKeywords와 같은 꼴). 모르는 칸은 null. */
export interface Keywords { place: string | null; posture: string | null; object: string | null; action: string | null }

const ORDER = ["place", "posture", "object", "action"] as const;

export function KeywordChips({ k }: { k: Keywords }) {
  const shown = ORDER.filter((key) => k[key]);
  if (!shown.length) return null;
  return (
    <div data-keywords className="absolute inset-x-0 bottom-0 z-40 flex flex-wrap gap-1 p-2">
      {shown.map((key) => <Status key={key} data-keyword>{`${WORDS.keyword[key]} · ${k[key]}`}</Status>)}
    </div>
  );
}
