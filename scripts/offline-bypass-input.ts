import { z } from "zod";
import { HistoryDb } from "../src/brain/history/db.js";
import { KeywordGraph } from "../src/brain/keyword/text.js";
import type { GraphStore } from "../src/store/graph.js";
import { WorldState } from "../src/world/state/world.js";

const recording = z.object({ ref: z.string(), offsetMs: z.number() });
const openingView = z.object({
  observed_ms: z.number(), issued_ms: z.number(), recording,
  spatial: z.object({ person: z.object({ visible: z.boolean() }), objects: z.array(z.unknown()) }),
});
const firstPhoto = z.object({ photo: z.object({ id: z.string(), serial: z.number(), at_ms: z.number() }) });
const sceneLog = z.object({
  captured_at_ms: z.number(), missing: z.null(),
  scene: z.object({
    observations: z.array(z.unknown()), objects: z.array(z.unknown()),
    household: z.object({ people: z.array(z.unknown()) }),
    relations: z.array(z.object({ subject: z.string(), relation: z.string(), object: z.string(), place: z.string() })),
  }),
});

export interface Opening {
  at: number;
  offsetMs: number;
  ref: string;
  text: string;
  first: boolean;
  quiet: boolean;
}

// The recorder's spatial view omits object facts and fixture states. Only reconstruct the
// first empty scene, where neither can contribute a line. Do not continue this graph across gaps.
export async function readOpening(graph: GraphStore, scope: string, offsetMinutes: number): Promise<Opening | null> {
  const db = await HistoryDb.load(graph, scope, offsetMinutes);
  try {
    const rows = db.list({ limit: Number.MAX_SAFE_INTEGER });
    const byId = [...rows].sort((a, b) => a.id - b.id);
    const dataHas = (data: unknown, field: string, value: string) =>
      typeof data === "object" && data !== null && field in data && Reflect.get(data, field) === value;
    const photo = firstPhoto.safeParse(byId.find((row) => row.kind === "household" && dataHas(row.data, "event", "photo"))?.data);
    if (!photo.success || photo.data.photo.serial !== 1) return null;
    const { id, at_ms: at } = photo.data.photo;
    const view = openingView.safeParse(byId.find((row) => row.kind === "household" && dataHas(row.data, "topic", "/world/state"))?.data);
    const vlm = sceneLog.safeParse(byId.find((row) => row.kind === "vlm" && row.subject === id)?.data);
    if (!view.success || !vlm.success || view.data.observed_ms !== at || vlm.data.captured_at_ms !== at) return null;
    const { spatial, recording } = view.data;
    const scene = vlm.data.scene;
    if (recording.offsetMs !== 0 || spatial.person.visible || spatial.objects.length || scene.household.people.length ||
        scene.objects.length || scene.observations.length || scene.relations.some(r =>
          r.subject === "person" || r.object !== "none" || (r.relation !== r.place && r.relation !== "vision_unknown"))) return null;

    // Check the pre-request recorder window, including redacted world-change speech markers.
    const prior = rows[0]?.at_ms;
    const speech = rows.some((row) => row.at_ms <= view.data.issued_ms &&
      (row.kind === "world" && dataHas(row.data, "kind", "heard") ||
       row.kind === "household" && dataHas(row.data, "topic", "/phone/heard")));
    const quiet = prior !== undefined && prior < at && !speech;
    const world = new WorldState({ surfaces: () => [], devices: () => [], roomAt: () => null, floorAt: () => 0 });
    const text = new KeywordGraph({ offsetMinutes }).text(world.view(at), [], at);
    return { text, first: true, quiet, ref: recording.ref, at, offsetMs: recording.offsetMs };
  } finally { await db.close(); }
}
