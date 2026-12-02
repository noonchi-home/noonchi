import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

it("실시간 관찰과 녹화 캐시 만들기가 같은 질문(askSceneGraph)·사진 창(FrameRing.window)·읽기 층(SceneGraphReader)을 쓴다", () => {
  for (const path of ["src/observe/pipeline.ts", "scripts/production-scene-cache.ts"]) {
    const code = read(path);
    expect(code, path).toMatch(/askSceneGraph\(/);
    expect(code, path).toMatch(/new SceneGraphReader\(\)/);
    expect(code, path).toMatch(/\.window\(/);
    expect(code, path).not.toMatch(/analyzeScene|cupReviewReason|inspectOpaqueCups|recordedCupRelations|extendCupWindow/);
  }
  // 키워드 실험 모드(VLM_FACTS_ONLY=1, 석준 PR #6)만 옛 장면 답 꼴로 따로 묻는다: 그 질문은 config.keyword 갈래 안에서만 부르고 녹화 캐시에는 없다
  const lines = read("src/observe/pipeline.ts").split("\n");
  const calls = lines.flatMap((l, i) => /askKeywordScene\(/.test(l) ? [i] : []);
  expect(calls.length).toBeGreaterThan(0);
  for (const i of calls) expect(lines.slice(Math.max(0, i - 5), i).some(l => l.includes("if (this.o.config.keyword) {")), lines[i]).toBe(true);
  expect(read("scripts/production-scene-cache.ts")).not.toMatch(/askKeywordScene/);
  // 다시 묻기와 녹화 전용 관계 칸은 없다(모든 사진을 gpt-5.5로 묻는다)
  for (const path of ["src/observe/cup-review.ts", "src/observe/recorded-cup-motion.ts", "scripts/scene-cup-window.ts"]) expect(existsSync(new URL("../" + path, import.meta.url)), path).toBe(false);
});

it("World State 입력과 버스 장면 모양에 자유 글(scene·summary)이 없다", () => {
  const contract = read("src/contract/observe.ts");
  const block = contract.slice(contract.indexOf("export interface SceneObservation"), contract.indexOf("}", contract.indexOf("export interface SceneObservation")));
  expect(block).not.toMatch(/\bsummary\b|^\s*scene\s*:/m);
  const topics = read("src/bus/topics.ts");
  const scene = topics.slice(topics.indexOf("const scene = z.strictObject("), topics.indexOf("});", topics.indexOf("const scene = z.strictObject(")));
  expect(scene).not.toMatch(/summary|scene: z\.string/);
});
