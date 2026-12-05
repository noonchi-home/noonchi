import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { KeywordGraph } from "../src/brain/keyword/text.js";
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
export function readOpening(dir: string, offsetMinutes: number): Opening | null {
  const sessions = join(dir, "runtime/video-execution/manual-sessions");
  const files = readdirSync(sessions).map(name => join(sessions, name, "noonchi.db")).filter(existsSync);
  if (files.length !== 1) throw Error("Expected exactly one session recorder");
  const db = new DatabaseSync(files[0]!, { readOnly: true });
  try {
    function body(where: string, ...params: (number | string)[]): unknown {
      const row = db.prepare("SELECT data FROM events WHERE " + where + " ORDER BY id LIMIT 1").get(...params);
      return typeof row?.data === "string" ? JSON.parse(row.data) : null;
    }
    const photo = firstPhoto.safeParse(body("kind='household' AND json_extract(data,'$.event')='photo'"));
    if (!photo.success || photo.data.photo.serial !== 1) return null;
    const { id, at_ms: at } = photo.data.photo;
    const view = openingView.safeParse(body("kind='household' AND json_extract(data,'$.topic')='/world/state'"));
    const vlm = sceneLog.safeParse(body("kind='vlm' AND subject=?", id));
    if (!view.success || !vlm.success || view.data.observed_ms !== at || vlm.data.captured_at_ms !== at) return null;
    const { spatial, recording } = view.data;
    const scene = vlm.data.scene;
    if (recording.offsetMs !== 0 || spatial.person.visible || spatial.objects.length || scene.household.people.length ||
        scene.objects.length || scene.observations.length || scene.relations.some(r =>
          r.subject === "person" || r.object !== "none" || (r.relation !== r.place && r.relation !== "vision_unknown"))) return null;

    // Check the pre-request recorder window, including redacted world-change speech markers.
    const prior = db.prepare("SELECT min(at_ms) AS start FROM events").get()?.start;
    const speech = db.prepare(`SELECT count(*) AS n FROM events WHERE at_ms <= ? AND
      ((kind='world' AND json_extract(data,'$.kind')='heard') OR
       (kind='household' AND json_extract(data,'$.topic')='/phone/heard'))`).get(view.data.issued_ms);
    const quiet = typeof prior === "number" && prior < at && speech?.n === 0;
    const world = new WorldState({ surfaces: () => [], devices: () => [], roomAt: () => null, floorAt: () => 0 });
    const text = new KeywordGraph({ offsetMinutes }).text(world.view(at), [], at);
    return { text, first: true, quiet, ref: recording.ref, at, offsetMs: recording.offsetMs };
  } finally { db.close(); }
}
