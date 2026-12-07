import { useLayoutEffect, useMemo, useRef } from "react";
import { Status, StatusLabel } from "../../components/ui/status";
import type { TwinEngine } from "./engine";
import { CupDetail, CupModel, type TwinCup } from "./ObservedCup";
import { residentPlacement, type ResidentLandmark, type ResidentPlacement } from "./resident";

export interface TwinEvidence {
  cups?: readonly TwinCup[];
  person?: readonly [number, number] | null;
  resident?: ResidentLandmark | null;
  residentRoomLabel?: string | null;
  grip?: boolean | null;
}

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

export function SurfaceObservations({ engine, evidence, showCupDetail, animateResident = true, residentContinuity = 0 }: {
  engine: TwinEngine; evidence: TwinEvidence; showCupDetail: boolean; animateResident?: boolean; residentContinuity?: number;
}) {
  const observed = evidence.cups ?? [];
  const groups = new Map<string,TwinCup[]>();
  for (const cup of observed) {
    const key = `${cup.id}/${cup.surface}`;
    const peers = groups.get(key);
    if (peers) peers.push(cup);
    else groups.set(key,[cup]);
  }
  const contacts = new Map<string,readonly [number,number,number]>();
  for (const peers of groups.values()) {
    const [first] = peers;
    if (!first) continue;
    const points = engine.contactPoints(first.id,first.surface,peers.length);
    peers.sort((a,b) => a.subject.localeCompare(b.subject)).forEach((cup,index) => {
      const point = points[index];
      if (point) contacts.set(cup.subject,point);
    });
  }
  const cups = observed.flatMap(cup => {
    const at = contacts.get(cup.subject);
    return at ? [{cup,at}] : [];
  });
  const [focus] = cups;
  const person = evidence?.person?.every(Number.isFinite) ? evidence.person : null;
  const landmark = evidence?.resident;
  const placement = useMemo(() => residentPlacement(engine,landmark,person),
    [engine,landmark?.id,landmark?.posture,landmark?.floor?.[0],landmark?.floor?.[1],person?.[0],person?.[1]]);
  const posture = landmark?.posture === "seated" ? "앉음" : "서 있음";
  const detail = landmark && placement?.kind !== "located" ? `${landmark.label} · ${posture}` : null;
  const status = person && placement?.kind !== "seated" ? `사람 · ${detail ?? "자세 미확인"} · 측정 위치`
    : placement && detail ? `사람 · ${detail} · 위치 추정`
    : evidence?.residentRoomLabel ? `사람 · ${evidence.residentRoomLabel} 관찰 · 세부 위치 미확인` : null;
  return <>
    {cups.map(({cup,at}) => <CupModel key={cup.subject} engine={engine} subject={cup.subject} at={at}/>)}
    {focus && showCupDetail && <CupDetail key={`${focus.cup.subject}/${focus.cup.id}/${focus.cup.surface}`} engine={engine} {...focus}/>}
    {placement && <Resident engine={engine} placement={placement} animate={animateResident} continuity={residentContinuity}/>}
    {status && <Status className="pointer-events-none absolute right-2 bottom-2 z-10"><StatusLabel>{status}</StatusLabel></Status>}
  </>;
}
