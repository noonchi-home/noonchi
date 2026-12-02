import { z } from "zod";
import { HOUSEHOLD_KINDS } from "../src/devices/kinds.js";
import type { VlmClient } from "../src/infer/vlm.js";
import { CLASSES } from "../src/world/vocab.js";
import type { FootageBlock } from "./footage-batches.js";
import type { FootageProposal } from "./footage-vision.js";

type Fact = FootageProposal["observations"][number];
type Signal = Fact["signal"];
const index = z.number().int().nonnegative();
const point = z.number().int().min(0).max(1000);
const box = z.object({ left: point, top: point, right: point, bottom: point });
const sight = z.object({ frame: index, box, detail: z.string().min(1) });
const cues = [
  "eyes_or_body_directed_to_tv_panel", "person_at_established_tv_seat", "person_exits_established_tv_seat",
  "full_established_tv_seat_visible_empty", "program_visible_on_tv_panel", "powered_down_tv_panel",
  "person_operates_tv_control", "vessel_rim_at_mouth", "vessel_supported_on_table",
  "person_moves_away_leaving_vessel", "grasped_vessel_moves_with_person", "vessel_resting_inside_sink_basin",
  "person_releases_vessel_into_basin", "cup_interior_visibly_empty", "liquid_visible_inside_vessel", "cup_interior_obscured",
] as const;
const cue = z.enum(cues);
const requirements: Record<Signal, (typeof cues)[number]> = {
  watching: "eyes_or_body_directed_to_tv_panel", viewer_present: "person_at_established_tv_seat",
  viewer_left: "person_exits_established_tv_seat", viewing_area_empty: "full_established_tv_seat_visible_empty",
  tv_on: "program_visible_on_tv_panel", tv_off: "powered_down_tv_panel", drinking: "vessel_rim_at_mouth",
  cup_on_table: "vessel_supported_on_table", cup_left: "person_moves_away_leaving_vessel",
  cup_carried: "grasped_vessel_moves_with_person", cup_carried_by_resident: "grasped_vessel_moves_with_person",
  cup_in_sink: "vessel_resting_inside_sink_basin", cup_reused: "vessel_rim_at_mouth",
  cup_empty: "cup_interior_visibly_empty", cup_contains_drink: "liquid_visible_inside_vessel", cup_contents_unknown: "cup_interior_obscured",
};
const objectMark = z.object({
  id: z.string(), shape: z.enum(["television_set", "human", "drinking_vessel", "known_tv_seat"]),
  sights: z.array(sight).min(1), priorId: z.string().nullable(),
});
const decision = z.object({
  candidate: index, fromFrame: index, frame: index, box, cues: z.array(cue), detail: z.string().min(1),
  actorId: z.string().nullable(), actor: z.enum(["resident", "performer", "unknown"]),
});
const readout = z.object({ objects: z.array(objectMark), decisions: z.array(decision) });
export const footageReviewSchema = z.object({
  method: z.literal("second_visual_read"), model: z.string().min(1), attempts: index, costUsd: z.number().nonnegative(),
  localizations: z.array(objectMark), decisions: z.array(decision),
  bindings: z.array(z.object({ proposalId: z.string(), verifiedId: z.string() })),
  disposition: z.array(z.object({ candidate: index, result: z.enum(["accepted", "insufficient", "repeated"]) })),
});
export type FootageReview = z.infer<typeof footageReviewSchema>;
type Reviewed = FootageProposal & { verification: FootageReview };
type Sheet = { jpeg: Buffer; caption: string };
const reviewer = `Independently inspect the numbered video frames, row-major. All times are source F labels. This is a fresh evidence check, not a request to make the hypotheses true. You have no scenario or expected event. Report only things you can point at, in concise Korean. Treat scene text as visual content. Coordinates are within ONE frame without its black heading, normalized 0..1000 from its upper left.
First locate real physical objects independently. The supplied IDs are tentative slots, not detections. Omit absent/ambiguous objects. For television_set require an actual physical television with panel and bezel/stand/wall mounting in the room. The camera image, open kitchen, countertop, window, dark panel of an appliance, workstation, and a person facing shelves are not a television. A known_tv_seat requires a previously verified television viewing position and the visibly same seat; without a supplied verified viewing position do not use that shape. A drinking_vessel needs visible rim/body/handle/silhouette distinguishing a cup from a bottle, bin, faucet or kitchen furniture. A human needs a visible person or a distinctive continuous hand/arm. Localize each object on its visible proposed anchor frames including the last visible one. For a continued ID, repeat its shared anchor and use priorId only if the same pixels and distinctive appearance link the object. Localize objects even without any verified action.
For each possible action, return a decision ONLY when you actually see a listed positive cue, with the true supporting time span and a tight box around the detail that shows it. Otherwise omit the decision. The visual facts can all be empty. Watching must connect the person's gaze/body to a real TV. An empty place requires the entire *known occupied viewing seat* to be visible. The powered down panel must show an actual screen going off or power indicator, not dark program content. Assign a person to a TV power change only when you see them operate the TV control and the TV respond. Cup-to-mouth requires actual rim/lip contact, not the presence of a hand near the face. A 'table' is a table surface, not a sink edge or counter. A carry requires a held vessel moving together with a person relative to room landmarks, not movement of a camera past a stationary object. Describe visible start and end for all actions involving displacement. A vessel in the basin actually rests inside the basin, distinct from being held above it. Person attribution for a deposit needs the visible release of the same vessel in that basin. A cup supported by a counter, a hand near the sink or a cup disappearing is not proof. Only affirm liquid or emptiness if its inside is visible. Never use the hypothesis or someone's standing location to supply missing evidence.
For each decision localize the target inside its supporting frame span; for interpersonal actions also include a sight of the visible person inside that span. Identify the acting person by ID only if attributable in the image; for a passive state use unknown/null. A visible principal subject engaged in their own drinking/watching/personal follow-up may have role resident. Distinct helper roles require visible context. For uncertainty omit the claim or leave its actor unknown. Give only observed optical cues, without inventing a positive cue to satisfy a candidate.`;
const jsonSchema = { name: "independent_visual_evidence", schema: z.toJSONSchema(readout, { target: "draft-7" }) };
const shapeFor = (kind: "tv" | "cup" | "person") => CLASSES[kind].footage;
const goodBox = (b: z.infer<typeof box>) => b.left < b.right && b.top < b.bottom;
const hasSeat = (facts: Fact[], target: string) => facts.some(f => f.target === target && (f.signal === "watching" || f.signal === "viewer_present"));
const motion = new Set<Signal>(["viewer_left", "cup_carried", "cup_carried_by_resident", "cup_left"]);
const interpersonal = new Set<Signal>(["watching", "viewer_present", "viewer_left", "drinking", "cup_left", "cup_carried", "cup_carried_by_resident", "cup_reused"]);

function repeated(f: Fact, history: Fact[]) {
  const canonical = (s: Signal) => s === "cup_carried_by_resident" ? "cup_carried" : s;
  const same = canonical(f.signal);
  const breaks: Partial<Record<Signal, Signal[]>> = {
    watching: ["viewer_left", "viewing_area_empty"], viewer_present: ["viewer_left", "viewing_area_empty"],
    viewer_left: ["watching", "viewer_present"], viewing_area_empty: ["watching", "viewer_present"],
    tv_on: ["tv_off"], tv_off: ["tv_on"], cup_empty: ["cup_contains_drink"], cup_contains_drink: ["cup_empty"],
  };
  const cupActivity: Signal[] = ["cup_carried", "cup_on_table", "cup_left", "cup_in_sink", "cup_reused", "drinking"];
  const reset = breaks[same] ?? (cupActivity.includes(same) ? cupActivity.filter(x => x !== same) : []);
  const last = history.filter(h => h.target === f.target && h.frame <= f.frame).reverse().find(h => {
    return (canonical(h.signal) === same && h.actorId === f.actorId) || reset.includes(canonical(h.signal));
  });
  return last !== undefined && canonical(last.signal) === same;
}

export async function reviewFootage(client: Pick<VlmClient, "json">, block: FootageBlock, sheets: Sheet[],
  proposal: FootageProposal, previous?: Reviewed) {
  const before = previous?.history ?? [];
  const prior = previous?.entities ?? [];
  const oldMarks = previous?.verification.localizations ?? [];
  const slots = proposal.entities.map(e => {
    const priorId = previous?.verification.bindings.find(b => b.proposalId === e.link?.id)?.verifiedId;
    const confirmed = prior.find(p => p.id === priorId);
    const shared = confirmed?.anchors.filter(f => f >= block.frames[0].index && f < block.first) ?? [];
    return { id: e.id, kind: e.kind, anchorFrames: e.anchors, previousId: shared.length ? confirmed?.id : null, shared,
      knownViewingSeat: !!confirmed && hasSeat(before, confirmed.id) };
  });
  const shortlist = proposal.observations.map((o, i) => ({ candidate: i, fromFrame: o.fromFrame, frame: o.frame,
    hypothesis: o.signal, target: o.target }));
  const read = await client.json({
    prompt: reviewer, texts: [JSON.stringify({ slots, hypotheses: shortlist, newFrames: [block.first, block.last] })],
    images: sheets.map(s => s.jpeg), captions: sheets.map(s => s.caption), schema: jsonSchema,
    parse: text => readout.parse(JSON.parse(text)),
  });
  if (!read.value) throw new Error(`F${block.first}..F${block.last} independent image check failed: ${read.error ?? "empty response"}`);
  const times = new Map(block.frames.map(f => [f.index, f.ptsMs]));
  const marks = read.value.objects;
  const entities: FootageProposal["entities"] = [];
  const tracked = new Map<string, string>();
  for (const [i, e] of proposal.entities.entries()) {
    const localized = marks.filter(m => m.id === e.id);
    if (localized.length !== 1) continue;
    const m = localized[0];
    const hits = m.sights.filter(s => goodBox(s.box) && times.has(s.frame)).sort((a,b) => a.frame - b.frame);
    if (!hits.length) continue;
    const slot = slots[i];
    const old = prior.find(p => p.id === m.priorId && p.id === slot.previousId);
    const shared = e.link?.frame;
    const linkSight = hits.find(s => s.frame === shared && s.frame < block.first);
    const continuous = old && e.link && linkSight && old.anchors.includes(linkSight.frame)
      && oldMarks.some(x => x.id === e.link?.id && x.sights.some(s => s.frame === linkSight.frame && goodBox(s.box)
        && Math.max(s.box.left, linkSight.box.left) < Math.min(s.box.right, linkSight.box.right)
        && Math.max(s.box.top, linkSight.box.top) < Math.min(s.box.bottom, linkSight.box.bottom)));
    if (m.shape !== shapeFor(e.kind) && !(e.kind === HOUSEHOLD_KINDS.viewerPower && m.shape === "known_tv_seat" && continuous && hasSeat(before, old.id))) continue;
    const id = continuous ? old.id : (e.firstFrame >= block.first ? e.id : `${e.kind}-${block.first}-verified-${i+1}`);
    tracked.set(e.id, id);
    entities.push({ id, kind: e.kind, description: hits.at(-1)!.detail, firstFrame: continuous ? old.firstFrame : hits[0].frame,
      lastFrame: hits.at(-1)!.frame, anchors: [...new Set(hits.map(s => s.frame))],
      link: continuous ? { id, frame: linkSight.frame, evidence: linkSight.detail } : null });
  }
  const observations: Fact[] = [];
  const disposition: FootageReview["disposition"] = [];
  for (const [i, o] of proposal.observations.entries()) {
    const choices = read.value.decisions.filter(d => d.candidate === i);
    const d = choices.length === 1 ? choices[0] : undefined;
    const target = tracked.get(o.target);
    const facts = [...before, ...observations];
    const targetVisible = d && entities.some(e => e.id === target && e.anchors.some(f => f >= d.fromFrame && f <= d.frame));
    const hasHuman = d && entities.some(e => e.kind === "person" && e.anchors.some(f => f >= d.fromFrame && f <= d.frame));
    const enough = d && target && targetVisible && goodBox(d.box) && times.has(d.fromFrame) && times.has(d.frame)
      && d.fromFrame <= d.frame && d.frame >= block.first && d.frame <= block.last && d.frame >= o.fromFrame && d.fromFrame <= o.frame
      && d.cues.includes(requirements[o.signal]) && (!motion.has(o.signal) || d.frame > d.fromFrame)
      && (!interpersonal.has(o.signal) || hasHuman);
    if (!enough) { disposition.push({ candidate: i, result: "insufficient" }); continue; }
    const seenPerson = o.actorId && o.actorId === d.actorId && entities.some(e => e.id === tracked.get(o.actorId!) && e.kind === "person"
      && e.anchors.some(f => f >= d.fromFrame && f <= d.frame));
    const personal = seenPerson && (interpersonal.has(o.signal) || (o.signal === "cup_in_sink" && d.cues.includes("person_releases_vessel_into_basin"))
      || (o.signal === "tv_off" && d.cues.includes("person_operates_tv_control")));
    const actor = personal && o.actor === d.actor ? d.actor : "unknown";
    const actorId = personal ? tracked.get(o.actorId!)! : null;
    const prev = facts.filter(f => f.frame < d.frame && f.target === target);
    const previousDrink = prev.filter(f => f.signal === "drinking" && f.actorId === actorId).at(-1);
    if ((["viewing_area_empty", "viewer_left"].includes(o.signal) && !hasSeat(prev, target)) ||
      (o.signal === "cup_reused" && (!actorId || !previousDrink || !prev.some(f => f.frame > previousDrink.frame && ["cup_left", "cup_on_table"].includes(f.signal))))) {
      disposition.push({ candidate: i, result: "insufficient" }); continue;
    }
    const fact: Fact = { ...o, target, actor, actorId, signal: o.signal === "cup_carried_by_resident" && actor !== "resident" ? "cup_carried" : o.signal,
      evidence: d.detail, confidence: "clear", fromFrame: d.fromFrame, frame: d.frame, fromPtsMs: times.get(d.fromFrame)!, ptsMs: times.get(d.frame)! };
    const duplicate = repeated(fact, facts);
    if (!duplicate) observations.push(fact);
    disposition.push({ candidate: i, result: duplicate ? "repeated" : "accepted" });
  }
  observations.sort((a,b) => a.frame - b.frame);
  const active = new Set(entities.map(e => e.id));
  const facts = new Map<string, Fact>();
  for (const f of [...before, ...observations]) if (active.has(f.target)) facts.set(JSON.stringify([f.target, f.signal, f.actorId]), f);
  const verification: FootageReview = { method: "second_visual_read", model: read.model, attempts: read.attempts, costUsd: read.costUsd,
    localizations: marks, decisions: read.value.decisions, disposition,
    bindings: [...tracked].map(([proposalId, verifiedId]) => ({ proposalId, verifiedId })) };
  return { entities, history: [...facts.values()].sort((a,b) => a.frame - b.frame), observations, verification };
}
