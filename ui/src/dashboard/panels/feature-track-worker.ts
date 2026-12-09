// 라이브 Vision 특징점 일꾼: 받은 회색 그림을 차례로 따라가 점 자리를 돌려준다. 화면 그리기를 막지 않게 따로 돈다(한 걸음 약 8ms).
// 그림 크기가 바뀌면 처음부터 다시 따라간다.
import { FeatureTracker } from "../../../../src/shared/feature-track.ts";

export interface TrackRequest { gray: Uint8Array; width: number; height: number }
export interface TrackAnswer { points: { x: number; y: number }[] }

const scope = self as unknown as { onmessage: ((e: MessageEvent<TrackRequest>) => void) | null; postMessage(m: TrackAnswer): void };

let tracker: FeatureTracker | null = null;
let size = "";
scope.onmessage = ({ data }) => {
  const key = `${data.width}x${data.height}`;
  if (!tracker || size !== key) {
    tracker = new FeatureTracker(data.width, data.height);
    size = key;
  }
  scope.postMessage({ points: tracker.step(data.gray).points.map(({ x, y }) => ({ x, y })) });
};
