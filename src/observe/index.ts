// 관찰 흐름(구현명세서 6.1)
// 다른 도메인은 이 입구로만 가져온다.
export { LOOK_MARGIN, type LookSpot } from "./crop.js";
export { loadDetectorConfig, loadObserveConfig, vlmStepMs } from "./pipeline.js";
export { type LatestFrame, createPipeline, type ObservationPipeline, type PipelineInject, type WorldPort } from "./pipeline.js";
export { CLOSER_WAIT_MS, startPerceptionNode, type PerceptionNode } from "./node.js";

export { LookClient, lookRoutes } from "./look-port.js";
export { PHOTO_KEYWORD_FRAME_MS, PhotoKeywords, keywordSource, type KeywordContext } from "./photo-keywords.js";
export { photoKeywordCamera } from "./photo-keyword-camera.js";
export { createPhotoKeywordWorker } from "./photo-keyword-worker.js";
