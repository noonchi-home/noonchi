// 판단 비교: 두 날 첫 컵 떠남 뒤 첫 선택, 그때 쓴 FSM의 적용일, 그 사이 반성이 더한 반례 관찰. 서버 GET /api/leave-compare 그대로.
import { DialogContent, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "../components/ui/item";
import { Status } from "../components/ui/status";
import type { LeaveChoice, LeaveCompare } from "../../../src/contract/leave.ts";
import { RW } from "./reflection-words";

const ADDED = { missed: RW.cup.missed, reused: RW.cup.again } as const;

function Side({ c }: { c: LeaveChoice | null }) {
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

export function LeaveCompareDialog({ data }: { data: LeaveCompare }) {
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
