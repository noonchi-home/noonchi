import { useLayoutEffect, useMemo, useRef } from "react";
import type { TwinEngine } from "./engine";
import { CupModel, type TwinCup } from "./ObservedCup";
import { residentPlacement, type ResidentLandmark, type ResidentPlacement } from "./resident";
import { take09ResidentTrack } from "./resident-replay";
import { resolveCupSurfaces, reviewedCupGrip, reviewedCupTime, REVIEWED_CUP } from "./cup-placement";

export interface TwinEvidence {
  cups?: readonly TwinCup[];
  person?: readonly [number, number] | null;
  resident?: ResidentLandmark | null;
  residentLastSeen?: boolean;
  residentReplay?: {home:string; film:string; ms:number};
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

export function SurfaceObservations({ engine, evidence, showActivitySeat, animateResident = true, residentContinuity = 0 }: {
  engine: TwinEngine; evidence: TwinEvidence; showActivitySeat?: boolean; animateResident?: boolean; residentContinuity?: number;
}) {
  const cups = resolveCupSurfaces(engine,evidence);
  const grip = reviewedCupGrip(evidence);
  const cupMs = reviewedCupTime(evidence);
  const reviewedCup = cupMs !== undefined;
  useLayoutEffect(() => {
    if (reviewedCup) return () => engine.setCupReplayTime(undefined);
  }, [engine,reviewedCup]);
  useLayoutEffect(() => {
    if (cupMs !== undefined) engine.setCupReplayTime(cupMs);
  }, [engine,cupMs]);
  const person = evidence?.person?.every(Number.isFinite) ? evidence.person : null;
  const landmark = evidence?.resident;
  const replay = evidence.residentReplay;
  const track = useMemo(() => replay && take09ResidentTrack(engine,replay),[engine,replay?.home,replay?.film]);
  useLayoutEffect(() => { if (track) engine.prepareResident(); },[engine,track]);
  const frame = replay && track ? track(replay.ms) : null;
  const observedPlacement = useMemo(() => residentPlacement(engine,landmark,person),
    [engine,landmark?.id,landmark?.posture,landmark?.seatKind,landmark?.faceSupport,landmark?.floor?.[0],landmark?.floor?.[1],person?.[0],person?.[1]]);
  const placement = frame ? frame.placement : observedPlacement;
  const seatId = frame?.seatId ?? (!frame && showActivitySeat && placement?.kind === "seated" ? landmark?.id : undefined);
  const seatPull = frame?.seatPull;
  useLayoutEffect(() => {
    return () => engine.setActivitySeat(null);
  },[engine]);
  useLayoutEffect(() => engine.setActivitySeat(seatId ?? null,seatPull),[engine,seatId,seatPull]);
  return <>
    {[...cups.map(({cup,at,yaw}) => <CupModel key={cup.subject} engine={engine} subject={cup.subject} at={at} yaw={yaw}/>),
      grip && <CupModel key={REVIEWED_CUP} engine={engine} subject={REVIEWED_CUP} grip={grip}/>]}
    {placement && <Resident engine={engine} placement={placement} animate={!frame && animateResident} continuity={residentContinuity}/>}
  </>;
}
