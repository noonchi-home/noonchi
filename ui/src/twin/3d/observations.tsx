import { useLayoutEffect, useMemo, useRef } from "react";
import { Status, StatusLabel } from "../../components/ui/status";
import type { TwinEngine } from "./engine";
import { CupModel, type TwinCup } from "./ObservedCup";
import { residentPlacement, type ResidentLandmark, type ResidentPlacement } from "./resident";

export interface TwinEvidence {
  cups?: readonly TwinCup[];
  person?: readonly [number, number] | null;
  resident?: ResidentLandmark | null;
  residentRoomLabel?: string | null;
  grip?: boolean | null;
}

const CUP_CONTACT_LIMIT = 16;

function Resident({engine, placement, animate, continuity}: {
  engine: TwinEngine; placement: ResidentPlacement; animate: boolean; continuity: number;
}) {
  const previous = useRef(continuity);
  useLayoutEffect(() => {
    engine.setResident(placement, animate && previous.current === continuity);
    previous.current = continuity;
  }, [engine, placement, animate, continuity]);
  useLayoutEffect(() => () => engine.setResident(null, false), [engine]);
  return null;
}

export function SurfaceObservations({ engine, evidence, showActivitySeat, animateResident = true, residentContinuity = 0 }: {
  engine: TwinEngine; evidence: TwinEvidence; showActivitySeat?: boolean; animateResident?: boolean; residentContinuity?: number;
}) {
  const observed = evidence.cups ?? [];
  const cups = observed.flatMap(cup => {
    const points = engine.contactPoints(cup.id,cup.surface,CUP_CONTACT_LIMIT);
    if (!points.length) return [];
    const id = /^cup_(\d+)$/.exec(cup.subject)?.[1];
    const count = BigInt(points.length);
    const index = id ? Number((BigInt(id) + count - 1n) % count) : 0;
    const at = points[index];
    return at ? [{cup,at}] : [];
  });
  const person = evidence?.person?.every(Number.isFinite) ? evidence.person : null;
  const landmark = evidence?.resident;
  const placement = useMemo(() => residentPlacement(engine,landmark,person),
    [engine,landmark?.id,landmark?.posture,landmark?.seatKind,landmark?.faceSupport,landmark?.floor?.[0],landmark?.floor?.[1],person?.[0],person?.[1]]);
  const seatId = showActivitySeat && placement?.kind === "seated" ? landmark?.id : undefined;
  useLayoutEffect(() => {
    const seat = seatId && engine.find(seatId);
    if (!seat || seat.visible) return;
    seat.visible = true;
    engine.requestRender();
    return () => { seat.visible = false; engine.requestRender(); };
  },[engine,seatId]);
  const posture = landmark?.posture === "seated" ? "앉음" : "서 있음";
  const detail = landmark && placement?.kind !== "located" ? `${landmark.label} · ${posture}` : null;
  const status = person && placement?.kind !== "seated" ? `사람 · ${detail ?? "자세 미확인"} · 측정 위치`
    : placement && detail ? `사람 · ${detail} · 위치 추정`
    : evidence?.residentRoomLabel ? `사람 · ${evidence.residentRoomLabel} 관찰 · 세부 위치 미확인` : null;
  return <>
    {cups.map(({cup,at}) => <CupModel key={cup.subject} engine={engine} subject={cup.subject} at={at}/>)}
    {placement && <Resident engine={engine} placement={placement} animate={animateResident} continuity={residentContinuity}/>}
    {status && <Status className="pointer-events-none absolute right-2 bottom-2 z-10"><StatusLabel>{status}</StatusLabel></Status>}
  </>;
}
