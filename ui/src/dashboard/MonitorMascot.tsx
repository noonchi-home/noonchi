import { useEffect, useRef, useState } from "react";
import { NOD_MS } from "./phone-acknowledgements";
import "./monitor-mascot.css";

const image = `${import.meta.env.BASE_URL}brand/mascot@1x.webp`;

interface Props { receipt?: number; active?: boolean; archiveAge?: number }

export function MonitorMascot({ receipt, active = false, archiveAge }: Props) {
  const previous = useRef({receipt, active});
  const [pulse, setPulse] = useState<number>();
  useEffect(() => {
    const before = previous.current;
    previous.current = {receipt, active};
    if (!active) setPulse(undefined);
    else if (before.active && receipt !== undefined && receipt > (before.receipt ?? -1)) setPulse(receipt);
  }, [receipt, active]);
  useEffect(() => {
    if (pulse === undefined) return;
    const timer = window.setTimeout(() => setPulse(undefined), NOD_MS);
    return () => window.clearTimeout(timer);
  }, [pulse]);
  const animate = archiveAge !== undefined || (active && pulse !== undefined);
  return <div data-monitor-mascot aria-hidden="true" className="monitor-mascot-space">
    <span key={pulse ?? 0} className={"monitor-mascot-figure" + (animate ? " monitor-mascot-nod" : "")}
      style={animate ? {animationDuration: NOD_MS + "ms", animationDelay: archiveAge === undefined ? undefined : -archiveAge + "ms",
        animationPlayState: archiveAge === undefined ? undefined : "paused"} : undefined}>
      <img src={image} alt="" width={206} height={360} draggable={false} />
      <img src={image} alt="" width={206} height={360} draggable={false} className="monitor-mascot-logo" />
    </span>
  </div>;
}
