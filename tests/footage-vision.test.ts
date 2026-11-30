import { createHash } from "node:crypto";
import sharp from "sharp";
import { expect, it } from "vitest";
import { VlmClient } from "../src/infer/vlm.js";
import type { ChatPart } from "../src/infer/openai-compat.js";
import { analyzeFootageBlock, proposeFootageBlock, footageProposalSchema, footageVisionResultSchema } from "../scripts/footage-vision.js";
import type { FootageBlock } from "../scripts/footage-batches.js";
import { inspectHouseholdBlock } from "../scripts/footage-household.js";
import { inspectEpisodeBlock } from "../scripts/footage-episodes.js";

const shade = (i: number) => 30 + i * 18;
async function block(start: number, first: number, last: number): Promise<FootageBlock> {
  const frames = [];
  for (let index = start; index <= last; index++) {
    const gray = shade(index);
    const width = 208, height = 70;
    const jpeg = await sharp({ create: { width, height, channels: 3, background: { r: gray, g: gray, b: gray } } }).jpeg().toBuffer();
    frames.push({ index, ptsMs: index * 33.5, width, height, jpeg });
  }
  return { first, last, frames };
}
function client(reply: unknown, inspect?: (parts: ChatPart[]) => Promise<void>) {
  const fetchImpl: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    await inspect?.(body.messages[0].content);
    return Response.json({ model: "test-model", choices: [{ message: { content: JSON.stringify(reply) } }] });
  };
  return new VlmClient({ baseUrl: "http://unused", apiKey: "", model: "test-model", extraBody: {} }, { fetchImpl });
}
const note = (i: number) => ({ fromFrame: i, frame: i, evidence: "식탁이 보인다." });
const sighting = (i: number, match: { id: string; frame: number; evidence: string } | null = null) => ({
  tracks: [{ key: "C", kind: "cup", description: "흰 컵", anchors: [i], match }],
  observations: [{ ...note(i), signal: "cup_on_table", target: "C", actor: "unknown", actorId: null, confidence: "clear" }],
  sceneNotes: [note(i)],
});

it("모델에 실제 전송한 타일의 화소, 프레임 순서, 이미지 해시, 원본 PTS가 맞는다", async () => {
  const data = await block(0, 0, 5);
  const hashes: string[] = [];
  const observed: number[] = [];
  const result = await proposeFootageBlock(client(sighting(5), async parts => {
    const images = parts.filter(p => p.type === "image_url");
    expect(images.length).toBe(2);
    for (const [page, part] of images.entries()) {
      expect(part.image_url.detail).toBe("high");
      const bytes = Buffer.from(part.image_url.url.split(",")[1], "base64");
      hashes.push(createHash("sha256").update(bytes).digest("hex"));
      const { data: pixels, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
      for (let cell = 0; cell < Math.min(4, 6 - page * 4); cell++) {
        const x = cell % 2 * 208 + 100, y = Math.floor(cell / 2) * 96 + 45;
        observed.push(pixels[(y * info.width + x) * info.channels]);
      }
    }
  }), data);
  expect(observed).toEqual(data.frames.map(f => shade(f.index)));
  expect(result.sheets.map(s => s.sha256)).toEqual(hashes);
  expect(result.sheets.flatMap(s => s.frames)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(footageProposalSchema.parse(result).observations[0]).toMatchObject({ frame: 5, ptsMs: 167.5, actorId: null });
});

it("공유 프레임이 확인된 물건만 재시작 뒤 같은 ID를 받고, 확인 불가한 물건은 분리된다", async () => {
  const initial = await proposeFootageBlock(client(sighting(2)), await block(0, 0, 2));
  const old = initial.entities[0].id;
  const input = await block(2, 3, 5);
  const link = { id: old, frame: 2, evidence: "같은 프레임의 흰 컵, 손잡이와 식탁의 위치가 같다." };
  const same = await proposeFootageBlock(client(sighting(5, link)), input, JSON.parse(JSON.stringify(initial)));
  expect(same.observations[0].target).toBe(old);
  expect(same.entities[0]).toMatchObject({ firstFrame: 2, lastFrame: 5, anchors: [2, 5], link });
  const fresh = await proposeFootageBlock(client(sighting(5)), input, initial);
  expect(fresh.observations[0].target).not.toBe(old);
  const invalid = { ...link, frame: 1 };
  const split = await proposeFootageBlock(client(sighting(5, invalid)), input, initial);
  expect(split.entities[0]).toMatchObject({ firstFrame: 5, lastFrame: 5, anchors: [5], link: null,
    rejectedLink: { proposed: invalid, reason: "outside_shared_frame" } });
  expect(split.observations[0].target).toBe(split.entities[0].id);
  expect(split.observations[0].target).not.toBe(old);
  const ambiguous = sighting(5, link);
  ambiguous.tracks.push({ ...ambiguous.tracks[0], key: "C2" });
  const duplicate = await proposeFootageBlock(client(ambiguous), input, initial);
  expect(new Set(duplicate.entities.map(e => e.id)).size).toBe(2);
  for (const tracked of duplicate.entities) {
    expect(tracked.id).not.toBe(old);
    expect(tracked).toMatchObject({ anchors: [5], link: null, rejectedLink: { proposed: link, reason: "duplicate_claim" } });
  }
  await expect(proposeFootageBlock(client(sighting(2, link)), input, initial)).rejects.toThrow(/ownership/);
});

it("행위자를 뒷받침할 사람 자취나 프레임이 없으면 관찰을 확정하지 않는다", async () => {
  const input = await block(0, 0, 2);
  const reply = sighting(2);
  reply.observations[0].actor = "resident";
  await expect(proposeFootageBlock(client(reply), input)).rejects.toThrow(/human actor/);
  await expect(proposeFootageBlock(client({ tracks: [], observations: [], sceneNotes: [note(9)] }), input)).rejects.toThrow(/ownership/);
  const empty = await proposeFootageBlock(client({ tracks: [], observations: [], sceneNotes: [note(2)] }), input);
  expect(empty.observations).toEqual([]);
});

const bbox = { left: 250, top: 350, right: 450, bottom: 540 };
const localization = (id: string, shape: string, frames: number[], priorId: string | null = null) => ({
  id, shape, priorId, sights: frames.map(frame => ({ frame, box: bbox, detail: "프레임 안의 물체 외형" })),
});
const decision = (candidate: number, cues: string[], fromFrame: number, frame: number, actorId: string | null = null) => ({
  candidate, cues, fromFrame, frame, actorId, actor: actorId ? "resident" : "unknown", box: bbox, detail: "원본에서 확인된 관찰",
});
it("얼핏 TV처럼 설명된 주방에는 화면·시청 신호가 없고, 두 번째 모델에는 첫 번째 설명을 보내지 않는다", async () => {
  const input = await block(0, 0, 2);
  const tv = { ...sighting(2), tracks: [{ key: "T", kind: "tv", description: "incorrect description MUST_NOT_LEAK", anchors: [0,2], match: null }],
    observations: [{ ...note(2), signal: "viewing_area_empty", target: "T", actor: "unknown", actorId: null, confidence: "clear" }] };
  const proposal = await proposeFootageBlock(client(tv), input);
  const decisions = [decision(0, ["full_established_tv_seat_visible_empty"], 0, 2)];
  for (const objects of [[], [localization(proposal.entities[0].id, "known_tv_seat", [0,2])], [localization(proposal.entities[0].id, "television_set", [0,2])]]) {
    const result = await analyzeFootageBlock(client({ objects, decisions }, async parts => {
      expect(parts.filter(p => p.type === "text").map(p => p.text).join(" ")).not.toContain("MUST_NOT_LEAK");
      expect(parts.filter(p => p.type === "image_url")).toHaveLength(1);
    }), input, undefined, { proposal, profile: "first-pass" });
    expect(result.observations).toEqual([]);
    expect(result.verification.disposition).toEqual([{ candidate: 0, result: "insufficient" }]);
  }
  const otherPixels = { ...proposal, sheets: [{ frames: [0,1,2], sha256: "a".repeat(64) }] };
  await expect(analyzeFootageBlock(client({}), input, undefined, { proposal: otherPixels, profile: "wrong" })).rejects.toThrow(/image contents/);
});

it("컵과 사람의 실제 감지가 있어야 행동이 나오며, 개수대에 놓는 손을 못 봤으면 행위자는 모른다", async () => {
  const input = await block(0, 0, 3);
  const tracks = [{ key: "C", kind: "cup", description: "컵", anchors: [0,3], match: null },
    { key: "P", kind: "person", description: "사람", anchors: [0,3], match: null }];
  const observations = ["cup_carried", "cup_in_sink", "cup_in_sink"].map((signal, i) => ({
    ...note(i+1), fromFrame: 0, signal, target: "C", actor: "resident", actorId: "P", confidence: "clear",
  }));
  const proposal = await proposeFootageBlock(client({ tracks, observations, sceneNotes: [note(3)] }), input);
  const [c, p] = proposal.entities.map(e => e.id);
  const objects = [localization(c, "drinking_vessel", [0,1,2,3]), localization(p, "human", [0,1,2,3])];
  const decisions = [decision(0, ["grasped_vessel_moves_with_person"], 1, 1, p),
    decision(1, ["vessel_resting_inside_sink_basin"], 1, 2, p), decision(2, ["vessel_resting_inside_sink_basin"], 1, 3, p)];
  const result = await analyzeFootageBlock(client({ objects, decisions }), input, undefined, { proposal, profile: "test" });
  expect(footageVisionResultSchema.parse(result).observations).toMatchObject([{ signal: "cup_in_sink", actor: "unknown", actorId: null, frame: 2, ptsMs: 67 }]);
  expect(result.verification.disposition.map(d => d.result)).toEqual(["insufficient", "accepted", "repeated"]);
});

it("식탁 도착은 같은 사람이 실제로 다가가 전체 면을 보고 컵이 없을 때만 기록한다", async () => {
  const input = await block(0, 0, 3);
  const tracks = [{ key: "P", kind: "person", description: "사람", anchors: [0,3], match: null }];
  const proposal = await proposeFootageBlock(client({ tracks, observations: [], sceneNotes: [note(3)] }), input);
  const actorId = proposal.entities[0].id;
  const base = await analyzeFootageBlock(client({ objects: [localization(actorId, "human", [0,1,2,3])], decisions: [] }),
    input, undefined, { proposal, profile: "first-pass" });
  const phase = { phase: "approach_and_inspection", actorId, fromFrame: 1, frame: 3, actorBox: bbox,
    tableSights: [{ frame: 1, box: bbox },{ frame: 3, box: bbox }], priorTableFrame: null, table: "dining_table",
    visiblePeople: "one", wholeSurface: "visible", cupOnTable: "no", evidence: "사람이 테이블로 걸어와 고개를 숙인다." };
  for (const change of [{ wholeSurface: "obscured" }, { table: "other" }, { cupOnTable: "yes" }, { actorId: "someone-else" },
    { visiblePeople: "multiple" }, { phase: "inspecting" }, { fromFrame: 3 }]) {
    const r = await inspectHouseholdBlock(client({ phases: [{ ...phase, ...change }] }), input, base, "reviewed");
    expect(r.observations).toEqual([]);
  }
  const result = await inspectHouseholdBlock(client({ phases: [phase] }), input, base, "reviewed");
  expect(result.observations).toMatchObject([{ fromFrame: 1, frame: 3, fromPtsMs: 33.5, ptsMs: 100.5,
    household: { cup_free_table_arrival: actorId, people: [{ id: actorId, attention: "unknown" }] } }]);
});

it("원본 확장 구간에서 두 판독이 보증한 세 순간이 있어야 싱크대에 내려놓은 행위자가 기록된다", async () => {
  const data = await block(0, 0, 3);
  const marks = [0, 1, 2, 3].map(frame => ({ frame, box: bbox }));
  const tracks = [
    { key: "P", kind: "person", visibleAs: "live_person", sights: marks, traits: [{ type: "clothing_text_or_pattern", visible: "줄무늬" }] },
    { key: "C", kind: "cup", visibleAs: "real_drinking_vessel", sights: marks, traits: [{ type: "inside_outside_colors", visible: "초록 안쪽" }] },
  ].map(t => ({ ...t, prior: null, path: "ambiguous_or_new", competitors: "none_plausible", pathFrames: [], detail: "대상 외형" }));
  const shown = { what: "C", who: "P", action: "release_into_sink", role: "resident", fromFrame: 1, contactFrame: 2,
    frame: 3, detail: "손에서 컵이 떨어지고 컵이 개수대 안에 남는다.", terminal: "separated_hand_vessel_stays_in_basin",
    carry: null, release: { handAtEnd: { left: 500, right: 580, top: 260, bottom: 350 }, basinAtEnd: bbox, outcome: "clear_gap_and_supported" } };
  const full = await inspectEpisodeBlock(client({ tracks, events: [shown] }), data, "source");
  expect(full.observations).toMatchObject([{ fromFrame: 1, frame: 3, signal: "cup_in_sink", actor: "resident" }]);
  const closeHand = await inspectEpisodeBlock(client({ tracks, events: [{ ...shown, terminal: "unclear" }] }), data, "source");
  expect(closeHand.observations).toEqual([]);
  const stillTouching = await inspectEpisodeBlock(client({ tracks, events: [{ ...shown, release: { ...shown.release, handAtEnd: bbox } }] }), data, "source");
  expect(stillTouching.observations).toEqual([]);
  const stationary = { ...shown, action: "carry", terminal: "vessel_moves_with_hand", release: null,
    carry: { sameRoomLandmark: "싱크 모서리", atStart: bbox, atEnd: bbox } };
  const heldStill = await inspectEpisodeBlock(client({ tracks, events: [stationary] }), data, "source");
  expect(heldStill.observations).toEqual([]);
  const reflected = await inspectEpisodeBlock(client({ tracks: tracks.map(t => t.kind === "person" ? { ...t, visibleAs: "reflection_or_screen_image" } : t), events: [shown] }), data, "source");
  expect(reflected.observations).toEqual([]);
  const missingFinal = await inspectEpisodeBlock(client({ tracks: tracks.map(t => t.kind === "cup" ? { ...t, sights: marks.slice(0,-1) } : t), events: [shown] }), data, "source");
  expect(missingFinal.observations).toEqual([]);
  const priorCup = full.actorsAndVessels.find(t => t.kind === "cup")!.id;
  const afterGap = { ...tracks[1], sights: [{ frame: 5, box: bbox }], prior: priorCup, pathFrames: [3, 4, 5],
    path: "brief_occlusion_traced", detail: "색이 같다." };
  const gap = await inspectEpisodeBlock(client({ tracks: [afterGap], events: [] }), await block(4,4,5), "source", full);
  expect(gap.bindings[0].id).not.toBe(priorCup);
  expect(gap.aliases).toEqual([]);
});
