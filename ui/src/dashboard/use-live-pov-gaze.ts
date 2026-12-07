import { useLayoutEffect, useRef, useState } from "react";
import type { EyeEvent } from "../../../src/contract/events";
import { gazeAnglesAt, gazeEyeAt, gazeTurn, unwrapYaw } from "./pov-gaze";

// The phone calibration considers an observation fresh for one second (TRACK_EYE_MAX_AGE_MS).
const FRESH_MS = 1000;

interface Measurement {
  home: string | null;
  eye: EyeEvent;
  stamp: number;
  received: number;
  turn: ReturnType<typeof gazeTurn>;
}

function accept(previous: Measurement | null, home: string | null, eye: EyeEvent, now: number, lost: boolean): Measurement {
  const stamp = Date.parse(eye.at);
  if (previous?.eye === eye) return previous;
  if (previous?.home === home) {
    if (stamp <= previous.stamp) return previous;
    const elapsed = now - previous.received;
    const interval = Number.isFinite(stamp - previous.stamp) ? stamp - previous.stamp : elapsed;
    if (!lost && elapsed < FRESH_MS && interval < FRESH_MS) {
      const from = gazeAnglesAt(previous.turn, now);
      const target = { yaw_deg: unwrapYaw(previous.turn.target.yaw_deg, eye.yaw_deg), pitch_deg: eye.pitch_deg };
      return { home, eye, stamp, received: now, turn: gazeTurn(now, from, target, interval) };
    }
  }
  return { home, eye, stamp, received: now, turn: gazeTurn(now, eye, eye, 0) };
}

/** Receipt time drives the display; the event timestamp orders samples and sets their pacing. */
export function useLivePovGaze(home: string | null, measured: EyeEvent | null, active: boolean) {
  const current = useRef<Measurement | null>(null);
  const lost = useRef(false);
  const [shown, setShown] = useState<EyeEvent | null>(null);
  useLayoutEffect(() => {
    if (!measured) {
      lost.current = true;
      setShown(null);
      return;
    }
    const now = performance.now();
    const m = accept(current.current, home, measured, now, lost.current);
    if (m.home !== home || (lost.current && m === current.current)) {
      setShown(null);
      return;
    }
    lost.current = false;
    current.current = m;
    const expires = m.received + FRESH_MS;
    let frame: number | undefined;
    function draw() {
      const t = performance.now();
      if (t >= expires) { setShown(null); return; }
      setShown(active ? gazeEyeAt(m.eye, m.turn, t) : m.eye);
      if (active && t < m.turn.end) frame = requestAnimationFrame(draw);
    }
    draw();
    const timer = window.setTimeout(() => setShown(null), Math.max(0, expires - now));
    return () => {
      window.clearTimeout(timer);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [home, measured, active]);
  return measured ? shown : null;
}
