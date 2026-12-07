import { layerOf } from "@shared/lineage";
import { anchorBlock } from "./layout-block";
import type { Cells } from "./layout-cells";
import { boundsOf, HOLD_SLACK, type Area, type LayoutNode } from "./layout-geometry";
import { canScoreWires, readability } from "./layout-readability";
import type { Assembly } from "./layout-types";

interface JoinSlot {
  dx: number;
  dy: number;
  zoom: number;
  obstructed: number;
  crossings: number;
  distance: number;
}

function betterSlot(a: JoinSlot, b: JoinSlot): boolean {
  if (a.zoom !== b.zoom) return a.zoom > b.zoom;
  if (a.obstructed !== b.obstructed) return a.obstructed < b.obstructed;
  if (a.crossings !== b.crossings) return a.crossings < b.crossings;
  return a.distance < b.distance;
}

/** For a fixed horizontal move, each neighbouring card excludes one open interval of vertical offsets. */
function freeOffsets(wanted: number, intervals: [number, number][]): number[] {
  intervals.sort((a, b) => a[0] - b[0]);
  let low = 0, high = -Infinity;
  for (const [start, end] of intervals) {
    if (start < high) {
      high = Math.max(high, end);
    } else {
      if (low < wanted && wanted < high) break;
      low = start;
      high = end;
    }
  }
  return wanted <= low || wanted >= high ? [wanted] : [low, high];
}

/** Different workspace blocks have separate coordinates during packing. Repair a backwards merge in world coordinates. */
export function alignExternalJoins(assembly: Assembly, cells: Cells, area: Area, cap: number, kidsOf: (id: string) => readonly string[]): boolean {
  const parents = new Map<string, string[]>();
  for (const edge of assembly.edges) {
    if (edge.phase === "link") continue;
    const list = parents.get(edge.to);
    if (list) list.push(edge.from);
    else parents.set(edge.to, [edge.from]);
  }
  const byId = new Map(assembly.nodes.map((n) => [n.id, n]));
  const afterParents = (ids: readonly string[]): number => ids.reduce((right, id) => {
    const parent = byId.get(id)!;
    return Math.max(right, parent.x + parent.w + cells.gapX);
  }, -Infinity);
  if (![...parents].some(([id, p]) => p.length > 1 && byId.get(id)!.x < afterParents(p))) return false;

  const { order } = layerOf([...byId.keys()], (id) => parents.get(id) ?? []);
  const indices = new Map(assembly.nodes.map((node, i) => [node.id, i]));
  const sampledLinks = canScoreWires(assembly.nodes.length, assembly.edges.length)
    ? assembly.edges.map((edge) => ({ from: indices.get(edge.from)!, to: indices.get(edge.to)! }))
    : undefined;
  for (const id of order) {
    const upstream = parents.get(id);
    if (!upstream || upstream.length < 2) continue;
    const join = byId.get(id)!;
    const minDx = afterParents(upstream) - join.x;
    if (minDx <= 0) continue;

    // Move the entire primary subtree. Later merges are processed after all of their parents.
    const moving: LayoutNode[] = [join];
    for (let i = 0; i < moving.length; i++) {
      for (const kid of kidsOf(moving[i]!.id)) moving.push(byId.get(kid)!);
    }
    const members = new Set(moving);
    const box = boundsOf(moving);
    const fixed = assembly.nodes.filter((node) => !members.has(node));
    const frame = boundsOf(fixed);
    const middle = upstream.reduce((sum, parent) => {
      const n = byId.get(parent)!;
      return sum + n.y + n.h / 2;
    }, 0) / upstream.length;
    const wanted = Math.round(middle - join.h / 2 - join.y);
    // A farther column can have an empty slot inside the existing frame. A column's
    // vertical gaps only open up when the moving box clears the right edge of an obstacle.
    const columns = new Set([minDx]);
    for (const node of fixed) {
      const offset = node.x + node.w + cells.gapX - box.x;
      if (offset > minDx) columns.add(offset);
    }
    let best: JoinSlot | undefined;
    for (const dx of [...columns].sort((a, b) => a - b)) {
      const intervals: [number, number][] = [];
      for (const n of fixed) {
        if (n.x + n.w + cells.gapX <= box.x + dx || box.x + box.w + dx + cells.gapX <= n.x) continue;
        intervals.push([n.y - cells.gapY - box.y - box.h, n.y + n.h + cells.gapY - box.y]);
      }
      for (const dy of freeOffsets(wanted, intervals)) {
        const w = Math.max(frame.x + frame.w, box.x + dx + box.w) - Math.min(frame.x, box.x + dx);
        const h = Math.max(frame.y + frame.h, box.y + dy + box.h) - Math.min(frame.y, box.y + dy);
        const raw = Math.min(area.w / w, area.h / h);
        const zoom = raw >= cap * HOLD_SLACK ? cap : raw;
        if (best && zoom < best.zoom) continue;
        const slot: JoinSlot = { dx, dy, zoom, obstructed: 0, crossings: 0, distance: Math.hypot(dx - minDx, dy - wanted) };
        if (sampledLinks) {
          const trial = assembly.nodes.map((n) => members.has(n) ? { ...n, x: n.x + dx, y: n.y + dy } : n);
          const quality = readability(trial, sampledLinks, best?.zoom === zoom ? best.obstructed : Infinity);
          if (!quality) continue;
          slot.obstructed = quality.obstructed;
          slot.crossings = quality.crossings;
        }
        if (!best || betterSlot(slot, best)) best = slot;
      }
      if (best?.zoom === cap && best.obstructed === 0 && best.crossings === 0 && dx - minDx >= best.distance) break;
    }
    // The first column always has a free vertical offset above or below all fixed cards.
    for (const node of moving) {
      node.x += best!.dx;
      node.y += best!.dy;
    }
  }
  for (const item of assembly.items) anchorBlock(item.nodes, item.origin.id, kidsOf);
  return true;
}
