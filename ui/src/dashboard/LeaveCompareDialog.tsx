// 판단 비교: 두 날 첫 컵 떠남 뒤 첫 선택, 그때 쓴 FSM의 적용일, 그 사이 반성이 더한 반례 관찰. 서버 GET /api/leave-compare 그대로.
import { DialogContent, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "../components/ui/item";
import { Status } from "../components/ui/status";
import { RW } from "./reflection-words";

/** 판단 비교 자료(GET /api/leave-compare, W1-13 계획 꼴). W1-13이 src/contract/leave.ts에 두면 그 타입으로 바꾼다. */
export type LeaveFirst = "clear" | "observe" | "ask" | "none";
export interface LeaveChoiceView {
  day: string; at_ms: number; first: LeaveFirst; rule: "cup_leave_clear" | "cup_after_next" | null;
  version: number | null; since_day: string | null; outcome: "put_away" | "reused" | "missed" | "stayed" | "assistance" | null;
}
export interface LeaveCompareView {
  ok: true; from: LeaveChoiceView | null; to: LeaveChoiceView | null;
  added: { day: string; at: string; outcome: "reused" | "missed" }[]; changed_on: string | null;
  /** 컵 떠남이 있는 시스템 날(날 고르기). */
  days: string[];
}

const ADDED = { missed: RW.cup.missed, reused: RW.cup.again } as const;

function Side({ c }: { c: LeaveChoiceView | null }) {
  if (!c) return <Item size="sm" variant="outline"><ItemContent><ItemDescription>{RW.compare.none}</ItemDescription></ItemContent></Item>;
  return (
    <Item size="sm" variant="outline">
      <ItemContent>
        <ItemTitle>{RW.date(c.day)}</ItemTitle>
        <Status variant={c.first === "observe" ? "success" : "default"}>{RW.compare.first[c.first]}</Status>
        {c.since_day && <ItemDescription>{RW.compare.since(RW.date(c.since_day))}</ItemDescription>}
      </ItemContent>
    </Item>
  );
}

export function LeaveCompareDialog({ data }: { data: LeaveCompareView }) {
  return (
    <DialogContent aria-describedby={undefined} className="sm:max-w-[720px]">
      <DialogHeader><DialogTitle>{RW.compare.title}</DialogTitle></DialogHeader>
      <ItemGroup className="grid grid-cols-3 gap-2">
        <Side c={data.from} />
        <Item size="sm" variant="muted">
          <ItemContent>
            <ItemTitle>{RW.compare.added}</ItemTitle>
            <ItemDescription className="flex flex-wrap gap-1">
              {data.added.map((a) => <Status key={`${a.day} ${a.at}`}>{ADDED[a.outcome]}</Status>)}
            </ItemDescription>
          </ItemContent>
        </Item>
        <Side c={data.to} />
      </ItemGroup>
    </DialogContent>
  );
}
