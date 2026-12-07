// API 경로: 폰 위치 맞추기 시작 위치(자리·방향)와 맞춤 상태(src/phone/sync/).
import { CameraTrackError, StartPoseError, type StartPose } from "../../phone/index.js";
import { HttpError, readJson, type RouteKit } from "./kit.js";

export function phoneRoutes({ route, opts, sameHome }: RouteKit): void {
  // ── 폰 위치 맞추기: 시작 위치(자리·방향)와 맞춤 상태 ──

  const requireStart = () => {
    if (!opts.start) throw new HttpError(404, "시작 위치를 쓸 수 없습니다(집 scene.json이 없음).");
    return opts.start;
  };
  const startView = (s: StartPose | null) => ({
    ok: true, start: s ? { position: s.position, yaw_deg: s.yawDeg, label: s.label, facing_label: s.facingLabel } : null,
  });
  route("GET", /^\/api\/phone\/start-pose$/, async () => startView(requireStart().get()));
  route("POST", /^\/api\/phone\/start-pose$/, async (req) => {
    const store = requireStart();
    const body = await readJson(req);
    sameHome(body);
    try {
      return startView(store.save(body));
    } catch (e) {
      if (e instanceof StartPoseError) throw new HttpError(400, e.message);
      throw e;
    }
  });
  // 저장하지 않고 검사·이름 채우기만(설정 화면이 자리·방향을 바꿀 때)
  route("POST", /^\/api\/phone\/start-pose\/preview$/, async (req) => {
    const store = requireStart();
    const body = await readJson(req);
    sameHome(body);
    try {
      return startView(store.preview(body));
    } catch (e) {
      if (e instanceof StartPoseError) throw new HttpError(400, e.message);
      throw e;
    }
  });
  route("POST", /^\/api\/phone\/start-pose\/clear$/, async (req) => {
    sameHome(await readJson(req));
    requireStart().clear();
    return startView(null);
  });
  // ── 폰 보정 기록: PC 영상 시각마다 지금 폰 눈을 영상별 카메라 길(PHONE_VIDEO_DIR/<sha>.track.json)에 남기고 내준다 ──
  const requireTrack = () => {
    if (!opts.cameraTrack) throw new HttpError(404, "카메라 길을 쓸 수 없습니다(영상 폴더 없음).");
    return opts.cameraTrack;
  };
  // 보정 화면: 영상 목록(이름·시작 자리·점 수)과 폰 상태
  route("GET", /^\/api\/phone\/camera-track$/, async () => {
    const store = requireTrack();
    return { ok: true, videos: store.videos(), phone: store.phone() };
  });
  // 대시보드 녹화 재생은 영상마다 묻는다: 길이 없거나 영상 폴더가 없는 것은 오류가 아니라 track null이다
  // (404면 렌더 캡처가 자원 오류로 끝난다). replay: 그 길에서 자리 · 방향 중 무엇을 쓰는지(영상 폴더가 없으면 pose)
  route("GET", /^\/api\/phone\/camera-track\/([a-f0-9]{64})$/,async (_req, _url, [sha]) => {
    try {
      const store = opts.cameraTrack;
      const replay = store?.replay(sha!) ?? { use: "pose", walks: [] };
      const track = replay.walks.some(w => w.path) ? store?.get(sha!) : store?.walked(sha!);
      return { ok: true, track: track ?? null, replay };
    } catch (e) {
      if (e instanceof CameraTrackError) throw new HttpError(400, e.message);
      throw e;
    }
  });
  route("POST", /^\/api\/phone\/camera-track\/([a-f0-9]{64})$/, async (req, _url, [sha]) => {
    const store = requireTrack();
    const body = await readJson(req);
    sameHome(body);
    if (typeof body.ms !== "number") throw new HttpError(400, "영상 시각(ms)은 숫자여야 합니다.");
    // run: PC 화면이 「시작」·막대 이동마다 새로 정하는 기록 이름. 그 기록이 덮은 구간의 예전 점은 지운다
    if (typeof body.run !== "string") throw new HttpError(400, "기록 이름(run)은 글이어야 합니다.");
    try {
      return { ok: true, ...store.record(sha!, body.ms, body.run) };
    } catch (e) {
      if (e instanceof CameraTrackError) throw new HttpError(400, e.message);
      throw e;
    }
  });
  // 구간 시작: 막대 시각 ms의 구간 시작 자리(그 시각 이하 마지막 기록 점, 없거나 영상 처음이면 영상 시작 자리)에 지금 폰 자세를 맞춘다
  route("POST", /^\/api\/phone\/camera-track\/([a-f0-9]{64})\/start$/, async (req, _url, [sha]) => {
    const store = requireTrack();
    const body = await readJson(req);
    sameHome(body);
    if (typeof body.ms !== "number") throw new HttpError(400, "영상 시각(ms)은 숫자여야 합니다.");
    try {
      return { ok: true, ...store.start(sha!, body.ms) };
    } catch (e) {
      if (e instanceof CameraTrackError) throw new HttpError(400, e.message);
      throw e;
    }
  });
  route("GET", /^\/api\/localize$/,async () => ({ok:true, localize:opts.localizeStatus?.() ?? null}));
  route("GET", /^\/api\/phone\/sync$/, async () => ({ ok: true, sync: opts.phoneSync?.() ?? null }));
}
