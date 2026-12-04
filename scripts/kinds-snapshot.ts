// 가전 종류별 값 스냅숏: 등록부(src/devices/kinds.ts)로 옮기기 전 값을 tests/fixtures/kinds-before.json에 뽑아 두고(npx tsx scripts/kinds-snapshot.ts > tests/fixtures/kinds-before.json),
// tests/kinds-registry.test.ts가 옮긴 뒤 같은 값을 다시 뽑아 견준다(결과가 바뀌지 않는 옮기기).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Command } from "../src/contract/devices.js";
import { KIND_LABELS, KIND_PROFILES, findTypeRule, twinChange } from "../src/devices/mapping.js";
import { KIND_SYNONYMS } from "../src/agent/search.js";
import { DEVICE_ACTS } from "../src/agent/planTools.js";
import { PAIRABLE_KINDS, fitsKind, mirrorPlan, readAppliance, thinqAdapterOf, thinqSteps, type Reading } from "../src/devices/thinq/appliance.js";
import { KINDS, KIND_ORDER, cameraKindOf } from "../src/devices/kinds.js";
import { rulesOf } from "../src/world/sight.js";
import { CLASSES, DEVICE_LONG, type ClassKey, type DeviceLongKey, type FixtureClass } from "../src/world/vocab.js";

const ROOT = join(import.meta.dirname, "..");
const NAME = "〈이름〉";

/** 카탈로그(공용·집)와 집 장면에 나오는 모든 트윈 type. */
function twinTypes(): string[] {
  const types = new Set<string>();
  const catalog = (dir: string) => {
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
      const raw = JSON.parse(readFileSync(join(dir, f), "utf8").replace(/^﻿/, "")) as { type?: string };
      types.add(raw.type ?? f.replace(/\.json$/, ""));
    }
  };
  catalog(join(ROOT, "twin", "data", "catalog"));
  for (const home of readdirSync(join(ROOT, "twin", "data", "homes"))) {
    try { catalog(join(ROOT, "twin", "data", "homes", home, "catalog")); } catch { /* 집 카탈로그 없음 */ }
  }
  for (const home of readdirSync(join(ROOT, "twin", "homes"))) {
    try {
      const scene = JSON.parse(readFileSync(join(ROOT, "twin", "homes", home, "scene.json"), "utf8").replace(/^﻿/, "")) as { objects: { type: string }[] };
      for (const o of scene.objects) types.add(o.type);
    } catch { /* 장면 없음 */ }
  }
  return [...types].sort();
}

const COMMANDS: Command[] = [
  { type: "on" }, { type: "off" }, { type: "start" }, { type: "stop" }, { type: "pause" }, { type: "level", percent: 50 }, { type: "climate", mode: "cool" },
  { type: "lock" }, { type: "unlock" }, { type: "covering", openPercent: 50 }, { type: "valve", open: true }, { type: "valve", open: false },
];

const RAWS: Record<string, unknown>[] = [
  {},
  { operation: { airConOperationMode: "POWER_ON" }, airConJobMode: { currentJobMode: "COOL" }, temperatureInUnits: [{ unit: "F", targetTemperature: 77 }, { unit: "C", targetTemperature: 24, currentTemperature: 26 }], airFlow: { windStrength: "HIGH" } },
  { operation: { airConOperationMode: "POWER_OFF" }, airConJobMode: { currentJobMode: "AIR_DRY" }, temperature: { targetTemperature: 20 }, airFlow: { windStrength: "MID" } },
  { doorStatus: [{ locationName: "FREEZER", doorState: "CLOSE" }, { locationName: "MAIN", doorState: "OPEN" }] },
  { doorStatus: { doorState: "CLOSE" } },
];
const READINGS: Reading[] = [{}, { power: "on", mode: "heat", setpointC: 22, fan: "low" }, { power: "off" }, { door: "open" }, { door: "closed" }, { power: "on", mode: "cool", setpointC: 24, fan: "auto" }];
const WORLDS = [
  { twin: { power: "on", door: "closed" }, matter: { onOff: true, systemMode: "cool", setpointC: 24, fanMode: "auto" } },
  { twin: { power: "off", door: "open" }, matter: { onOff: false, systemMode: "heat", setpointC: 20, fanMode: "low" } },
];
const THINQ_TYPES = ["DEVICE_AIR_CONDITIONER", "DEVICE_REFRIGERATOR", "DEVICE_WASHER", "air_conditioner", "refrigerator", "DEVICE_KIMCHI_REFRIGERATOR", ""];
const SENSOR_VALUES: Record<string, unknown[]> = { door: ["closed", "open"], charging: ["off", "on"] };

/** 지금 값 전부(JSON으로 쓸 수 있는 모양). */
export function kindsSnapshot() {
  const thinq = {
    pairable: PAIRABLE_KINDS,
    fits: Object.fromEntries(KIND_ORDER.map((k) => [k, THINQ_TYPES.filter((t) => fitsKind(k, t))])),
    // 종류마다 그 종류의 ThinQ 어댑터(등록부 thinq.adapter)로 읽기·제어·반영. 어댑터가 없는 종류는 빈 값(바꾸기 전과 같은 모양)
    read: Object.fromEntries(KIND_ORDER.map((k) => { const a = thinqAdapterOf(k); return [k, RAWS.map((raw) => (a ? readAppliance(a, raw) : {}))]; })),
    steps: Object.fromEntries(KIND_ORDER.map((k) => { const a = thinqAdapterOf(k); return [k, COMMANDS.map((c) => (a ? thinqSteps(a, c) : null)?.map((s) => ({ name: s.name, body: s.body, done: READINGS.map((r) => s.done(r)) })) ?? null)]; })),
    mirror: Object.fromEntries(KIND_ORDER.map((k) => { const a = thinqAdapterOf(k); return [k, READINGS.flatMap((r) => WORLDS.map((w) => (a ? mirrorPlan(a, r, w) : { commands: [], sensors: [] })))]; })),
  };
  const twin = Object.fromEntries(KIND_ORDER.map((kind) => {
    const p = KIND_PROFILES[kind];
    const twinAttrs: Record<string, unknown[]> = {};
    for (const a of p.control?.attrs ?? []) twinAttrs[a] = [p.control!.inactive, p.control!.active];
    for (const s of p.sensors) twinAttrs[s] = SENSOR_VALUES[s] ?? ["off", "on"];
    const spec = { kind, label: NAME, sensors: [...p.sensors], twinAttrs };
    const results = Object.entries(twinAttrs).flatMap(([attr, values]) => values.map((v) => ({ attr, value: v, change: twinChange(spec, attr, v) })));
    return [kind, [...results, { attr: "nope", value: "on", change: twinChange(spec, "nope", "on") }]];
  }));
  const fixtures = (Object.keys(CLASSES) as ClassKey[]).filter((c): c is FixtureClass => CLASSES[c].role === "fixture");
  return {
    labels: KIND_LABELS,
    profiles: KIND_PROFILES,
    typeRules: Object.fromEntries(twinTypes().map((t) => [t, findTypeRule(t) ?? null])),
    synonyms: KIND_SYNONYMS,
    hand: DEVICE_ACTS,
    thinq,
    // 종류마다 바꿔 쓰는 상태 글·오래 이어지면 나는 사건·카메라 설비 → 종류와 규칙: 등록부 stateText·longEvents·camera
    deviceText: Object.fromEntries(KIND_ORDER.flatMap((k) => (KINDS[k].stateText ? [[k, KINDS[k].stateText]] : []))),
    deviceLong: Object.fromEntries((Object.entries(DEVICE_LONG) as [DeviceLongKey, (typeof DEVICE_LONG)[DeviceLongKey]][]).map(([key, l]) => [key, { ...l, kinds: KIND_ORDER.filter((k) => KINDS[k].longEvents?.includes(key)) }])),
    camera: {
      kindOf: Object.fromEntries(fixtures.map((c) => [c, cameraKindOf(c)])),
      sight: Object.fromEntries(fixtures.flatMap((c) => (rulesOf(c).length ? [[c, rulesOf(c)]] : []))),
    },
    twinChange: twin,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) console.log(JSON.stringify(kindsSnapshot(), null, 1));
