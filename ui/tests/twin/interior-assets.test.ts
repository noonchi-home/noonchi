// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import home from "../../../twin/homes/mokryeon_180b/scene.json";
import manifest from "../../../twin/homes/mokryeon_180b/bake/manifest.json";

interface Glb {
  nodes: { name: string; mesh?: number; extras?: { part?: string } }[];
  meshes: { primitives: { attributes: { POSITION: number } }[] }[];
  accessors: { count: number }[];
}
function geometry(path: string) {
  const base = new URL("../../../twin/homes/mokryeon_180b/", import.meta.url);
  const bytes = readFileSync(new URL(path, base));
  const doc: Glb = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
  return doc.nodes.filter(n => n.mesh !== undefined && doc.meshes[n.mesh]!.primitives.some(
    p => doc.accessors[p.attributes.POSITION]!.count >= 3));
}

it("keeps each source door leaf and wardrobe front in the official baked home", () => {
  const baked = geometry("bake/" + manifest.glb);
  const doors = new Set(home.plan.doors.map(d => d.id));
  const wardrobes = home.objects.filter(o => /^wardrobe(?:_\d+)?$/.test(o.type));
  expect(doors.size).toBe(15);
  expect(wardrobes).toHaveLength(8);
  for (const object of home.objects.filter(o => doors.has(o.id) || wardrobes.includes(o))) {
    const authored = geometry(object.asset);
    const placed = baked.filter(n => n.name.startsWith(object.id + "_"));
    if (doors.has(object.id)) {
      const leaf = authored.find(n => /_(?:leaf|panel)_body$/.test(n.name));
      expect(leaf, object.asset).toBeDefined();
      expect(placed.some(n => n.name === object.id + leaf!.name.match(/_(?:leaf|panel)_body$/)![0]), object.id).toBe(true);
    } else {
      const panels = new Set(authored.map(n => n.extras?.part).filter(p => p?.startsWith("door_")));
      expect(panels.size, object.asset).toBeGreaterThan(0);
      for (const part of panels) expect(placed.some(n => n.extras?.part === part), object.id + "/" + part).toBe(true);
    }
  }
});
