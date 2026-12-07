type Env = Record<string, string | undefined>;

export type PerceptionMode = "legacy" | "local-cpu" | "aws-gpu";

export function loadPerceptionMode(env: Env): PerceptionMode {
  const mode = env.PERCEPTION_MODE?.trim();
  if (!mode) return "legacy";
  if (mode === "local-cpu" || mode === "aws-gpu") return mode;
  throw new Error("PERCEPTION_MODE는 local-cpu 또는 aws-gpu여야 합니다.");
}

export function perceptionBaseUrl(env: Env, key: "YOLO_BASE_URL" | "VLM_BASE_URL", mode: PerceptionMode): string {
  const raw = env[key]?.trim();
  if (!raw) throw new Error(`PERCEPTION_MODE=${mode}에 ${key}가 필요합니다.`);
  const url = URL.parse(raw);
  if (!url || !/^https?:\/\//i.test(raw) || url.username || url.password || raw.includes("?") || raw.includes("#")) {
    throw new Error(`${key}는 사용자 정보, 쿼리 문자열, 프래그먼트가 없는 HTTP 또는 HTTPS 주소여야 합니다.`);
  }
  return url.href.replace(/\/+$/, "");
}
