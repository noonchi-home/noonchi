import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startFakeOpenAI } from "../scripts/fake-openai.js";
import { VlmClient } from "../src/infer/vlm.js";
import { createDetector, loadDetectorConfig } from "../src/observe/pipeline.js";
import { startServer, type RunningServer } from "../src/server/start.js";

describe("YOLO 인식 설정", () => {
  it("로컬 CPU는 BRAIN_YOLO_PROVIDER가 DML이어도 CPU로 고정한다", () => {
    expect(loadDetectorConfig({ BRAIN_YOLO_PROVIDER: "dml" })).toMatchObject({ kind: "local", required: false, spec: { provider: "dml" } });
    expect(loadDetectorConfig({ PERCEPTION_MODE: "local-cpu", BRAIN_YOLO_PROVIDER: "dml" })).toMatchObject({
      kind: "local", required: true, spec: { provider: "cpu" },
    });
  });

  it("AWS는 로컬 YOLO 설정 없이 Triton 모델과 전용 인증 키를 고른다", () => {
    const env = { PERCEPTION_MODE: "aws-gpu", YOLO_BASE_URL: "https://triton.example.test/", BRAIN_YOLO_PROVIDER: "dml", VLM_API_KEY: "vision" };
    expect(loadDetectorConfig(env)).toEqual({
      kind: "remote",
      options: { baseUrl: "https://triton.example.test", model: "yolo26s-seg", poseModel: "yolo26n-pose", apiKey: "", poseEvery: 3, timeoutMs: 5000 },
    });
    expect(loadDetectorConfig({
      ...env, YOLO_MODEL: "seg", YOLO_POSE_MODEL: "off", YOLO_API_KEY: "detection", YOLO_TIMEOUT_MS: "250", BRAIN_POSE_EVERY: "7",
    })).toMatchObject({ options: { model: "seg", poseModel: null, apiKey: "detection", timeoutMs: 250, poseEvery: 7 } });
  });

  it("AWS의 잘못된 주소와 제한 시간을 설정 오류로 보고한다", () => {
    expect(() => loadDetectorConfig({ PERCEPTION_MODE: "aws-gpu" })).toThrow(/YOLO_BASE_URL/);
    const env = { PERCEPTION_MODE: "aws-gpu", YOLO_BASE_URL: "http://127.0.0.1:8501" };
    const invalid = { ...env, YOLO_BASE_URL: "https://user:secret@triton.example.test" };
    expect(() => loadDetectorConfig(invalid)).toThrow(/YOLO_BASE_URL/);
    expect(() => loadDetectorConfig(invalid)).not.toThrow(/secret/);
    for (const YOLO_TIMEOUT_MS of ["-1", "0", "Infinity", "NaN", "0.1", "2147483648"]) {
      expect(() => loadDetectorConfig({ ...env, YOLO_TIMEOUT_MS })).toThrow(/YOLO_TIMEOUT_MS/);
    }
  });

  it("로컬 CPU 감지 파일이 없으면 시작 오류를 내고 기존 모드는 VLM만 쓴다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "missing-yolo-"));
    try {
      const env = { BRAIN_YOLO_PATH: join(dir, "missing.onnx") };
      expect(await createDetector(env, () => {})).toBeNull();
      await expect(createDetector({ ...env, PERCEPTION_MODE: "local-cpu" }, () => {})).rejects.toThrow(/YOLO.*brain-yolo-fetch/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("서버 인식 설정", () => {
  it.each([
    { perception: "local-cpu", inference: "openai", provider: "cpu", detector: "yolo26s-seg", vlm: "gpt-5.5", llm: "gpt-5.4-mini" },
    { perception: "local-cpu", inference: "vllm", provider: "cpu", detector: "yolo26s-seg", vlm: "vlm", llm: "pam" },
    { perception: "aws-gpu", inference: "openai", provider: "remote", detector: "yolo26s-seg", vlm: "vlm", llm: "gpt-5.4-mini" },
    { perception: "aws-gpu", inference: "vllm", provider: "remote", detector: "yolo26s-seg", vlm: "vlm", llm: "pam" },
  ])("$perception 인식과 $inference 판단은 시험 및 실제 제어 모드에서 유지된다", async (config) => {
    const dir = mkdtempSync(join(tmpdir(), "perception-mode-"));
    const fake = await startFakeOpenAI();
    const logs: string[] = [];
    const base = `${fake.url}/v1`;
    let server: RunningServer | undefined;
    try {
      server = await startServer({
        env: {
          HUB: "memory", HOME_ID: "oneroom", BRAIN: "1", PHONE_PORT: "0", PORT: "0", RUNTIME_DIR: dir, REFLECT_AT: "off",
          PERCEPTION_MODE: config.perception, INFERENCE_MODE: config.inference, BRAIN_YOLO_PROVIDER: "dml",
          YOLO_BASE_URL: fake.url, YOLO_API_KEY: "yolo-test-secret", VLM_BASE_URL: base, VLM_API_KEY: "vlm-test-secret",
          PAM_LLM_BASE_URL: base, OPENAI_BASE_URL: base, OPENAI_API_KEY: "openai-test-secret", THINQ_TOKEN: "test-control",
        },
        log: (line) => logs.push(line),
        irPorts: async () => [],
      });
      const { url } = server;
      const read = async (path: string) => {
        const response = await fetch(`${url}${path}`);
        expect(response.status).toBe(200);
        const body = await response.text();
        expect(body).not.toMatch(/(?:yolo|vlm|openai)-test-secret/);
        return JSON.parse(body);
      };
      for (const mode of ["test", "live"]) {
        const response = await fetch(`${url}/api/setup/mode`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode, confirm: true }),
        });
        expect(response.status).toBe(200);
        expect(server.mode).toBe(mode);
        expect(await read("/api/brain")).toMatchObject({
          perception_mode: config.perception, provider: config.provider, detector: config.detector, vlm_model: config.vlm,
        });
        expect(await read("/api/health")).toMatchObject({
          ready: { inference_mode: config.inference, vlm: { model: config.vlm, reachable: true }, llm: { model: config.llm, reachable: true } },
        });
      }
      expect(logs.join("\n")).not.toMatch(/(?:yolo|vlm|openai)-test-secret/);
    } finally {
      await server?.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("주입된 VLM과 비어 있는 감지기로 원격 주소 없이 오프라인 흐름을 열 수 있다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "offline-perception-"));
    let server: RunningServer | undefined;
    try {
      server = await startServer({
        env: { HUB: "memory", HOME_ID: "oneroom", BRAIN: "1", PHONE_PORT: "0", PORT: "0", RUNTIME_DIR: dir, REFLECT_AT: "off", PERCEPTION_MODE: "aws-gpu" },
        brain: { detector: null, vlm: new VlmClient({ baseUrl: "http://127.0.0.1:9/v1", model: "recorded", apiKey: "", extraBody: {} }) },
        log: () => {}, irPorts: async () => [],
      });
      const response = await fetch(`${server.url}/api/brain`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ perception_mode: "aws-gpu", provider: null, vlm_model: "recorded" });
    } finally {
      await server?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
