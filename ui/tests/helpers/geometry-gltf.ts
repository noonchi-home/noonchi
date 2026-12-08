import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/** The shipped actors carry baked textures, which three.js cannot decode in Node: these tests need the rig and geometry only. */
export const geometryLoader = () =>
  new GLTFLoader().register(() => ({ name: "testGeometry", loadTexture: async () => new THREE.Texture() }));
