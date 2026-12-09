// 영상별 카메라 길(PHONE_VIDEO_DIR/<sha>.track.json): 폰 보정 기록이 PC 영상 시각(ms)마다 남긴 폰 눈 자세.
// 서버(src/phone/sync/track.ts)가 쓰고 내주며, 녹화 재생 트윈(ui/src/dashboard/cloid-track.ts)이 읽는다. 평면 규칙: x 오른쪽, y 아래, 방향 0 = +x, 90 = +y.

export interface CameraTrackPoint {
  /** 영상 시각(ms, PC 영상 currentTime). */
  ms: number;
  position: [number, number];
  yaw_deg: number;
  pitch_deg: number;
  height_m: number;
}

export interface CameraTrack {
  version: 1;
  /** 영상 파일 sha256(16진 64자). */
  sha: string;
  home: string;
  /** ms 차례. 같은 ms는 하나(마지막 기록). 기록 한 번이 덮은 구간 [첫 ms, 끝 ms] 안에는 그 기록의 점만 있다. */
  points: CameraTrackPoint[];
}

/** 녹화 재생 · 렌더가 카메라 길을 쓰는 법(영상별, 영상 폴더 placements.json 촬영 칸의 track, 없으면 pose).
 *  pose: 자리 · 방향 모두 기록(걷기 격자 맞춤). yaw: 자리는 명령대로 걷기 길, 방향만 기록. video: 자리는 walks 시각대로 걷기 길, 방향만 기록. */
export type CameraTrackUse = "pose" | "yaw" | "video";

/** 영상 시각 걷기 한 번(placements.json 촬영 칸 walks): fromMs~toMs 동안 to 자리(식탁 앞 · 싱크대 앞 · room 방 대기 자리)로 고르게 걸어 toMs에 닿는다.
 *  walks는 fromMs 차례이고 겹치지 않는다. 그 밖의 때는 서 있다. */
export interface CameraTrackWalk { fromMs: number; toMs: number; to: "table" | "sink" | "standby"; room?: string; path?: [number, number][] }

/** 영상 하나의 재생 설정(GET /api/phone/camera-track/<sha>의 replay). */
export interface CameraTrackReplay {
  use: CameraTrackUse;
  walks: CameraTrackWalk[];
  start?: [number, number];
  startYaw?: number;
  yawLead?: [number, number][];
  /** 로봇이 처음 자리를 떠나지 않은 영상(yaw, 폰이 서 있기만 함)에서 이동 명령을 받았을 때 그리는 가려던 길: 처음 자리 다음 점부터 그 앞자리까지.
   *  없으면 걷기 격자 길. */
  plans?: Partial<Record<"table" | "sink", [number, number][]>>;
}

/** 보정 화면의 영상 하나(GET /api/phone/camera-track). start: 그 영상을 찍은 자리·방향(placements.json), 모르면 null. points: 기록 점 수. */
export interface CameraTrackVideo {
  sha: string;
  title: string;
  start: { position: [number, number]; yaw_deg: number } | null;
  points: number;
}

/** 보정 화면의 폰 상태. connected: 폰 눈이 1초 안에 왔다. started: 그 눈에 「여기서 시작」·맞춤 변환이 있다. */
export interface CameraTrackPhone { connected: boolean; started: boolean }

/** 기록 요청 하나의 결과. reason: 점을 남기지 못한 까닭(no_eye 폰 눈 없음, stale_eye 폰 눈이 늦음, not_started 「여기서 시작」 전). */
export interface CameraTrackRecord {
  recorded: boolean;
  points: number;
  reason?: "no_eye" | "stale_eye" | "not_started";
}

/** 구간 시작 자리: 막대 시각 이하의 마지막 기록 점(ms는 그 점의 영상 시각). 영상 처음(0)이거나 그런 점이 없으면 그 영상의 시작 자리(ms null). */
export interface CameraTrackSegment {
  ms: number | null;
  position: [number, number];
  yaw_deg: number;
}

/** 구간 시작(POST /api/phone/camera-track/<sha>/start {ms}) 결과. started: 지금 폰 자세를 그 구간 시작 자리로 맞췄다(「여기서 시작」과 같은 변환).
 *  reason: no_start 시작 자리 없음, no_eye 1초 안에 온 폰 자세 없음. */
export interface CameraTrackStart {
  started: boolean;
  start: CameraTrackSegment | null;
  reason?: "no_start" | "no_eye";
}
