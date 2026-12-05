// From the checkout root: node --import tsx scripts/history-graph/generate_reference.mjs
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ATTRIBUTES, ATTRIBUTE_VALUES, CLASSES, FURNITURE, RELATIONS, ROOMS, GRAPH_ACTOR, graphGroupOf } from "../../src/world/vocab.ts";
import { TRIGGER_DEFS } from "../../src/brain/keyword/triggers.ts";
import { APPLIANCE_TRIGGERS, SPEECH_TRIGGERS } from "../../src/brain/keyword/lists.ts";
import { ROBOT_STATE_LABELS } from "../../src/act/labels.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const git = (...args) => execFileSync("git", ["-c", "safe.directory=" + root.replaceAll("\\", "/").replace(/\/$/, ""), ...args], {cwd: root});
const files = ["src/world/vocab.ts", "src/brain/keyword/triggers.ts", "src/brain/keyword/lists.ts",
  "src/act/labels.ts", "src/contract/machines.ts", "src/machines/view.ts"];
git("diff", "--exit-code", "HEAD", "--", ...files);
const revision = git("rev-parse", "HEAD").toString().trim();
const sources = Object.fromEntries(files.map(path => {
  const blob = git("show", revision + ":" + path);
  return [path, createHash("sha256").update(blob).digest("hex")];
}));
const classes = Object.fromEntries([...new Set([...Object.keys(CLASSES), ...Object.keys(FURNITURE), GRAPH_ACTOR.id])].map(name => {
  const c = CLASSES[name];
  return [name, {display_name: (c ?? FURNITURE[name] ?? GRAPH_ACTOR).label, group: graphGroupOf(name),
    ...(c && {role: c.role, facets: c.facets})}];
}));
const robotSource = readFileSync(new URL("../../src/machines/view.ts", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const projection = robotSource.match(/export function robotState\([^]*?^\}/m);
if (!projection) throw new Error("Missing robotState projection");
const catalog = {revision, sources, classes, relations: RELATIONS, attributes: ATTRIBUTES,
  values: ATTRIBUTE_VALUES, rooms: ROOMS, camera_triggers: TRIGGER_DEFS,
  appliance_triggers: APPLIANCE_TRIGGERS, speech_triggers: Object.keys(SPEECH_TRIGGERS),
  robot_states: ROBOT_STATE_LABELS, robot_projection: projection[0]};
writeFileSync(new URL("./reference_catalog.json", import.meta.url), JSON.stringify(catalog, null, 2) + "\n");
