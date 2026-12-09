// 영상 프레임(회색 8비트, 왼쪽 위부터 줄 단위)에서 특징점(모서리)을 찾아 프레임마다 따라간다.
// 폰 VIO가 하는 일의 앞 단계(특징점 추적)를 그림만으로 본뜬 프로토타입이다: Vision 화면에 점으로 그린다.
// 다시 보기는 scripts/replay-points.ts가 영상에서 미리 따라가 points.json으로 두고, 라이브는 대시보드가 폰이 WebXR 세션에서 보내는
// 카메라 화면에서 바로 따라간다(ui/src/dashboard/LivePoints.tsx, 일꾼에서 돈다). 한 걸음은 320×180에서 약 8ms다.
// 폰(WebXR)의 실제 자세 계산과 좌표 맞춤(src/phone/sync)에는 쓰지 않는다: 폰 자세는 WebXR이 준 값을 그대로 옆에 적는다.
//
// 한 걸음(step): 그림 전체가 움직인 양을 1/4 크기에서 먼저 찾고, 점마다 그 둘레에서 9×9 조각이 가장 잘 맞는 자리를 찾는다.
// 거꾸로 찾아 제자리로 돌아오는 점만 남기고, 가장 가까운 모서리(±1 px)에 붙인다. 점이 모자란 칸은 새 모서리로 채운다.

export interface FeaturePoint { id: number; x: number; y: number }

export interface FeatureStep {
  /** 두 번 넘게 따라간 점. 방금 찾은 점은 따라가는지 볼 때까지 내보내지 않는다. */
  points: FeaturePoint[];
  /** 앞 프레임에서 그림이 움직인 양(px, 따라간 점들의 가운데 값). 첫 프레임이거나 따라간 점이 모자라면 null. */
  shift: { dx: number; dy: number } | null;
}

/** 점을 두지 않을 자리(움직이는 사람 등)면 true. */
export type Blocked = (x: number, y: number) => boolean;

/** 조각 반지름(px): 9×9를 맞춰 본다. */
const PATCH = 4;
/** 그림 전체 움직임을 뺀 뒤 점마다 더 찾는 범위(px). */
const SEARCH = 6;
/** 그림 전체 움직임은 이 배율로 줄인 그림에서, 줄인 그림의 ±COARSE_REACH px 안에서 찾는다(원래 크기로 ±48 px). */
const COARSE = 4;
const COARSE_REACH = 12;
/** 가장자리에서 이만큼 안쪽의 점만 쓴다(px). */
const MARGIN = PATCH + 2;
/** 모서리 세기를 재는 창 반지름(px): 5×5. */
const WINDOW = 2;
/** 모서리 세기(약한 쪽 방향의 밝기 변화 제곱 평균)가 이보다 커야 새 점으로 삼고, 이것의 1/4보다 작아지면 놓는다. */
const CORNER_FLOOR = 20;
/** 조각의 밝기 차이 평균이 이보다 크면 놓친 것으로 본다(밝기 0~255). */
const MATCH_MAX = 14;
/** 점 사이 거리(px): 새 점은 이만큼 떨어져야 하고, 따라가다 이것의 반 안으로 모이면 나중 점을 버린다. */
const SPACING = 10;
/** 그림을 이 칸 수로 나눠 칸마다 점을 고르게 둔다. */
const COLUMNS = 8, ROWS = 5, PER_CELL = 2;
/** 이만큼 따라간 점만 내보낸다(걸음). */
const SHOWN_AGE = 2;
/** 그림 움직임을 내려면 따라간 점이 이만큼은 있어야 한다. */
const SHIFT_MIN = 8;

/** 가로세로 (2 × WINDOW + 1) 창의 평균. 가장자리 WINDOW 줄은 0으로 둔다. */
function windowMean(values: Float32Array, width: number, height: number): Float32Array {
  const rows = new Float32Array(values.length), out = new Float32Array(values.length);
  const span = 2 * WINDOW + 1;
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width; x++) {
      sum += values[y * width + x];
      if (x >= span) sum -= values[y * width + x - span];
      if (x >= span - 1) rows[y * width + x - WINDOW] = sum;
    }
  }
  for (let x = WINDOW; x < width - WINDOW; x++) {
    let sum = 0;
    for (let y = 0; y < height; y++) {
      sum += rows[y * width + x];
      if (y >= span) sum -= rows[(y - span) * width + x];
      if (y >= span - 1) out[(y - WINDOW) * width + x] = sum / (span * span);
    }
  }
  return out;
}

/** 픽셀마다 모서리 세기: 둘레 5×5의 밝기 변화가 두 방향 모두 클수록 크다(Shi-Tomasi, 작은 고윳값). 선 위나 민 벽은 0에 가깝다. */
function cornerness(gray: Uint8Array, width: number, height: number): Float32Array {
  const n = width * height;
  const xx = new Float32Array(n), xy = new Float32Array(n), yy = new Float32Array(n);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const gx = (gray[i + 1] - gray[i - 1]) / 2, gy = (gray[i + width] - gray[i - width]) / 2;
      xx[i] = gx * gx; xy[i] = gx * gy; yy[i] = gy * gy;
    }
  }
  const a = windowMean(xx, width, height), b = windowMean(xy, width, height), c = windowMean(yy, width, height);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const half = (a[i] - c[i]) / 2;
    out[i] = (a[i] + c[i]) / 2 - Math.sqrt(half * half + b[i] * b[i]);
  }
  return out;
}

const cellOf = (x: number, y: number, width: number, height: number) =>
  Math.min(ROWS - 1, Math.floor((y * ROWS) / height)) * COLUMNS + Math.min(COLUMNS - 1, Math.floor((x * COLUMNS) / width));

const near = (a: { x: number; y: number }, b: { x: number; y: number }, reach: number) =>
  Math.abs(a.x - b.x) < reach && Math.abs(a.y - b.y) < reach && (a.x - b.x) ** 2 + (a.y - b.y) ** 2 < reach * reach;

/** 칸마다 가장 센 모서리부터 perCell개까지, 이미 있는 점(taken)과 서로에게서 SPACING 넘게 떨어진 것만 고른다. */
function pick(response: Float32Array, width: number, height: number, perCell: number, taken: readonly { x: number; y: number }[], blocked?: Blocked) {
  const found: { x: number; y: number; score: number; cell: number }[] = [];
  for (let y = MARGIN; y < height - MARGIN; y++) {
    for (let x = MARGIN; x < width - MARGIN; x++) {
      const i = y * width + x, score = response[i];
      if (score <= CORNER_FLOOR || blocked?.(x, y)) continue;
      // 둘레 여덟 칸보다 센 자리만. 같은 값이 이어지면 맨 앞 하나만 남는다
      if (response[i - width - 1] >= score || response[i - width] >= score || response[i - width + 1] >= score || response[i - 1] >= score ||
        response[i + 1] > score || response[i + width - 1] > score || response[i + width] > score || response[i + width + 1] > score) continue;
      found.push({ x, y, score, cell: cellOf(x, y, width, height) });
    }
  }
  found.sort((p, q) => q.score - p.score || p.y - q.y || p.x - q.x);
  const count = new Array<number>(COLUMNS * ROWS).fill(0);
  for (const point of taken) count[cellOf(point.x, point.y, width, height)]++;
  const chosen: { x: number; y: number }[] = [];
  for (const point of found) {
    if (count[point.cell] >= perCell) continue;
    if (taken.some(other => near(point, other, SPACING)) || chosen.some(other => near(point, other, SPACING))) continue;
    count[point.cell]++;
    chosen.push({ x: point.x, y: point.y });
  }
  return chosen.sort((p, q) => p.y - q.y || p.x - q.x);
}

/** 그림의 특징점(모서리) 자리. 그림을 8×5칸으로 나눠 칸마다 perCell개까지 고른다. */
export function corners(gray: Uint8Array, width: number, height: number, options: { perCell?: number } = {}): { x: number; y: number }[] {
  return pick(cornerness(gray, width, height), width, height, options.perCell ?? PER_CELL, []);
}

/** COARSE × COARSE 칸의 평균으로 줄인 그림. */
function shrink(gray: Uint8Array, width: number, height: number) {
  const w = Math.floor(width / COARSE), h = Math.floor(height / COARSE);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let v = 0; v < COARSE; v++) for (let u = 0; u < COARSE; u++) sum += gray[(y * COARSE + v) * width + x * COARSE + u];
      out[y * w + x] = Math.round(sum / (COARSE * COARSE));
    }
  }
  return { pixels: out, width: w, height: h };
}

type Small = ReturnType<typeof shrink>;

/** 찾는 범위 안의 움직임을 덜 움직인 것부터 늘어놓은 것: 가까운 답을 먼저 찾아 나머지를 일찍 버린다. */
function nearestFirst(reach: number): readonly (readonly [number, number])[] {
  const moves: [number, number][] = [];
  for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) moves.push([dx, dy]);
  return moves.sort((a, b) => Math.abs(a[0]) + Math.abs(a[1]) - Math.abs(b[0]) - Math.abs(b[1]) || a[1] - b[1] || a[0] - b[0]);
}
const COARSE_MOVES = nearestFirst(COARSE_REACH), SEARCH_MOVES = nearestFirst(SEARCH);

/** 줄인 두 그림이 겹치는 자리의 밝기 차이가 가장 작은 움직임(원래 크기 px). 같으면 덜 움직인 쪽. */
function coarseShift(from: Small, to: Small) {
  let best = { dx: 0, dy: 0, cost: Infinity };
  for (const [dx, dy] of COARSE_MOVES) {
    const x0 = Math.max(0, dx), x1 = Math.min(from.width, from.width + dx);
    const y0 = Math.max(0, dy), y1 = Math.min(from.height, from.height + dy);
    // 이미 찾은 것보다 나빠지면 그만 센다
    const bound = best.cost * (x1 - x0) * (y1 - y0);
    let sum = 0;
    for (let y = y0; y < y1 && sum < bound; y++) {
      const a = y * to.width, b = (y - dy) * from.width - dx;
      for (let x = x0; x < x1; x++) sum += Math.abs(to.pixels[a + x] - from.pixels[b + x]);
    }
    if (sum < bound) best = { dx, dy, cost: sum / ((x1 - x0) * (y1 - y0)) };
  }
  return { dx: best.dx * COARSE, dy: best.dy * COARSE };
}

/** from의 (x, y) 둘레 조각이 to에서 가장 잘 맞는 자리. (x + px, y + py)의 ±SEARCH 안에서 찾는다. 맞는 자리가 없으면 null. */
function match(from: Uint8Array, to: Uint8Array, width: number, height: number, x: number, y: number, px: number, py: number) {
  let best: { x: number; y: number; cost: number } | null = null;
  // 짐작한 자리부터 본다: 거기가 맞으면 나머지는 첫 줄에서 버려진다. 같은 값이면 먼저 본(가까운) 자리가 남는다
  for (const [ox, oy] of SEARCH_MOVES) {
    const cx = x + px + ox, cy = y + py + oy;
    if (cx < MARGIN || cx >= width - MARGIN || cy < MARGIN || cy >= height - MARGIN) continue;
    const bound = best ? best.cost : MATCH_MAX * (2 * PATCH + 1) ** 2 + 1;
    let sum = 0;
    for (let v = -PATCH; v <= PATCH && sum < bound; v++) {
      const a = (y + v) * width + x, b = (cy + v) * width + cx;
      for (let u = -PATCH; u <= PATCH; u++) sum += Math.abs(from[a + u] - to[b + u]);
    }
    if (sum < bound) best = { x: cx, y: cy, cost: sum };
  }
  return best;
}

/** 가운데 값(짝수 개면 아래쪽). */
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

/** 프레임을 차례로 넣으면(step) 특징점을 따라간다. 프레임 크기는 처음 정한 그대로여야 한다. */
export class FeatureTracker {
  private points: (FeaturePoint & { age: number })[] = [];
  private previous: { gray: Uint8Array; small: Small } | null = null;
  private nextId = 1;

  constructor(private readonly width: number, private readonly height: number) {}

  /** blocked: 이 프레임에서 점을 두지 않을 자리. 따라가던 점도 그 안에 들면 놓는다. */
  step(frame: Uint8Array, blocked?: Blocked): FeatureStep {
    const { width, height } = this;
    if (frame.length !== width * height) throw new Error(`The frame has ${frame.length} pixels, not ${width} x ${height}`);
    const gray = Uint8Array.from(frame);
    const small = shrink(gray, width, height);
    const response = cornerness(gray, width, height);
    let shift: FeatureStep["shift"] = null;
    if (this.previous) {
      const before = this.previous.gray;
      const whole = coarseShift(this.previous.small, small);
      const guesses = whole.dx || whole.dy ? [whole, { dx: 0, dy: 0 }] : [whole];
      const kept: typeof this.points = [];
      const flows: [number, number][] = [];
      for (const point of this.points) {
        let found: ReturnType<typeof match> = null;
        for (const guess of guesses) {
          const got = match(before, gray, width, height, point.x, point.y, guess.dx, guess.dy);
          if (got && (!found || got.cost < found.cost)) found = got;
        }
        if (!found) continue;
        // 거꾸로 찾아 제자리로 돌아오는 점만 남긴다
        const back = match(gray, before, width, height, found.x, found.y, point.x - found.x, point.y - found.y);
        if (!back || Math.abs(back.x - point.x) > 1 || Math.abs(back.y - point.y) > 1) continue;
        // 가장 가까운 모서리에 붙인다: 조금씩 밀려 모서리에서 떨어지지 않는다
        let x = found.x, y = found.y;
        for (let v = -1; v <= 1; v++) {
          for (let u = -1; u <= 1; u++) {
            const cx = found.x + u, cy = found.y + v;
            if (cx < MARGIN || cx >= width - MARGIN || cy < MARGIN || cy >= height - MARGIN) continue;
            if (response[cy * width + cx] > response[y * width + x]) { x = cx; y = cy; }
          }
        }
        if (response[y * width + x] < CORNER_FLOOR / 4 || blocked?.(x, y)) continue;
        const moved = { id: point.id, x, y, age: point.age + 1 };
        // 오래 따라간 점이 앞에 있다: 한 모서리로 모인 나중 점은 버린다
        if (kept.some(other => near(moved, other, SPACING / 2))) continue;
        kept.push(moved);
        flows.push([x - point.x, y - point.y]);
      }
      if (flows.length >= SHIFT_MIN) shift = { dx: median(flows.map(flow => flow[0])), dy: median(flows.map(flow => flow[1])) };
      this.points = kept;
    }
    for (const fresh of pick(response, width, height, PER_CELL, this.points, blocked)) this.points.push({ id: this.nextId++, ...fresh, age: 0 });
    this.previous = { gray, small };
    return { points: this.points.filter(point => point.age >= SHOWN_AGE).map(({ id, x, y }) => ({ id, x, y })), shift };
  }
}
