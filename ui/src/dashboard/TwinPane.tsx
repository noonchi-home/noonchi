import type { ReactNode } from "react";

export function TwinPane({ map }: { map: ReactNode }) {
  return (
    <section aria-label="트윈" data-twin className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div data-map className="absolute inset-0 overflow-hidden">{map}</div>
    </section>
  );
}
