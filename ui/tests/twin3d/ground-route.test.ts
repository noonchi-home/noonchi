import * as THREE from "three";
import {describe, expect, it, vi} from "vitest";
import {GroundRoutes} from "../../src/twin/3d/ground-route";

describe("ground routes", () => {
  it("draws a flat, depth-tested arrow toward the final waypoint and clears it when movement stops", () => {
    const scene = new THREE.Scene();
    const routes = new GroundRoutes(scene);
    routes.set([{id:"cloid-route", tone:"route", arrow:true, points:[[0,0],[2,0],[2,1],[2,1]]}]);
    const route = scene.getObjectByName("cloid-route");
    expect(route?.userData.points).toEqual([[0,0],[2,0],[2,1]]);
    const arrow = scene.getObjectByName("cloid-route-arrow");
    expect(arrow).toBeDefined();
    const meshes = arrow?.children.filter((node): node is THREE.Mesh<THREE.BufferGeometry,THREE.MeshBasicMaterial> =>
      node instanceof THREE.Mesh && node.material instanceof THREE.MeshBasicMaterial) ?? [];
    expect(meshes).toHaveLength(3);
    const ray = new THREE.Raycaster(new THREE.Vector3(2.07,1,.82),new THREE.Vector3(0,-1,0));
    scene.updateMatrixWorld(true);
    expect(ray.intersectObject(meshes[2] ?? new THREE.Object3D()).length).toBeGreaterThan(0);
    for (const mesh of meshes) {
      const vertices = mesh.geometry.getAttribute("position");
      expect(new Set(Array.from({length:vertices.count},(_,index) => vertices.getY(index))).size).toBe(1);
      expect(mesh.material.depthTest).toBe(true);
      expect(mesh.material.depthWrite).toBe(false);
    }

    const disposal = meshes.map(mesh => vi.fn());
    meshes.forEach((mesh,index) => mesh.geometry.addEventListener("dispose",disposal[index]!));
    expect(routes.set([{id:"cloid-route", tone:"route", arrow:true, points:[[0,0],[2,0],[2,1]]}])).toBe(false);
    expect(routes.set([{id:"cloid-route", tone:"route", arrow:true, points:[[2,1],[2,1]]}])).toBe(true);
    expect(scene.getObjectByName("cloid-route")).toBeUndefined();
    for (const released of disposal) expect(released).toHaveBeenCalledOnce();
  });

  it("keeps the preview and completed guide without inventing a destination arrow", () => {
    const scene = new THREE.Scene();
    const routes = new GroundRoutes(scene);
    routes.set([
      {id:"preview",tone:"routeAhead",opacity:.35,points:[[0,0],[1,0]]},
      {id:"completed",tone:"routePassed",points:[[1,0],[1,1]]},
    ]);
    for (const id of ["preview","completed"]) {
      expect(scene.getObjectByName(id)).toBeDefined();
      expect(scene.getObjectByName(`${id}-arrow`)).toBeUndefined();
    }
    const preview = scene.getObjectByName("preview");
    expect(preview?.children.some(mesh => mesh instanceof THREE.Mesh && mesh.material.opacity === .35)).toBe(true);
    routes.dispose();
    expect(scene.children).toHaveLength(0);
  });
});
