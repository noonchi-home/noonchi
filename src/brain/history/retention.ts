// 사진 보관: 분석한 엔진 프레임은 디스크에 쓰지 않는다. 디스크에는 폰 사진 찍기 사진과 DATASET_COLLECT=1일 때의 시험 자료만 쓰고
// photos 표에 적는다. 보관 기간(PHOTO_RETENTION_DAYS, DATASET_RETENTION_DAYS, 기본 7일)이 지나면 파일(같은 이름의 .json 포함)과 표 줄을 지운다.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EngineFrame } from "../../contract/observe.js";
import type { HistoryDb } from "./db.js";

const DAY_MS = 86_400_000;

const days = (env: Record<string, string | undefined>, key: string) => {
  const raw = env[key]?.trim();
  if (!raw) return 7;
  const v = Number(raw);
  if (!Number.isFinite(v) || v <= 0) throw new Error(`${key}=${raw}: 0보다 큰 숫자(일)여야 합니다`);
  return v;
};

/** 보관 기간(일). 틀린 값이면 시작을 막는다. */
export function loadRetention(env: Record<string, string | undefined>): { photoDays: number; datasetDays: number } {
  return { photoDays: days(env, "PHOTO_RETENTION_DAYS"), datasetDays: days(env, "DATASET_RETENTION_DAYS") };
}

interface RetentionSweep { photoDays: number; datasetDays: number; nowMs: number }

export function queueExpiredPhotos(db: HistoryDb, o: RetentionSweep): { photos: number; dataset: number } {
  return db.tx(() => {
    const out = { photos: 0, dataset: 0 };
    db.removeExpiredHouseholdPhotos(o.nowMs - o.photoDays * DAY_MS);
    const retainedPaths = new Set<string>();
    const expired = db.listPhotos().filter((photo) => {
      const keep = (photo.origin === "dataset" ? o.datasetDays : o.photoDays) * DAY_MS;
      if (o.nowMs - photo.atMs >= keep) return true;
      retainedPaths.add(photo.path);
      return false;
    });
    for (const photo of expired) {
      db.removePhoto(photo.id);
      if (!retainedPaths.has(photo.path)) db.queuePhotoDeletion(photo.path);
      if (photo.origin === "dataset") out.dataset++;
      else out.photos++;
    }
    return out;
  });
}

export function removeQueuedPhotoFiles(db: HistoryDb): { removed: string[]; errors: unknown[] } {
  const removed: string[] = [];
  const errors: unknown[] = [];
  for (const path of db.queuedPhotoDeletions()) {
    try {
      rmSync(path, { force: true });
      rmSync(path.replace(/\.jpe?g$/i, ".json"), { force: true });
      removed.push(path);
    } catch (e) {
      errors.push(e);
    }
  }
  return { removed, errors };
}

export function sweep(db: HistoryDb, o: RetentionSweep): { photos: number; dataset: number } {
  const out = queueExpiredPhotos(db, o);
  const { removed, errors } = removeQueuedPhotoFiles(db);
  db.confirmPhotoDeletions(removed);
  if (errors.length) throw errors[0];
  return out;
}

/** DATASET_COLLECT=1일 때만 쓰는 시험 자료 저장: dir/<날짜>/<프레임>-<촬영 ms>.jpg와 같은 이름의 .json(크기·자세·카메라). */
export function datasetWriter(dir: string, db: HistoryDb): (frame: EngineFrame) => void {
  return (frame) => {
    const day = db.dayOf(frame.capturedAtMs);
    const name = `${frame.id}-${frame.capturedAtMs}`;
    mkdirSync(join(dir, day), { recursive: true });
    const path = join(dir, day, `${name}.jpg`);
    writeFileSync(path, frame.jpeg);
    writeFileSync(join(dir, day, `${name}.json`), JSON.stringify({
      id: frame.id, captured_at_ms: frame.capturedAtMs, latest_at_ms: frame.latestAtMs, sha256: frame.sha256, width: frame.width, height: frame.height, eye: frame.eye, view: frame.view,
    }, null, 2));
    db.addPhoto({ id: `${day}/${name}`, atMs: frame.capturedAtMs, path, origin: "dataset" });
  };
}
