import { readFileSync } from "node:fs";

/** A newline commits a record. Writers can remove an unfinished tail before appending. */
export function readJsonl(path: string): { rows: unknown[]; bytes: number; size: number } {
  const data = readFileSync(path);
  if (data.toString("ascii", 0, 16) === "SQLite format 3\0") throw new Error(`Convert legacy SQLite data before opening ${path}`);
  const bytes = data.lastIndexOf(10) + 1;
  const rows = data.toString("utf8", 0, bytes).split("\n").slice(0, -1).map((line, index): unknown => {
    try { return JSON.parse(line); }
    catch (cause) { throw new Error(`Invalid JSONL at ${path}:${index + 1}`, { cause }); }
  });
  return { rows, bytes, size: data.length };
}
