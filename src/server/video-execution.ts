import { join } from "node:path";

type Env = Record<string, string | undefined>;

/** A recording run owns a private test home. Model and camera settings still come from the filming server. */
export function videoExecutionEnv(input: Env): Env {
  if (input.NOONCHI_VIDEO_EXECUTION !== "1") return input;
  if (!input.RUNTIME_DIR?.trim() || !input.NOONCHI_LEARNING_SESSION?.trim() || !input.PHONE_VIDEO_DIR?.trim())
    throw new Error("영상 실행에는 RUNTIME_DIR, NOONCHI_LEARNING_SESSION, PHONE_VIDEO_DIR가 필요합니다.");
  const env = { ...input };
  for (const key of Object.keys(env))
    if (key.startsWith("THINQ_") || key.startsWith("TV_RELAY_")) delete env[key];
  return { ...env, HOST: "127.0.0.1", PHONE_HOST: "127.0.0.1", PORT: input.PORT || "0", PHONE_PORT: input.PHONE_PORT || "0",
    HUB: "memory", REDIS_URL: "", IR_FAKE: "", HUB_URL: "", PHONE_URL: "", PHONE_PHOTO_DIR: "", ALLOWED_ORIGINS: "",
    RUNTIME_DIR: join(input.RUNTIME_DIR, "video-execution") };
}
