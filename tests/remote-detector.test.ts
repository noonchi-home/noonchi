import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import jpeg from "jpeg-js";
import { describe, expect, it, onTestFinished } from "vitest";
import { createRemoteDetector } from "../src/observe/remote-detector.js";
import { maskCells } from "../src/shared/mask.js";

const SEG = "yolo26s-seg";
const POSE = "yolo26n-pose";
const KEY = "test-remote-key";
const HEADER_LENGTH = "inference-header-content-length";
const PLANE = 640 * 640;
const ANCHORS = 8400;
const PHOTO = Buffer.from(jpeg.encode({ width: 320, height: 180, data: Buffer.alloc(320 * 180 * 4, Buffer.from([255, 0, 0, 255])) }, 100).data);

async function serve(handle: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void) {
  const server = createServer((req, res) => {
    Promise.resolve().then(() => handle(req, res)).catch(() => res.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => new Promise<void>((resolve, reject) => {
    server.close((err) => err ? reject(err) : resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("HTTP test address missing");
  return `http://127.0.0.1:${address.port}/inference/`;
}

async function requestBytes(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) if (Buffer.isBuffer(chunk)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

type WireOutput = { name: string; shape: number[]; data: Float32Array; datatype?: string; byteLength?: number };

function binaryReply(res: ServerResponse, model: string, outputs: WireOutput[], trim = 0) {
  const json = Buffer.from(JSON.stringify({
    model_name: model,
    model_version: "1",
    outputs: outputs.map(({ name, shape, data, datatype = "FP32", byteLength = data.byteLength }) => ({
      name, shape, datatype, parameters: { binary_data_size: byteLength },
    })),
  }));
  const tensors = outputs.map(({ data }) => Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  const body = Buffer.concat([json, ...tensors]);
  res.writeHead(200, { "Content-Type": "application/octet-stream", [HEADER_LENGTH]: json.byteLength });
  res.end(body.subarray(0, body.length - trim));
}

function segOutputs(present: boolean): [WireOutput, WireOutput] {
  const dets = new Float32Array(116 * ANCHORS);
  const proto = new Float32Array(32 * 160 * 160);
  if (present) {
    const box = (anchor: number, coords: number[], cls: number, score: number) => {
      coords.forEach((v, row) => { dets[row * ANCHORS + anchor] = v; });
      dets[(4 + cls) * ANCHORS + anchor] = score;
    };
    box(0, [240, 320, 64, 120], 0, 0.9);
    box(1, [320, 320, 96, 64], 41, 0.9);
    box(2, [322, 320, 96, 64], 41, 0.8);
    box(3, [400, 300, 120, 60], 57, 0.7);
    dets[84 * ANCHORS + 1] = 1;
    dets[84 * ANCHORS + 2] = 1;
    for (let y = 76; y <= 83; y++) proto.fill(1, y * 160 + 72, y * 160 + 80);
  }
  return [
    { name: "output0", shape: [1, 116, ANCHORS], data: dets },
    { name: "output1", shape: [1, 32, 160, 160], data: proto },
  ];
}

function poseOutput(): WireOutput {
  const data = new Float32Array(56 * ANCHORS);
  [240, 320, 64, 120, 0.9].forEach((v, row) => { data[row * ANCHORS] = v; });
  for (let k = 0; k < 17; k++) {
    data[(5 + k * 3) * ANCHORS] = 240 + k * 2;
    data[(6 + k * 3) * ANCHORS] = 320 + k * 2;
    data[(7 + k * 3) * ANCHORS] = 0.75;
  }
  return { name: "output0", shape: [1, 56, ANCHORS], data };
}

const options = (baseUrl: string) => ({ baseUrl, model: SEG, poseModel: POSE, apiKey: KEY, poseEvery: 2, timeoutMs: 5_000 });

describe("remote YOLO on Triton HTTP", () => {
  it("sends the RGB tensor and returns original-pixel masks, landmarks and pose", async () => {
    const calls: { method?: string; path?: string; headers: IncomingMessage["headers"]; body: Buffer }[] = [];
    const baseUrl = await serve(async (req, res) => {
      calls.push({ method: req.method, path: req.url, headers: req.headers, body: await requestBytes(req) });
      if (req.url?.includes(POSE)) binaryReply(res, POSE, [poseOutput()]);
      else binaryReply(res, SEG, segOutputs(true).reverse());
    });
    const detector = createRemoteDetector(options(baseUrl));
    expect([detector.name, detector.pose, detector.provider]).toEqual([SEG, POSE, "remote"]);
    expect(calls).toEqual([]);

    const result = await detector.detect(PHOTO);
    expect([result.width, result.height]).toEqual([320, 180]);
    expect(result.detections.map((d) => d.label)).toEqual(["person", "cup"]);
    const cup = result.detections[1]!;
    expect(cup.box).toEqual([144, 82, 16, 16]);
    expect(cup.foot).toEqual([152, 98]);
    expect(maskCells(cup.mask).reduce((a, b) => a + b, 0)).toBe(64);
    expect(result.landmarks?.map((l) => [l.cls, l.box])).toEqual([[57, [170, 65, 60, 30]]]);
    expect(result.poses?.[0]?.box).toEqual([104, 60, 32, 60]);
    expect(result.poses?.[0]?.keypoints).toHaveLength(17);
    expect(result.poses?.[0]?.keypoints[16]).toEqual([136, 106, 0.75]);
    expect(result.ms).toBeGreaterThan(0);
    expect(result.poseMs).toBeGreaterThan(0);

    expect(calls.map(({ path }) => path)).toEqual([`/inference/v2/models/${SEG}/infer`, `/inference/v2/models/${POSE}/infer`]);
    const tensors = calls.map(({ method, headers, body }, i) => {
      expect(method).toBe("POST");
      expect(headers.authorization).toBe(`Bearer ${KEY}`);
      expect(headers["content-type"]).toBe("application/octet-stream");
      expect(Number(headers["content-length"])).toBe(body.length);
      const headerLength = Number(headers[HEADER_LENGTH]);
      expect(JSON.parse(body.toString("utf8", 0, headerLength))).toEqual({
        inputs: [{ name: "images", datatype: "FP32", shape: [1, 3, 640, 640], parameters: { binary_data_size: 3 * PLANE * 4 } }],
        outputs: (i === 0 ? ["output0", "output1"] : ["output0"]).map((name) => ({ name, parameters: { binary_data: true } })),
      });
      return body.subarray(headerLength);
    });
    const [seg, pose] = tensors;
    expect(seg!.length).toBe(3 * PLANE * 4);
    expect(seg!.readFloatLE(0)).toBeCloseTo(114 / 255, 6);
    expect(seg!.readFloatLE(140 * 640 * 4)).toBeCloseTo(1, 2);
    expect(seg!.readFloatLE((PLANE + 140 * 640) * 4)).toBeCloseTo(0, 2);
    expect(seg!.readFloatLE((2 * PLANE + 140 * 640) * 4)).toBeCloseTo(0, 2);
    expect(pose!.equals(seg!)).toBe(true);
  });

  it("runs pose on consecutive-person cadence and immediately after a frame without detections", async () => {
    let segments = 0;
    let poses = 0;
    const baseUrl = await serve(async (req, res) => {
      await requestBytes(req);
      if (req.url?.includes(POSE)) {
        poses++;
        binaryReply(res, POSE, [poseOutput()]);
      } else binaryReply(res, SEG, segOutputs(++segments !== 4));
    });
    const detector = createRemoteDetector(options(baseUrl));
    expect((await detector.detect(PHOTO)).poses).toHaveLength(1);
    expect((await detector.detect(PHOTO)).poses).toBeUndefined();
    expect((await detector.detect(PHOTO)).poses).toHaveLength(1);
    expect(await detector.detect(PHOTO)).toMatchObject({ detections: [], landmarks: [] });
    expect((await detector.detect(PHOTO)).poses).toHaveLength(1);
    expect([segments, poses]).toEqual([5, 3]);
  });

  it("omits the authorization header and pose requests when both are unconfigured", async () => {
    const calls: Array<string | undefined> = [];
    const baseUrl = await serve(async (req, res) => {
      calls.push(req.headers.authorization);
      await requestBytes(req);
      binaryReply(res, SEG, segOutputs(true));
    });
    const detector = createRemoteDetector({ ...options(baseUrl), apiKey: "", poseModel: null });
    expect(detector.pose).toBeNull();
    const result = await detector.detect(PHOTO);
    expect(result.detections[0]?.label).toBe("person");
    expect(result.poses).toBeUndefined();
    expect(calls).toEqual([undefined]);
  });

  it.each(["model", "shape", "datatype", "advertised bytes", "truncated body", "output name"])("rejects a mismatched %s", async (field) => {
    const baseUrl = await serve(async (req, res) => {
      await requestBytes(req);
      const [det, proto] = segOutputs(false);
      if (field === "shape") det.shape = [1, 8400, 116];
      if (field === "datatype") det.datatype = "INT32";
      if (field === "advertised bytes") det.byteLength = det.data.byteLength - 4;
      if (field === "output name") proto.name = "output0";
      binaryReply(res, field === "model" ? "another-model" : SEG, [det, proto], field === "truncated body" ? 4 : 0);
    });
    const detector = createRemoteDetector(options(baseUrl));
    await expect(detector.detect(PHOTO)).rejects.toThrow(/YOLO.*응답/);
  });

  it("returns an HTTP failure without following redirects or exposing upstream error bodies", async () => {
    const paths: Array<string | undefined> = [];
    const baseUrl = await serve(async (req, res) => {
      paths.push(req.url);
      await requestBytes(req);
      if (paths.length === 1) res.writeHead(307, { location: "/different-endpoint" });
      else if (paths.length === 2) res.writeHead(503);
      res.end(`upstream response echoes ${KEY}`);
    });
    const detector = createRemoteDetector(options(baseUrl));
    await expect(detector.detect(PHOTO)).rejects.toThrow(/^.*HTTP 307$/);
    await expect(detector.detect(PHOTO)).rejects.toThrow(/^.*HTTP 503$/);
    expect(paths).toEqual(Array(2).fill(`/inference/v2/models/${SEG}/infer`));
  });

  it("times out when the response headers arrive but the tensor body stalls", async () => {
    let headersSent = false;
    const baseUrl = await serve(async (req, res) => {
      await requestBytes(req);
      res.writeHead(200, { "Content-Type": "application/octet-stream", [HEADER_LENGTH]: "100" });
      res.flushHeaders();
      headersSent = true;
    });
    const detector = createRemoteDetector({ ...options(baseUrl), timeoutMs: 700 });
    await expect(detector.detect(PHOTO)).rejects.toThrow(/시간 초과/);
    expect(headersSent).toBe(true);
  });
});
