import type { CameraInput } from "../contract/manual-learning.js";
import type { NodeDelivery } from "../contract/node-delivery.js";

export function captureDetails(clip: NodeDelivery["recording"], source: CameraInput["source"] | undefined, includesPose: boolean):
  Pick<NodeDelivery,"recording"|"camera_source"> {
  const recording = clip ? { ref:clip.ref, offsetMs:clip.offsetMs } : null;
  if (includesPose && (recording || source === "video")) return { recording, camera_source:"video" };
  return { recording };
}
