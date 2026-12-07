// Solving (rubik), adapted from thinking-orbs by Jakub Antalik. MIT.
// https://github.com/Jakubantalik/thinking-orbs/tree/de85557ca220332586d070d8788c0e1d6e877a0d
// Swift reference: Haplo LLC, MIT, https://github.com/haplollc/ThinkingOrbs/tree/7b09b5fec09b8471ee591793ca5fb71cf7bf364d

export interface OrbDot {
  x: number;
  y: number;
  z: number;
  r: number;
  white: number;
  a?: number;
}

type Point = readonly [number, number, number];
type Axis = 0 | 1 | 2;

function hashD(a: number, b: number): number {
  const h = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return h - Math.floor(h);
}

function makeMoves(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const axis = Math.min(2, Math.floor(hashD(i, 2.3) * 3)) as Axis;
    const lo = -1 + 0.5 * Math.min(3, Math.floor(hashD(i, 5.9) * 4));
    const dir = hashD(i, 7.7) < 0.5 ? 1 : -1;
    return { axis, lo, hi: lo + 0.5, angle: (dir * Math.PI) / 2 };
  });
}

const moves = makeMoves(14);

/** The move clock stops on the solved lattice while the projection keeps turning. */
function solveCycle(time: number) {
  const count = moves.length;
  const slotDur = 0.42;
  const tc = time % (2 * count * slotDur + 1.2);
  const amount = new Array<number>(count).fill(0);
  let active = -1;
  if (tc < 2 * count * slotDur) {
    const slot = Math.floor(tc / slotDur);
    const p = (tc - slot * slotDur) / slotDur;
    const eased = 1 - (1 - Math.min(1, p / 0.7)) ** 3;
    active = slot < count ? slot : 2 * count - 1 - slot;
    for (let i = 0; i < active; i++) amount[i] = 1;
    amount[active] = slot < count ? eased : 1 - eased;
  }
  // All points in one band use exactly the same turn.
  return moves.flatMap((move, i) => {
    const fraction = amount[i]!;
    if (fraction <= 0) return [];
    const angle = move.angle * fraction;
    return [{ ...move, cos: Math.cos(angle), sin: Math.sin(angle), active: i === active }];
  });
}

function applyMoves(point: Point, turns: ReturnType<typeof solveCycle>): [number, number, number, boolean] {
  let [x, y, z] = point;
  let inActive = false;
  for (const { axis, lo, hi, cos, sin, active } of turns) {
    const coord = axis === 0 ? x : axis === 1 ? y : z;
    if (coord < lo || coord >= hi) continue;
    if (active) inActive = true;
    if (axis === 0) {
      [y, z] = [y * cos - z * sin, y * sin + z * cos];
    } else if (axis === 1) {
      [x, z] = [x * cos + z * sin, -x * sin + z * cos];
    } else {
      [x, y] = [x * cos - y * sin, x * sin + y * cos];
    }
  }
  return [x, y, z, inActive];
}

function preset(countScale: number, dotScale: number, speed: number) {
  const root = Math.sqrt(countScale);
  const latRings = Math.max(2, Math.round(15 * root));
  const lonDensity = Math.max(2, Math.round(40 * root));
  const lattice: Point[] = [];
  for (let li = 0; li <= latRings; li++) {
    const lat = -Math.PI / 2 + (li / latRings) * Math.PI;
    const cosLat = Math.cos(lat);
    const sinLat = Math.sin(lat);
    const lonCount = Math.max(1, Math.round(Math.abs(cosLat) * lonDensity));
    for (let lj = 0; lj < lonCount; lj++) {
      const lon = (lj / lonCount) * 2 * Math.PI;
      lattice.push([cosLat * Math.cos(lon), sinLat, cosLat * Math.sin(lon)]);
    }
  }
  return { speed, lattice, rBase: 0.6 * dotScale, rDepth: 1.7 * dotScale, rActive: 0.3 * dotScale };
}

const inline = preset(0.088, 1.9, 1.95);
const regular = preset(0.35, 1.05, 1.82);

/** Upstream tunes 20 and 64 independently. Use the nearer tuning at other diameters. */
export function solvingPreset(size: number) {
  return size < (20 + 64) / 2 ? inline : regular;
}

/** Engine time in seconds (after applying preset speed). Solving has no line pass. */
export function frameRubik(size: number, t: number) {
  const { lattice, rBase, rDepth, rActive } = solvingPreset(size);
  const center = size / 2;
  const scale = (size / 2) * 0.82;
  const rs = (size / 300) ** 0.6;
  const tilt = 0.35 + 0.1 * Math.sin(t * 0.9);
  const st = Math.sin(tilt), ct = Math.cos(tilt);
  const sy = Math.sin(t * 0.55), cy = Math.cos(t * 0.55);
  const turns = solveCycle(t);
  const dots: OrbDot[] = [];
  for (const point of lattice) {
    const [x, y, z, inActive] = applyMoves(point, turns);
    const x1 = x * cy + z * sy;
    const z1 = -x * sy + z * cy;
    const y1 = y * ct - z1 * st;
    const z2 = y * st + z1 * ct;
    const depth = (z2 + 1) / 2;
    dots.push({
      x: center + x1 * scale,
      y: center - y1 * scale,
      z: z2,
      r: Math.max(0.3, (rBase + rDepth * depth + (inActive ? rActive : 0)) * rs),
      white: 0.62 - 0.54 * depth - (inActive ? 0.14 : 0),
    });
  }
  dots.sort((a, b) => a.z - b.z);
  return { dots, lines: [] as const };
}
