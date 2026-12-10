export type KeywordSource = "world" | "yolo";

export interface PhotoKeywordResult {
  at_ms: number;
  epoch_ms: number;
  captured_ms: number;
  session: string;
  source: "yolo";
  text: string;
}

export type PhotoKeywordCompletion =
  | { at_ms: number; status: "ok" }
  | { at_ms: number; status: "error"; error: string };
