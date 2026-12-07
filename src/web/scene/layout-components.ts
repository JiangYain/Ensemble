import type { Cells } from "./layout-cells";
import { boundsOf, HOLD_SLACK, type Area } from "./layout-geometry";
import type { Assembly } from "./layout-types";
import type { Point } from "./pipes";

/**
 * Pack independent workspaces in reading order. Each column shares a source axis
 * even if only some of its workspaces have Git/Folder cards to the left.
 * Linked workspaces remain a unit; moving them independently would change their wires.
 */
export function arrangeComponents(assembly: Assembly, area: Area, cap: number, cells: Cells): boolean {
  const groups = assembly.clusters;
  if (groups.length < 2) return false;
  const which = new Map<string, number>();
  groups.forEach((g, index) => g.nodes.forEach((n) => which.set(n.id, index)));
  if (assembly.edges.some((e) => which.get(e.from) !== which.get(e.to))) return false;

  const boxes = groups.map((g) => boundsOf(g.nodes));
  const original = boundsOf(assembly.nodes);
  const fit = (w: number, h: number): number => {
    const raw = Math.min(area.w / w, area.h / h);
    return raw >= cap * HOLD_SLACK ? cap : raw;
  };
  const mismatch = (w: number, h: number): number => Math.abs(Math.log((w / h) / (area.w / area.h)));
  let zoom = fit(original.w, original.h), shape = mismatch(original.w, original.h);
  let offsets: Point[] | undefined;
  let separation = 0;
  const narrowest = boxes.reduce((min, box) => Math.min(min, box.w), Infinity);
  const maxWidth = area.w / Math.min(zoom, cap * HOLD_SLACK);
  const limit = Math.min(groups.length, Math.floor((maxWidth + cells.gapX) / (narrowest + cells.gapX)));
  for (let cols = 1; cols <= limit; cols++) {
    const leads = new Array<number>(cols).fill(0);
    const bodies = new Array<number>(cols).fill(0);
    const heights = new Array<number>(Math.ceil(groups.length / cols)).fill(0);
    groups.forEach((g, i) => {
      const col = i % cols, row = Math.floor(i / cols);
      leads[col] = Math.max(leads[col]!, g.lead);
      bodies[col] = Math.max(bodies[col]!, boxes[i]!.w - g.lead);
      heights[row] = Math.max(heights[row]!, boxes[i]!.h);
    });
    const widths = bodies.map((w, i) => w + leads[i]!);
    for (const gap of [1, 1.5]) {
      const x = trackStarts(widths, cells.gapX * gap), y = trackStarts(heights, cells.gapY * gap);
      const w = x.at(-1)! + widths.at(-1)!, h = y.at(-1)! + heights.at(-1)!;
      const nextZoom = fit(w, h), nextShape = mismatch(w, h);
      if (nextZoom < zoom || (nextZoom === zoom && (nextShape > shape || (nextShape === shape && gap <= separation)))) continue;
      zoom = nextZoom;
      shape = nextShape;
      separation = gap;
      offsets = groups.map((g, i) => ({
        x: original.x + x[i % cols]! + leads[i % cols]! - g.lead - boxes[i]!.x,
        y: original.y + y[Math.floor(i / cols)]! - boxes[i]!.y,
      }));
    }
  }
  if (!offsets) return false;
  for (const [i, group] of groups.entries()) {
    const offset = offsets[i]!;
    for (const node of group.nodes) {
      node.x += offset.x;
      node.y += offset.y;
    }
  }
  return true;
}

function trackStarts(sizes: readonly number[], gap: number): number[] {
  let next = 0;
  return sizes.map((size) => {
    const start = next;
    next += size + gap;
    return start;
  });
}
