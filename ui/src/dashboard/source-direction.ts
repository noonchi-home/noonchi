import calibration from "./source-direction-09.json";

export const REGISTERED_SOURCE_FILM = calibration.filmSha;

type DirectionPoint = [ms: number, yaw_deg: number, pitch_deg: number];

function isDirectionPoint(point: number[]): point is DirectionPoint {
  return point.length === 3 && point.every(Number.isFinite);
}

const samples = calibration.samples.every(isDirectionPoint) &&
  calibration.samples.every((point, index, all) => index === 0 || point[0] > all[index - 1]![0])
  ? calibration.samples : [];

export function sourceDirectionAt(filmSha: string | null, ms: number) {
  const first = samples[0], last = samples.at(-1);
  if (filmSha !== calibration.filmSha || !first || !last || !(first[0] <= ms && ms <= last[0])) return null;

  let lo = 0, hi = samples.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (samples[mid]![0] <= ms) lo = mid + 1;
    else hi = mid;
  }
  const a = samples[lo - 1]!, b = samples[lo] ?? a;
  const exact = ms === a[0];
  const fraction = exact ? 0 : (ms - a[0]) / (b[0] - a[0]);
  const yaw = a[1] + (b[1] - a[1]) * fraction;
  return {
    yaw_deg: (yaw % 360 + 360) % 360,
    pitch_deg: a[2] + (b[2] - a[2]) * fraction,
    status: exact ? "registered" as const : "interpolated" as const,
    moving: a[1] !== b[1] || a[2] !== b[2],
    source: "source-direction-09.json",
  };
}
