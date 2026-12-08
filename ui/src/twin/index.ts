// 트윈 화면(3D)(구현명세서 10)
// 다른 화면은 이 입구로만 가져온다.
export { Twin3D, useLayoutBox } from "./3d/Twin3D";
export type { TwinCup } from "./3d/ObservedCup";
export { REVIEWED_CUP, cupGripOf, resolveCupPlacements, reviewedCloidCarry, reviewedCupGrip, reviewedCupTime } from "./3d/cup-placement";
export { CLOID_WORK_DRAW_SECONDS, liveCloidMotion, recordedCloidMotion, type RobotChange } from "./3d/cloid";
export { TAKE09_FILM, take09ResidentTrack } from "./3d/resident-replay";
export { residentPlacement } from "./3d/resident";
export type { TwinEvidence } from "./3d/observations";
export { CaptureSurface, readSurfaceDepth, type SurfaceDepth } from "./3d/capture-surface";
export { type TwinEngine } from "./3d/engine";
export { type GroundGuide } from "./3d/ground-route";
export { FAN, fanPixelBox, fanRim } from "./3d/eye";
export { LiveQueue, attachLive } from "./3d/live";
export { BAKE_VIEWS, planDirToScreen, planToPixel, screenAngle, type OrthoCamera, pathOf, polygonToPixels } from "./3d/projection";
export { mapProjection, plateTransform, projectThree, scaleMapCamera, type MapCamera } from "./3d/view";
export { TwinStage } from "./TwinStage";
export { useAnchors, type ScreenPoint } from "./use-anchors";
