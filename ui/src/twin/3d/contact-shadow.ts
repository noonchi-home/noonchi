import * as THREE from "three";

// 구운 집은 빛을 다시 계산하지 않아서, 움직이는 것(인물 · CLOiD)은 그림자 없이 떠 보인다.
// 그 밑 바닥에 두 장을 깐다: 발밑의 짙은 그늘, 그리고 구운 해의 반대쪽으로 키만큼 드리운 그림자.

/** 발밑 그늘의 바닥 위 높이(m). 방마다 바닥 높이가 조금 달라 띄우고, 동선 줄(0.028 m부터)보다는 아래에 둔다. */
const HEIGHT = .02;
/** 드리운 그림자는 발밑 그늘 바로 아래에 둔다. */
const CAST_HEIGHT = .016;
/** 가장 짙은 곳이 바닥 빛을 가리는 비율. 발밑은 구운 가구 밑 그늘만큼, 드리운 쪽은 그늘진 곳에서 겹쳐도 과하지 않게 옅다. */
const DARKNESS = .5;
const CAST_DARKNESS = .36;
/** 반지름의 이 비율 안쪽은 가장 짙다. 발밑은 받침이나 발이 가려서, 보이는 건 그 둘레의 흐려지는 띠다. */
const CORE = .35;
const CAST_CORE = .5;
/** 해가 이보다 낮으면(방향의 y) 그림자가 끝없이 길어져서 드리우지 않는다. */
const LOWEST_SUN = .2;
const TEXELS = 128;

export type ShadowSpot = {
  /** 발밑 가운데(m). */
  x: number;
  z: number;
  /** 발밑 그늘의 반지름: 향한 쪽에 가로지르는 쪽과 향한 쪽(m). */
  across: number;
  along: number;
  /** 향한 쪽(rad, +z에서 +x로). */
  heading: number;
  /** 0이면 없음, 1이면 가장 짙음. 발이 바닥에서 뜨면 줄인다. */
  strength?: number;
  /** 서 있는 몸의 반지름과 키(m). 있으면 해 반대쪽으로 그림자를 드리운다. */
  body?: { radius: number; height: number };
};

/** 가운데에서 가장자리(r = 1)까지의 짙기. 가장자리에서 기울기 없이 0이 되어 판의 끝이 보이지 않는다. */
export function shadowAlpha(r: number, core = CORE): number {
  return 1 - THREE.MathUtils.smoothstep(r, core, 1);
}

function falloff(core: number): THREE.DataTexture {
  const data = new Uint8Array(TEXELS * TEXELS * 4);
  for (let y = 0; y < TEXELS; y++) for (let x = 0; x < TEXELS; x++) {
    const r = Math.hypot((x + .5) / TEXELS * 2 - 1, (y + .5) / TEXELS * 2 - 1);
    data[(y * TEXELS + x) * 4 + 3] = Math.round(255 * shadowAlpha(r, core));
  }
  const texture = new THREE.DataTexture(data, TEXELS, TEXELS, THREE.RGBAFormat);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

const patch = (core: number, opacity: number) => new THREE.MeshBasicMaterial({
  map: falloff(core), opacity, transparent: true, depthWrite: false, toneMapped: false,
});

/** 끝이 둥근 띠: 양 끝은 둥근 무늬의 반쪽, 가운데는 그 무늬의 한가운데 줄을 늘인다. 자리는 set에서 채운다. */
function strip(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(8 * 3), 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute([0,0, 1,0, 0,.5, 1,.5, 0,.5, 1,.5, 0,1, 1,1], 2));
  geometry.setIndex([0,2,1, 1,2,3, 2,4,3, 3,4,5, 4,6,5, 5,6,7]);
  return geometry;
}

export class ContactShadow {
  readonly group = new THREE.Group();
  /** 발밑 그늘. */
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  /** 해 반대쪽으로 드리운 그림자. */
  readonly cast: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  /** 키 1 m마다 그림자가 바닥에서 옮겨 가는 거리(m). 해가 없거나 너무 낮으면 드리우지 않는다. */
  private readonly fall: { x: number; z: number } | null;

  /** sun: 해가 있는 쪽(구운 집의 manifest.light.sun.direction). */
  constructor(sun?: readonly [number, number, number]) {
    const up = sun ? sun[1] / Math.hypot(...sun) : 0;
    this.fall = sun && up > LOWEST_SUN ? { x: -sun[0] / sun[1], z: -sun[2] / sun[1] } : null;
    // 반지름 1인 판을 눕힌다: 크기는 scale로 준다.
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), patch(CORE, DARKNESS));
    this.mesh.name = "바닥 그늘";
    this.cast = new THREE.Mesh(strip(), patch(CAST_CORE, CAST_DARKNESS));
    this.cast.name = "드리운 그늘";
    // 집의 유리와 동선 줄보다 먼저 그려 그 밑에 깔린다.
    this.cast.renderOrder = -2;
    this.mesh.renderOrder = -1;
    this.cast.visible = false;
    this.group.name = "그늘";
    this.group.visible = false;
    this.group.add(this.cast, this.mesh);
  }

  set(spot: ShadowSpot | null): void {
    const strength = THREE.MathUtils.clamp(spot?.strength ?? 1, 0, 1);
    this.group.visible = !!spot && strength > .01;
    if (!spot) return;
    this.mesh.position.set(spot.x, HEIGHT, spot.z);
    this.mesh.rotation.y = spot.heading;
    this.mesh.scale.set(spot.across, 1, spot.along);
    this.mesh.material.opacity = DARKNESS * strength;

    // 몸 꼭대기가 닿는 곳까지: 둥근 끝이 반지름만큼 더 나가므로 그만큼 뺀다.
    const radius = spot.body?.radius ?? 0;
    const length = this.fall && spot.body ? Math.hypot(this.fall.x, this.fall.z) * Math.max(0, spot.body.height - radius) : 0;
    this.cast.visible = length > radius * .25 && radius > 0;
    if (!this.cast.visible || !this.fall) return;
    this.cast.position.set(spot.x, CAST_HEIGHT, spot.z);
    this.cast.rotation.y = Math.atan2(this.fall.x, this.fall.z);
    const position = this.cast.geometry.getAttribute("position");
    [-radius, 0, length, length + radius].forEach((z, row) => {
      position.setXYZ(row * 2, -radius, 0, z);
      position.setXYZ(row * 2 + 1, radius, 0, z);
    });
    position.needsUpdate = true;
    this.cast.geometry.computeBoundingBox();
    this.cast.geometry.computeBoundingSphere();
    this.cast.material.opacity = CAST_DARKNESS * strength;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const mesh of [this.mesh, this.cast]) {
      mesh.geometry.dispose();
      mesh.material.map?.dispose();
      mesh.material.dispose();
    }
  }
}
