// World State 낱말 표(src/world/vocab.ts)가 하나뿐인 원본이다: 감지기 거름, VLM 스키마·프롬프트, World State 면·신뢰도, 화면 글, 관절 자세, 문서 표가
// 모두 거기서 나오는지, 다른 파일에 손으로 맞춘 목록이 없는지 본다.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DOC_PATH, renderDoc } from "../scripts/world-vocab-doc.js";
import { COCO_LABELS } from "../src/observe/detector.js";
import { graphSchema, KEYWORD_SCENE_JSON_SCHEMA, KEYWORD_SCENE_PROMPT, SCENE_PROMPT } from "../src/observe/scene.js";
import { CONDITION_KINDS } from "../src/world/conditions.js";
import { OBJECT_NAME, STATE_TEXT } from "../src/world/labels.js";
import { WorldState } from "../src/world/state/world.js";
import { ATTRIBUTE_VALUES, CLASSES, FURNITURE, KEYWORD_STATES, POSE_POSTURE, RELATIONS, ROOMS, STATES, VISION_FACT, type ClassKey } from "../src/world/vocab.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const ws = () => new WorldState({ surfaces: () => [], floorAt: () => 0, roomAt: () => null, devices: () => [] });
const classKeys = Object.keys(CLASSES) as ClassKey[];
const stateKeys = Object.keys(STATES);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "node_modules" ? [] : files(p);
    return /\.(ts|tsx|mjs)$/.test(n) ? [p] : [];
  });
}

describe("World State 낱말 표", () => {
  it("화면 글은 낱말 표의 글이다", () => {
    expect(OBJECT_NAME).toEqual(Object.fromEntries(classKeys.map((k) => [k, CLASSES[k].label])));
    expect(STATE_TEXT).toEqual(Object.fromEntries(stateKeys.map((k) => [k, STATES[k as keyof typeof STATES].label])));
  });

  it("VLM 장면 그래프 enum은 온톨로지의 관계·속성 값·방(번호로, 질문 글에 낱말)·가구이고, 가구 자리 값·비전 상태 사실은 낱말 표의 사실 값이다", () => {
    const schema = JSON.stringify(graphSchema([]));
    for (const k of Object.keys(FURNITURE)) expect(schema, k).toContain(`"${k}"`);
    for (const k of [...Object.keys(RELATIONS), ...Object.keys(ATTRIBUTE_VALUES), ...Object.keys(ROOMS)]) expect(SCENE_PROMPT, k).toMatch(new RegExp(`\\d+ ${k}\\b`));
    for (const k of Object.keys(ATTRIBUTE_VALUES).filter(k => ATTRIBUTE_VALUES[k as keyof typeof ATTRIBUTE_VALUES].attribute === "contents")) expect(STATES[k as keyof typeof STATES].facet, k).toBe("contents");
    for (const [k, v] of Object.entries(FURNITURE)) if ("state" in v) expect(STATES[v.state].facet, k).toBe("place");
    for (const v of Object.values(VISION_FACT)) for (const s of Object.values(v)) expect(Object.keys(STATES)).toContain(s);
    for (const k of Object.keys(RELATIONS)) expect(SCENE_PROMPT, k).toMatch(new RegExp(`\\b${k}\\b`));
  });

  it("기본 장면 그래프 스키마·지시문에는 키워드 실험 값(KEYWORD_STATES)이 없고 키워드 실험 스키마에는 있다", () => {
    // 기본 길의 관계 칸 enum은 온톨로지의 관계·속성 값뿐이다(키워드 실험 값이 끼면 기본 동작이 바뀐다)
    const graph = graphSchema([]) as { properties: { relations: { items: { properties: { r: { enum: number[] } } } } } };
    expect(graph.properties.relations.items.properties.r.enum).toEqual([...Object.keys(RELATIONS), ...Object.keys(ATTRIBUTE_VALUES)].map((_, i) => i + 1));
    const keywordSchema = JSON.stringify(KEYWORD_SCENE_JSON_SCHEMA);
    for (const k of KEYWORD_STATES) {
      expect(keywordSchema, k).toContain(`"${k}"`);
      // 「mouth_on」은 온톨로지 관계와 이름이 같다. 그 밖의 키워드 실험 값은 기본 지시문 값 목록에 없다
      if (!Object.hasOwn(RELATIONS, k)) expect(SCENE_PROMPT, k).not.toContain(`${k} (`);
    }
  });

  it("키워드 실험 모드는 하는 일·순간 동작·사람 들고 있음을 묻지 않고 사람 → 물건 관계를 묻는다", () => {
    // 관찰 값 enum만 본다(「unknown」은 household 칸에도 있다)
    const s = KEYWORD_SCENE_JSON_SCHEMA as { properties: { observations: { items: { properties: { state: { enum: string[] } } } } } };
    const schema = JSON.stringify(s.properties.observations.items.properties.state.enum);
    for (const k of stateKeys) {
      const facet = STATES[k as keyof typeof STATES].facet;
      if (facet === "activity" || facet === "moment" || facet === "holding" || facet === "posture") {
        expect(schema, k).not.toContain(`"${k}"`);
        // 값 목록은 「값 (설명)」 꼴이다. 「drinking」은 컵 종류 설명(drinking glass)에도 나오므로 낱말만으로는 보지 않는다
        if ((STATES[k as keyof typeof STATES] as { hint?: string }).hint) expect(KEYWORD_SCENE_PROMPT, k).not.toContain(`${k} (`);
      }
    }
    expect(KEYWORD_SCENE_PROMPT).not.toMatch(/\b(Activity|Moment|moment),/);
    for (const k of KEYWORD_STATES) {
      expect(schema, k).toContain(`"${k}"`);
      // 관계는 「값 (설명)」, 자세 관계(sitting_on.chair)는 설명 없이 값만 목록에 있다
      if (STATES[k].facet === "posture_rel") expect(KEYWORD_SCENE_PROMPT, k).toMatch(new RegExp(`${k.replace(".", "\.")}[,.]`));
      else expect(KEYWORD_SCENE_PROMPT, k).toContain(`${k} (`);
    }
    // 관계를 붙일 물건(휴대폰·숟가락 등)은 키워드 실험 모드의 VLM 물건 목록에만 있다
    expect(JSON.stringify(KEYWORD_SCENE_JSON_SCHEMA)).toContain('"cell_phone"');
    expect(JSON.stringify(graphSchema([]))).not.toContain('"cell_phone"');
  });

  it("감지기는 사람·물건·가전 설비 종류만 내고 가구·나머지 COCO 종류는 거른다", () => {
    const want: Record<number, string> = {};
    for (const k of classKeys) if (CLASSES[k].role !== "scene") for (const n of Object.keys(CLASSES[k].coco)) want[Number(n)] = k;
    expect(COCO_LABELS).toEqual(want);
    expect(COCO_LABELS[60]).toBeUndefined(); // dining table
    expect(COCO_LABELS[2]).toBeUndefined(); // car
    expect(COCO_LABELS[40]).toBe("cup"); // wine glass는 컵
  });

  it("World State는 종류마다 낱말 표의 최소 신뢰도로 받는다", () => {
    const w = ws();
    for (const k of classKeys) {
      const c = CLASSES[k];
      if (c.role === "scene") {
        expect(w.accepts({ label: k as never, score: 0.99 }), k).toBe(false);
        continue;
      }
      expect(w.accepts({ label: k as never, score: c.minScore }), k).toBe(true);
      expect(w.accepts({ label: k as never, score: c.minScore - 0.01 }), k).toBe(false);
    }
  });

  it("관절 자세는 낱말 표의 자세 값이다", () => {
    for (const v of Object.values(POSE_POSTURE)) expect(STATES[v].facet).toBe("posture");
  });

  it("문서 표는 낱말 표에서 만든 표와 같고, 조건 종류를 모두 다룬다", () => {
    const md = readFileSync(DOC_PATH, "utf8").replace(/\r\n/g, "\n");
    expect(renderDoc(md), "고침: npx tsx scripts/world-vocab-doc.ts").toBe(md);
    for (const k of CONDITION_KINDS) expect(md, k).toContain(`{"${k}"`);
  });

  it("다른 파일에 손으로 맞춘 낱말 목록이 없다(값 → 면·글, COCO 번호 → 종류)", () => {
    const keyMap = new RegExp(`\\b(${stateKeys.join("|")})\\s*:\\s*["'\`]`, "g");
    const classMap = new RegExp(`\\b(${classKeys.join("|")})\\s*:\\s*["'\`]`, "g");
    const cocoMap = new RegExp(`\\b\\d+\\s*:\\s*["'](${classKeys.join("|")})["']`, "g");
    // 가전 종류 등록부의 카메라 규칙(camera.sight: VLM 값 → 트윈 값)은 등록부에 둔다(src/devices/kinds.ts)
    const own = new Set(["src/world/vocab.ts", "src/world/vocab-doc.ts", "src/devices/kinds.ts"]);
    const found: string[] = [];
    for (const f of [...files(join(ROOT, "src")), ...files(join(ROOT, "scripts")), ...files(join(ROOT, "ui", "src"))]) {
      const name = relative(ROOT, f).replace(/\\/g, "/");
      if (own.has(name)) continue;
      const src = readFileSync(f, "utf8");
      for (const re of [keyMap, classMap, cocoMap]) {
        const hits = new Set([...src.matchAll(re)].map((m) => m[1]));
        if (hits.size >= 3) found.push(`${name}: ${[...hits].join(", ")}`);
      }
    }
    expect(found, "목록은 src/world/vocab.ts에만 둔다").toEqual([]);
  });

  it("몸통 면(속이 비침·불투명)은 온톨로지 속성이 아니라 VLM에 묻지 않는다(기획서 3.2)", () => {
    for (const cls of ["cup", "bottle", "bowl"] as const) expect(CLASSES[cls].facets).toContain("body");
    expect(CLASSES.book.facets).not.toContain("body");
    expect(STATES.see_through).toMatchObject({ facet: "body", label: "속이 비침", for: ["object"] });
    expect(STATES.opaque).toMatchObject({ facet: "body", label: "불투명", for: ["object"] });
    expect(SCENE_PROMPT).not.toMatch(/see_through|opaque/);
    expect(JSON.stringify(graphSchema([]))).not.toMatch(/see_through|opaque/);
  });
});
