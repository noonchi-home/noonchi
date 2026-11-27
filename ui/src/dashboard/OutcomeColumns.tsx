// 반성 「같은 순간 · 다른 결과」 칸: 같은 트리거 아래 두 결과를 나란히(Item · Status). 글은 RW만.
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "../components/ui/item";
import { Status } from "../components/ui/status";
import type { OutcomeView } from "./reflection";

export function OutcomeColumns({ v }: { v: OutcomeView }) {
  return (
    <div data-outcomes className="flex flex-col gap-2 px-3">
      <Status>{v.trigger}</Status>
      <ItemGroup className="grid grid-cols-2 gap-2">
        {[v.left, v.right].map((side) => (
          <Item key={side.title} size="sm" variant="outline">
            <ItemContent>
              <ItemTitle>{side.title}</ItemTitle>
              <ItemDescription className="flex flex-wrap gap-1">
                {side.items.map((t) => <Status key={t}>{t}</Status>)}
              </ItemDescription>
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
    </div>
  );
}
