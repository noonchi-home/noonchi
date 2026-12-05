import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { FsmLlm } from "../src/brain/llm/index.js";
import type { UserFsm } from "../src/brain/userfsm/fsm.js";
import type { PickLists, Picked } from "../src/brain/userfsm/pick.js";
import type { CameraResult, Happened, Trigger } from "../src/brain/userfsm/run.js";
import type { Opening } from "./offline-bypass-input.js";

interface CaptureRunner {
  state: string;
  camera(x: CameraResult, issued: number): Happened[];
  appliance(x: Trigger): void;
  clock(at: number): Happened[];
  timerEnd(): number | null;
}
type Complete = FsmLlm["complete"];
interface CaptureApi {
  Runner: new (fsm: UserFsm) => CaptureRunner;
  Picker: new (llm: Pick<FsmLlm, "complete">, lists: PickLists, options: { lang: "en"; offsetMinutes: number }) => {
    pick(text: string, t: number, current: string, fsm: UserFsm): Promise<Picked>;
  };
  lists: PickLists;
  relativePrompt(messages: Parameters<Complete>[0], at: number, offset: number): string;
  promptKey(prompt: string, offset: number, extra: unknown): string;
}
export async function captureApi(dir: string): Promise<CaptureApi> {
  const file = (name: string) => pathToFileURL(resolve(dir, "src/brain/userfsm", name + ".ts")).href;
  const [run, pick, node, keys] = await Promise.all(["run", "pick", "node", "recorded"].map(name => import(file(name))));
  return { Runner: run.UserFsmRunner, Picker: pick.TriggerPicker, lists: node.PICK_LISTS,
    relativePrompt: keys.relativePrompt, promptKey: keys.promptKey };
}

export const cacheEntry = z.object({ key: z.string(), offsetMs: z.number(), raw: z.string(),
  latencyMs: z.number().nonnegative(), prompt: z.string().optional() });
export type Entry = z.infer<typeof cacheEntry>;
export function cacheEntries(root: string | undefined, sha: string, offset: number): Entry[] {
  if (!root) return [];
  return readFileSync(join(root, sha, "judgments.jsonl"), "utf8").trim().split(/\r?\n/).filter(Boolean)
    .map(line => cacheEntry.parse(JSON.parse(line))).filter(r => r.offsetMs === offset);
}

// Capture keys deliberately erase freshness marks and durations. Match the full saved relative
// prompt as well, with the exact clip, offset, generation and role from the capture's own picker.
export async function captureOpening(api: CaptureApi, entries: Entry[], o: Opening, offset: number, fsm: UserFsm) {
  let matched: Entry | undefined;
  let requestKey = "";
  const complete: Complete = async (messages, generation, role) => {
    const prompt = api.relativePrompt(messages, o.at, offset);
    requestKey = api.promptKey(prompt, o.offsetMs, [generation, role]);
    const hits = entries.filter(e => e.key === requestKey && e.prompt === prompt);
    if (hits.length === 1) matched = hits[0];
    return matched?.raw ?? "{}";
  };
  const options = { lang: "en" as const, offsetMinutes: offset };
  const baseline = await new api.Picker({ complete }, api.lists, options).pick(o.text, o.at, "idle", fsm);
  const candidate = await new api.Picker({ complete: async () => JSON.stringify({ state: "unknown", trigger: "none" }) },
    api.lists, options).pick(o.text, o.at, "idle", fsm);
  return { matched, requestKey, baseline: matched ? baseline : null, candidate };
}
