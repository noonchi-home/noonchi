import { endianness } from "node:os";
import { z } from "zod";
import {
  createYoloDetection, jpegDecoder, YOLO26_INPUT_SHAPE, YOLO26_POSE_SHAPE, YOLO26_PROTO_SHAPE, YOLO26_SEG_SHAPE,
  type Detector, type JpegDecoder, type YoloTensor,
} from "./detector.js";

interface RemoteDetectorOptions {
  baseUrl: string;
  model: string;
  poseModel: string | null;
  apiKey: string;
  poseEvery: number;
  timeoutMs: number;
}

const HEADER_LENGTH = "Inference-Header-Content-Length";
const MAX_HEADER = 64 * 1024;
const FLOAT_BYTES = Float32Array.BYTES_PER_ELEMENT;
const BIG_ENDIAN = endianness() === "BE";
const tensorBytes = (shape: readonly number[]) => shape.reduce((n, dim) => n * dim, FLOAT_BYTES);

const OUTPUT0 = "output0", OUTPUT1 = "output1";
const SEG = [{ name: OUTPUT0, shape: YOLO26_SEG_SHAPE }, { name: OUTPUT1, shape: YOLO26_PROTO_SHAPE }];
const POSE = [{ name: OUTPUT0, shape: YOLO26_POSE_SHAPE }];
type OutputSpec = { name: string; shape: readonly number[] };

const Reply = z.object({
  model_name: z.string(),
  outputs: z.array(z.object({
    name: z.string(),
    datatype: z.literal("FP32"),
    shape: z.array(z.int().positive()).min(1).max(4),
    parameters: z.object({ binary_data_size: z.int().positive() }),
  })).min(1).max(2),
});

class TritonError extends Error {}

async function readBinaryReply(response: Response, totalTensorBytes: number) {
  const length = response.headers.get(HEADER_LENGTH);
  const headerBytes = Number(length);
  if (!length || !/^\d+$/.test(length) || headerBytes < 1 || headerBytes > MAX_HEADER || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new TritonError("YOLO 원격 응답의 바이너리 헤더 길이가 올바르지 않습니다");
  }
  // Triton의 JSON 헤더 길이는 임의다. 다음 FP32 데이터를 복사 없이 읽도록 시작점을 맞춘다.
  const padding = (FLOAT_BYTES - headerBytes % FLOAT_BYTES) % FLOAT_BYTES;
  const body = Buffer.alloc(padding + headerBytes + totalTensorBytes).subarray(padding);
  const reader = response.body.getReader();
  let received = 0;
  let finished = false;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        finished = true;
        break;
      }
      if (received + chunk.value.byteLength > body.length) break;
      body.set(chunk.value, received);
      received += chunk.value.byteLength;
    }
  } finally {
    if (!finished) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!finished || received !== body.length) throw new TritonError("YOLO 원격 응답의 바이트 수가 올바르지 않습니다");
  return { body, headerBytes };
}

function decodeBinaryReply(body: Buffer, headerBytes: number, model: string, specs: readonly OutputSpec[]): YoloTensor[] {
  let json: unknown;
  try {
    json = JSON.parse(body.toString("utf8", 0, headerBytes));
  } catch {
    throw new TritonError("YOLO 원격 응답의 JSON 헤더가 올바르지 않습니다");
  }
  const reply = Reply.safeParse(json);
  if (!reply.success || reply.data.model_name !== model || reply.data.outputs.length !== specs.length) {
    throw new TritonError("YOLO 원격 응답의 모델 또는 출력 정보가 올바르지 않습니다");
  }
  if (BIG_ENDIAN) body.subarray(headerBytes).swap32();
  let offset = headerBytes;
  const outputs = new Map<string, YoloTensor>();
  for (const out of reply.data.outputs) {
    const spec = specs.find(({ name }) => name === out.name);
    if (!spec || outputs.has(out.name) || out.shape.length !== spec.shape.length || out.shape.some((dim, i) => dim !== spec.shape[i])) {
      throw new TritonError("YOLO 원격 응답의 출력 이름 또는 형상이 올바르지 않습니다");
    }
    const bytes = tensorBytes(spec.shape);
    if (out.parameters.binary_data_size !== bytes) throw new TritonError("YOLO 원격 응답의 출력 바이트 수가 올바르지 않습니다");
    outputs.set(out.name, { data: new Float32Array(body.buffer, body.byteOffset + offset, bytes / FLOAT_BYTES), dims: spec.shape });
    offset += bytes;
  }
  return specs.map(({ name }) => outputs.get(name)!);
}

function tritonModel(options: RemoteDetectorOptions, model: string, specs: readonly OutputSpec[]) {
  let url: URL;
  try {
    url = new URL(options.baseUrl);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || !model || model === "." || model === "..") {
      throw new Error();
    }
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/v2/models/${encodeURIComponent(model)}/infer`;
  } catch {
    throw new Error("YOLO 원격 추론 주소 또는 모델 이름이 올바르지 않습니다");
  }
  const head = Buffer.from(JSON.stringify({
    inputs: [{ name: "images", datatype: "FP32", shape: YOLO26_INPUT_SHAPE, parameters: { binary_data_size: tensorBytes(YOLO26_INPUT_SHAPE) } }],
    outputs: specs.map(({ name }) => ({ name, parameters: { binary_data: true } })),
  }));
  const headers: Record<string, string> = { "Content-Type": "application/octet-stream", [HEADER_LENGTH]: String(head.byteLength) };
  if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;
  const totalTensorBytes = specs.reduce((n, { shape }) => n + tensorBytes(shape), 0);

  return async (input: Float32Array) => {
    const signal = AbortSignal.timeout(options.timeoutMs);
    try {
      const body = Buffer.concat([head, Buffer.from(input.buffer, input.byteOffset, input.byteLength)]);
      if (BIG_ENDIAN) body.subarray(head.byteLength).swap32();
      const response = await fetch(url, { method: "POST", headers, body, signal, redirect: "manual" });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new TritonError(`YOLO 원격 추론 HTTP ${response.status}`);
      }
      const reply = await readBinaryReply(response, totalTensorBytes);
      return decodeBinaryReply(reply.body, reply.headerBytes, model, specs);
    } catch (err) {
      if (err instanceof TritonError) throw err;
      if (signal.aborted) throw new Error("YOLO 원격 추론 시간 초과");
      throw new Error("YOLO 원격 추론 연결 실패");
    }
  };
}

export function createRemoteDetector(options: RemoteDetectorOptions): Detector {
  const segment = tritonModel(options, options.model, SEG);
  const pose = options.poseModel === null ? null : tritonModel(options, options.poseModel, POSE);
  let decoder: Promise<JpegDecoder> | undefined;
  let decoderName: string | undefined;
  return {
    name: options.model,
    pose: options.poseModel,
    provider: "remote",
    get decoder() { return decoderName; },
    detect: createYoloDetection({
      jpeg: () => decoder ??= jpegDecoder().then((jpeg) => {
        decoderName = jpeg.name;
        return jpeg;
      }),
      segment: async (input) => {
        const [out, protos] = await segment(input);
        return [out!, protos!];
      },
      pose: pose && (async (input) => (await pose(input))[0]!),
      poseEvery: options.poseEvery,
    }),
  };
}
