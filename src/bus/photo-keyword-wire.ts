import { z } from "zod";
import type { PhotoKeywordCompletion, PhotoKeywordResult } from "../contract/photo-keywords.js";

const at = z.number().int().nonnegative();
export const PHOTO_KEYWORD_PATH = "/perception/keywords";

export const photoKeywordResult = z.strictObject({
  at_ms: at,
  epoch_ms: at,
  captured_ms: at,
  session: z.uuid(),
  source: z.literal("yolo"),
  text: z.string(),
}) satisfies z.ZodType<PhotoKeywordResult>;

export const photoKeywordCompletion = z.discriminatedUnion("status", [
  z.strictObject({ at_ms: at, status: z.literal("ok") }),
  z.strictObject({ at_ms: at, status: z.literal("error"), error: z.string() }),
]) satisfies z.ZodType<PhotoKeywordCompletion>;
