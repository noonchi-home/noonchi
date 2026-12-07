import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { RegisteredPanel, ViewingPositionReading } from "../src/contract/observe.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const coordinate = z.number().finite();
const sourcePhoto = z.object({ index: z.int().nonnegative(), offsetMs: z.int().nonnegative(), sha: digest });
const detectionId = z.string().regex(/^d[1-9]\d*$/);
const vacancyReview = z.object({
  source: digest, device: z.string(), watched: sourcePhoto,
  departure: sourcePhoto, wide: sourcePhoto, seat: sourcePhoto.extend({ alsoWide: z.boolean() }), empty: z.array(sourcePhoto).min(3),
});
const remoteReview = z.object({
  source: digest, profile: digest,
  readings: z.array(z.object({
    request: z.object({
      source: digest, profile: digest, device: z.string(), shot: z.int().nonnegative(),
      tvId: detectionId, person: detectionId, inputs: z.array(sourcePhoto).min(2),
    }),
    result: z.object({
      reading: z.enum(["viewer_operates_remote", "no_visible_operation", "uncertain"]),
      aimedMs: z.int(), litMs: z.int(), evidence: z.string().trim().min(1),
    }),
  })),
});
const report = z.object({
  home:z.string(), source:digest, homeTvInventory:z.array(z.string()),
  registeredReferenceDevices:z.record(z.string(),z.object({device:z.string()}).nullable()),
  originalFrameChecks:z.array(z.object({index:z.int().nonnegative(),at:z.int().nonnegative(),shot:z.int().nonnegative(),matchesPhoneImage:z.boolean()})),
  records:z.array(z.object({index:z.int().nonnegative(),at:z.int().nonnegative(),sha:digest,
    box:z.tuple([coordinate,coordinate,coordinate.positive(),coordinate.positive()]),
    accepted:z.array(z.object({ref:z.string()})),sameRegisteredHomePanel:z.string().nullable()})),
});

/** The registration is per original photo. Never carry a match to another time or clip. */
export function readRegisteredPanels(file:string, home:string, viewerFile?:string, remoteFile?:string, vacancyFile?:string) {
  const data = report.parse(JSON.parse(readFileSync(file,"utf8")));
  assert.equal(data.home,home);
  const frames = new Map(data.originalFrameChecks.map(row=>[row.index,row]));
  const byTime = new Map<number,{sha:string;panel:RegisteredPanel}>();
  for (const row of data.records) {
    const device = row.sameRegisteredHomePanel;
    if (!device) continue;
    const frame = frames.get(row.index);
    assert.ok(frame?.matchesPhoneImage && frame.at===row.at && !byTime.has(row.at));
    assert.ok(data.homeTvInventory.includes(device) && row.accepted.length &&
      row.accepted.every(ref=>data.registeredReferenceDevices[ref.ref]?.device===device));
    byTime.set(row.at,{sha:row.sha,panel:{device,box:row.box}});
  }
  const observed = new Map<number,{sha:string;anchor:number;anchorSha:string;device:string;reading:ViewingPositionReading}>();
  if (viewerFile) {
    const results=z.object({source:digest,profile:digest,readings:z.array(z.object({
      request:z.object({source:digest,profile:digest,device:z.string(),shot:z.int().nonnegative(),inputs:z.tuple([sourcePhoto,sourcePhoto])}),
      result:z.object({reading:z.enum(["watching","other_person_present","same_position_empty","uncertain"])})
    }))}).parse(JSON.parse(readFileSync(viewerFile,"utf8")));
    assert.equal(results.source,data.source);
    for (const {request,result} of results.readings) {
      const [anchor,current]=request.inputs;
      assert.ok(request.source===data.source && request.profile===results.profile && anchor.offsetMs<current.offsetMs);
      const registered=byTime.get(anchor.offsetMs);
      assert.ok(registered?.sha===anchor.sha && registered.panel.device===request.device);
      for (const im of [anchor,current]) {
        const frame=frames.get(im.index);
        assert.ok(frame?.matchesPhoneImage && frame.at===im.offsetMs && frame.shot===request.shot);
      }
      assert.ok(!observed.has(current.offsetMs));
      observed.set(current.offsetMs,{sha:current.sha,anchor:anchor.offsetMs,anchorSha:anchor.sha,device:request.device,reading:result.reading});
    }
  }
  const remote = new Map<number, z.infer<typeof remoteReview>["readings"][number]>();
  if (remoteFile) {
    const review = remoteReview.parse(JSON.parse(readFileSync(remoteFile, "utf8")));
    assert.equal(review.source, data.source);
    for (const entry of review.readings) {
      const { request, result } = entry;
      assert.ok(request.source === data.source && request.profile === review.profile);
      let previous = -1;
      for (const photo of request.inputs) {
        const frame = frames.get(photo.index);
        assert.ok(frame?.matchesPhoneImage && frame.at === photo.offsetMs && frame.shot === request.shot);
        assert.ok(photo.offsetMs > previous);
        previous = photo.offsetMs;
      }
      if (result.reading !== "viewer_operates_remote") continue;
      const current = request.inputs.at(-1)!;
      const panel = byTime.get(current.offsetMs);
      assert.ok(panel?.sha === current.sha && panel.panel.device === request.device && !remote.has(current.offsetMs));
      assert.ok(current.offsetMs - request.inputs[0]!.offsetMs <= 4400);
      assert.ok([result.aimedMs, result.litMs].every(ms => request.inputs.some(photo => photo.offsetMs === ms)));
      assert.ok(result.aimedMs <= current.offsetMs && result.litMs < current.offsetMs);
      remote.set(current.offsetMs, entry);
    }
  }
  const vacancy = vacancyFile ? vacancyReview.parse(JSON.parse(readFileSync(vacancyFile, "utf8"))) : undefined;
  if (vacancy) {
    assert.equal(vacancy.source, data.source);
    assert.ok(data.homeTvInventory.includes(vacancy.device));
    const sequence = [vacancy.watched, vacancy.departure, vacancy.wide, vacancy.seat, ...vacancy.empty];
    const departureShot = frames.get(vacancy.departure.index)?.shot;
    for (const [index, photo] of sequence.entries()) {
      const frame = frames.get(photo.index);
      assert.ok(frame?.matchesPhoneImage && frame.at === photo.offsetMs);
      if (index > 0) assert.ok(frame.shot === departureShot && sequence[index - 1]!.offsetMs < photo.offsetMs);
    }
    for (const photo of [vacancy.wide, vacancy.seat, ...vacancy.empty]) {
      const panel = byTime.get(photo.offsetMs);
      assert.ok(panel?.sha === photo.sha && panel.panel.device === vacancy.device);
    }
    const seat = observed.get(vacancy.seat.offsetMs);
    assert.ok(seat?.reading === "same_position_empty" && seat.sha === vacancy.seat.sha && seat.device === vacancy.device);
  }
  return (clip:string, ms:number, sha:string, received:readonly number[], frameSha:(ms:number)=>string|undefined) => {
    if (clip!==data.source+".mp4") return {};
    const row=byTime.get(ms), sight=observed.get(ms);
    const registeredPanel=row?.sha===sha ? row.panel : undefined;
    let viewingPosition=sight?.sha===sha && received.includes(sight.anchor) && frameSha(sight.anchor)===sight.anchorSha
      ? {device:sight.device,anchorOffsetMs:sight.anchor,reading:sight.reading} : undefined;
    const empty = vacancy?.seat.alsoWide && vacancy.seat.offsetMs === ms ? vacancy.seat : vacancy?.empty.find(photo => photo.offsetMs === ms);
    if (vacancy && registeredPanel?.device === vacancy.device && empty?.sha === sha &&
        [vacancy.watched, vacancy.departure, vacancy.wide, vacancy.seat].every(photo =>
          (photo.offsetMs === ms || received.includes(photo.offsetMs)) && frameSha(photo.offsetMs) === photo.sha)) {
      const seat = observed.get(vacancy.seat.offsetMs)!;
      if (received.includes(seat.anchor) && frameSha(seat.anchor) === seat.anchorSha)
        viewingPosition = { device: vacancy.device, anchorOffsetMs: vacancy.watched.offsetMs, reading: "viewing_area_empty" };
    }
    const operation = remote.get(ms);
    const prior = operation?.request.inputs.slice(0, -1);
    const remoteOperation = operation && registeredPanel && prior?.every(photo =>
      received.includes(photo.offsetMs) && frameSha(photo.offsetMs) === photo.sha)
      ? {
        tv: operation.request.tvId, person: operation.request.person,
        precedingPanels: prior.flatMap(photo => {
          const priorPanel = byTime.get(photo.offsetMs);
          return priorPanel?.sha === photo.sha && priorPanel.panel.device === registeredPanel.device
            ? [{ offsetMs: photo.offsetMs, panel: priorPanel.panel }] : [];
        }),
      } : undefined;
    return {registeredPanel,viewingPosition,remoteOperation};
  };
}
