// 영상 시험이 남긴 World State 기록(<clip>.keywords.world.jsonl, scripts/keyword-video.ts)으로 판단 글을 다시 만든다. 사진 AI를 다시 부르지 않는다(돈 안 듦).
//   npx tsx scripts/keyword-text-rebuild.ts --in runtime/videos/kw-water.graph.keywords.world.jsonl --out runtime/videos/kw-water.graph2.keywords.md
// 결과는 keyword-video.ts와 같은 모양의 md·jsonl이다.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { KeywordGraph } from "../src/brain/keyword/text.js";
import { writeRecords, type Row } from "./keyword-video.js";

function main(argv: string[]): number {
  const get = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const input = get("--in"), out = get("--out");
  if (!input || !out) throw new Error("쓰는 법: npx tsx scripts/keyword-text-rebuild.ts --in <…world.jsonl> --out <…md>");
  const graph = new KeywordGraph({ offsetMinutes: 540 });
  const rows: Row[] = readFileSync(input, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Required<Row>)
    .map((r) => ({ sec: r.sec, at: r.at, text: graph.text(r.world, r.heard, r.at) }));
  const jsonl = writeRecords(out, `${input} 판단 글 다시 만듦`, rows);
  console.log(`[keyword-text-rebuild] 저장 ${out} · ${jsonl} · ${rows.length}줄`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(main(process.argv.slice(2)));
