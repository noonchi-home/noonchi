import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { exportYoloKeywords, sendYoloVideoFrames } from "../scripts/keyword-video.js";
import { parsePacket } from "../src/phone/packet.js";

async function withExport(run: (options: {
  baseUrl: string;
  out: string;
  play: (respond: (response: ServerResponse) => void) => Promise<void>;
}) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "keyword-export-test-"));
  let subscriber: ServerResponse | undefined;
  const server = createServer((request, response) => {
    if (request.url !== "/perception/keywords") {
      response.writeHead(404).end();
      return;
    }
    subscriber = response;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(": connected\r\n\r\n");
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP address");
    await run({
      baseUrl: `http://127.0.0.1:${address.port}`,
      out: join(dir, "output.md"),
      play: async (respond) => {
        if (!subscriber) throw new Error("Playback began before the stream connected");
        respond(subscriber);
      },
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}

it("exports the server's timed keyword text including results after playback ends", async () => {
  await withExport(async ({ baseUrl, out, play }) => {
    const { jsonl } = await exportYoloKeywords({ baseUrl, out, clip: "phone.mp4", footer: (lastOffsetMs) => ["", `마지막 프레임 ${lastOffsetMs}ms`], play: async ({ waitForKeywords }) => {
      await play((response) => {
        response.write('event: keywords\r\ndata: {"source":"yolo","session":"170663a8-ebc8-407a-9f54-987cf2e98dfc","at_ms":1500,"epoch_ms":1700000001500,"captured_ms":1700000001590,"text":"컵"}\r\n\r\n');
        setTimeout(() => {
          response.write('event: key');
          response.write('words\ndata: {"source":"yolo","session":"170663a8-ebc8-407a-9f54-987cf2e98dfc","at_ms":2750,"epoch_ms":1700000002750,"captured_ms":1700000002900,"text":"사람"}\n\n');
          response.write('event: complete\ndata: {"at_ms":3200,"status":"ok"}\n\n');
        }, 20);
      });
      await waitForKeywords(2750);
    } });
    expect(readFileSync(jsonl, "utf8").trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      { t: "2023-11-15T07:13:21.500+09:00", text: "컵" },
      { t: "2023-11-15T07:13:22.750+09:00", text: "사람" },
    ]);
    expect(readFileSync(out, "utf8")).toContain("## 영상 2.8초\n```\n사람\n```");
    expect(readFileSync(out, "utf8")).toContain("마지막 프레임 3200ms");
  });
});

it("reports worker errors and an interrupted stream instead of exporting partial output", async () => {
  await withExport(async ({ baseUrl, out, play }) => {
    let replay: Promise<void> | undefined;
    await expect(exportYoloKeywords({ baseUrl, out, clip: "phone.mp4", play: ({ waitForKeywords }) => {
      replay = play((response) => {
        response.end('event: complete\ndata: {"at_ms":0,"status":"error","error":"model unavailable"}\n\n');
      }).then(() => waitForKeywords(2000));
      return replay;
    } })).rejects.toThrow("model unavailable");
    await expect(replay).rejects.toThrow("model unavailable");
    await expect(exportYoloKeywords({ baseUrl, out, clip: "phone.mp4", play: () => play((response) => response.end()) }))
      .rejects.toThrow(/complete/i);
    expect(() => readFileSync(out)).toThrow(/ENOENT/);
  });
});

const hasVideoTools = ["ffmpeg", "ffprobe"].every((tool) => spawnSync(tool, ["-version"], { stdio: "ignore" }).status === 0);

it.skipIf(!hasVideoTools)("decodes every 200ms from the start and sends real JPEGs through the video phone socket", async () => {
  const dir = mkdtempSync(join(tmpdir(), "keyword-frames-test-"));
  const clip = "test.mp4";
  const socket = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  const offsets: number[] = [];
  const acknowledgements: number[] = [];
  const packetErrors: string[] = [];
  let path: string | undefined;
  socket.on("connection", (client, request) => {
    path = request.url;
    client.on("message", (data, binary) => {
      if (!binary || !Buffer.isBuffer(data)) return;
      const packet = parsePacket(data);
      if (!("header" in packet) || packet.header.kind !== "engine" || packet.header.media?.clip !== clip) {
        packetErrors.push(JSON.stringify(packet));
        return;
      }
      if (packet.jpeg[0] !== 0xff || packet.jpeg[1] !== 0xd8) packetErrors.push("Not a JPEG");
      offsets.push(packet.header.media.offsetMs);
    });
  });
  try {
    await once(socket, "listening");
    const address = socket.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP address");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=64x36:rate=25:duration=2.6",
      "-c:v", "mpeg4", join(dir, clip)]);
    const result = await sendYoloVideoFrames({ videoDir: dir, clip, phoneUrl: `http://127.0.0.1:${address.port}`,
      waitForKeywords: async (offsetMs) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(offsets.at(-1)).toBe(offsetMs);
        acknowledgements.push(offsetMs);
      },
    });
    expect(result).toEqual({ durationMs: 2600, frames: 13 });
    expect(path).toBe("/phone/events?video=test.mp4");
    expect(packetErrors).toEqual([]);
    expect(acknowledgements).toEqual([2000]);
    expect(offsets).toEqual([0, 200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400]);
  } finally {
    for (const client of socket.clients) client.terminate();
    await new Promise<void>((resolve) => socket.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
