import type { LayoutNode } from "./layout-geometry";
import { chooseSide, Curve, routeCurve, type Point } from "./pipes";

/** Indices into one origin's nodes. The same links are scored for every proposed placement. */
export interface LayoutLink {
  from: number;
  to: number;
}

export interface Readability {
  obstructed: number;
  crossings: number;
  length: number;
}

/** 每次点击时的局部搜索预算。更大的图继续沿用折叠/装箱，汇聚方向仍单独处理。 */
export const canScoreWires = (cards: number, links: number): boolean => cards <= 192 && links <= 320;

interface Extent {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface Wire extends Extent {
  link: LayoutLink;
  points: Point[];
}

function sampleWire(nodes: readonly LayoutNode[], link: LayoutLink, curve: Curve): Wire {
  const a = nodes[link.from]!;
  const b = nodes[link.to]!;
  routeCurve(a, b, chooseSide(-1, a, b), curve);
  const { x0, y0, x1, y1, x2, y2, x3, y3 } = curve;
  const points: Point[] = [{ x: x0, y: y0 }];
  // These S-curves are monotone in both axes. Their endpoints bound the whole wire.
  const segments = x0 === x3 || y0 === y3 ? 1 : 12;
  for (let i = 1; i < segments; i++) {
    const t = i / segments;
    const u = 1 - t;
    const p = u * u * u, q = 3 * u * u * t, r = 3 * u * t * t, s = t * t * t;
    points.push({ x: p * x0 + q * x1 + r * x2 + s * x3, y: p * y0 + q * y1 + r * y2 + s * y3 });
  }
  points.push({ x: x3, y: y3 });
  return { link, points, left: Math.min(x0, x3), right: Math.max(x0, x3), top: Math.min(y0, y3), bottom: Math.max(y0, y3) };
}

function entersCard(wire: Wire, box: Extent): boolean {
  if (wire.right <= box.left || wire.left >= box.right || wire.bottom <= box.top || wire.top >= box.bottom) return false;
  for (let i = 1; i < wire.points.length; i++) {
    const a = wire.points[i - 1]!, b = wire.points[i]!;
    if (Math.max(a.x, b.x) <= box.left || Math.min(a.x, b.x) >= box.right ||
        Math.max(a.y, b.y) <= box.top || Math.min(a.y, b.y) >= box.bottom) continue;
    const dx = b.x - a.x, dy = b.y - a.y;
    if (dx === 0 || dy === 0) return true;
    const x1 = (box.left - a.x) / dx, x2 = (box.right - a.x) / dx;
    const y1 = (box.top - a.y) / dy, y2 = (box.bottom - a.y) / dy;
    if (Math.max(0, Math.min(x1, x2), Math.min(y1, y2)) < Math.min(1, Math.max(x1, x2), Math.max(y1, y2))) return true;
  }
  return false;
}

function intersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const ax = b.x - a.x, ay = b.y - a.y, bx = d.x - c.x, by = d.y - c.y;
  const det = ax * by - ay * bx;
  if (det === 0) return false;
  const dx = c.x - a.x, dy = c.y - a.y;
  const alongA = (dx * by - dy * bx) / det;
  const alongB = (dx * ay - dy * ax) / det;
  return alongA >= 0 && alongA <= 1 && alongB >= 0 && alongB <= 1;
}

function cross(a: Wire, b: Wire): boolean {
  if (a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top) return false;
  if (a.link.from === b.link.from || a.link.to === b.link.to || a.link.from === b.link.to || a.link.to === b.link.from) return false;
  for (let i = 1; i < a.points.length; i++) {
    for (let j = 1; j < b.points.length; j++) {
      if (intersect(a.points[i - 1]!, a.points[i]!, b.points[j - 1]!, b.points[j]!)) return true;
    }
  }
  return false;
}

/** One count per wire/card or pair of wires. Stop early when a placement cannot beat the incumbent. */
export function readability(nodes: readonly LayoutNode[], links: readonly LayoutLink[]): Readability;
export function readability(nodes: readonly LayoutNode[], links: readonly LayoutLink[], maxObstructions: number): Readability | undefined;
export function readability(nodes: readonly LayoutNode[], links: readonly LayoutLink[], maxObstructions = Infinity): Readability | undefined {
  const curve = new Curve();
  const boxes = nodes.map((n) => ({ left: n.x + 1, right: n.x + n.w - 1, top: n.y + 1, bottom: n.y + n.h - 1 }));
  const commonSource = links.every((link) => link.from === links[0]?.from);
  const wires: Wire[] = [];
  let obstructed = 0, crossings = 0, length = 0;
  for (const link of links) {
    const wire = sampleWire(nodes, link, curve);
    for (let i = 0; i < boxes.length; i++) {
      if (i === link.from || i === link.to || !entersCard(wire, boxes[i]!)) continue;
      obstructed++;
      if (obstructed > maxObstructions) return undefined;
    }
    for (let i = 1; i < wire.points.length; i++) {
      const a = wire.points[i - 1]!, b = wire.points[i]!;
      length += Math.hypot(b.x - a.x, b.y - a.y);
    }
    if (!commonSource) wires.push(wire);
  }
  for (let i = 0; i < wires.length; i++) {
    for (let j = i + 1; j < wires.length; j++) if (cross(wires[i]!, wires[j]!)) crossings++;
  }
  return { obstructed, crossings, length };
}
