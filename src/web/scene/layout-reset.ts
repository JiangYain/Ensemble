import { anchorBlock } from "./layout-block";
import { cellsFor, type Cells } from "./layout-cells";
import { arrangeComponents } from "./layout-components";
import { fanPlacements } from "./layout-fan";
import { boundsOf, HOLD_SLACK, type Area, type Bounds, type LayoutNode } from "./layout-geometry";
import { layeredPlacements } from "./layout-layered";
import { canScoreWires, readability, type LayoutLink, type Readability } from "./layout-readability";
import { alignExternalJoins } from "./layout-reset-joins";
import type { Assembly, Built } from "./layout-types";

function clearer(a: Readability, b: Readability): boolean {
  if (a.obstructed !== b.obstructed) return a.obstructed < b.obstructed;
  if (a.crossings !== b.crossings) return a.crossings < b.crossings;
  return a.length + 1 < b.length; // Ignore subpixel ties.
}

function clearAtY(nodes: readonly LayoutNode[], index: number, y: number, cells: Cells): boolean {
  const node = nodes[index]!;
  return nodes.every((n, i) => i === index ||
    node.x + node.w + cells.gapX <= n.x || n.x + n.w + cells.gapX <= node.x ||
    y + node.h + cells.gapY <= n.y || n.y + n.h + cells.gapY <= y);
}

/** Shift a fan's hub within its existing lane; never shift a leaf or move a child out of its family. */
function* hubPositions(nodes: LayoutNode[], index: number, kids: readonly number[], cells: Cells): Generator<LayoutNode> {
  const hub = nodes[index]!;
  const targets = kids.map((i) => nodes[i]!.y + nodes[i]!.h / 2).sort((a, b) => a - b);
  const low = targets[0]!, high = targets[targets.length - 1]!;
  const median = (targets[(targets.length - 1) >> 1]! + targets[targets.length >> 1]!) / 2;
  const mid = (low + high) / 2;
  const seen = new Set([hub.y]);
  for (const center of [mid, median, mid - cells.pitchY / 2, mid + cells.pitchY / 2]) {
    const y = Math.round(Math.max(low, Math.min(high, center)) - hub.h / 2);
    if (seen.has(y) || !clearAtY(nodes, index, y, cells)) continue;
    seen.add(y);
    yield { ...hub, y };
  }
}

/** A block can use free viewport space when alone; a block in a workspace keeps its allotted rectangle and origin port. */
function refineBlock(item: Built, links: LayoutLink[], cells: Cells, room: Area, fixedOrigin: boolean): boolean {
  const initial = item.nodes;
  const before = boundsOf(initial);
  const children = initial.map((): number[] => []);
  for (const { from, to } of links) children[from]!.push(to);
  const flat = children[0]!.length === initial.length - 1 && links.length === initial.length - 1;
  let best = initial;
  const baseline = readability(initial, links);
  let score = baseline;

  const consider = (candidate: LayoutNode[]): void => {
    const box = boundsOf(candidate);
    if (box.w > room.w || box.h > room.h) return;
    const dx = fixedOrigin ? item.origin.x - candidate[0]!.x : before.x - box.x;
    const dy = fixedOrigin ? item.origin.y - candidate[0]!.y : before.y - box.y;
    if (fixedOrigin && (box.x + dx < before.x || box.y + dy < before.y ||
        box.x + dx + box.w > before.x + before.w || box.y + dy + box.h > before.y + before.h)) return;
    const quality = readability(candidate, links, score.obstructed);
    if (!quality || quality.crossings > baseline.crossings || !clearer(quality, score)) return;
    best = candidate.map((node) => ({ ...node, x: node.x + dx, y: node.y + dy }));
    score = quality;
  };

  if (flat) {
    for (const candidate of fanPlacements(initial, cells, room)) consider(candidate);
  } else {
    for (const candidate of layeredPlacements(initial, links, cells, room)) consider(candidate);
  }

  // A layered drawing can be too tall for a large family. Its existing folded shelves
  // still benefit from aligning the busiest hubs with a free routing gap.
  const hubs = children.map((kids, i) => ({ kids, i }))
    .filter(({ kids, i }) => kids.length >= (i === 0 ? 3 : 6) && (!fixedOrigin || i !== 0))
    .sort((a, b) => b.kids.length - a.kids.length).slice(0, 4);
  for (const { i, kids } of hubs) {
    const placement = best;
    for (const hub of hubPositions(placement, i, kids, cells)) {
      consider(placement.map((node, j) => j === i ? hub : node));
    }
  }
  if (best === initial) return false;
  initial.forEach((node, i) => {
    node.x = best[i]!.x;
    node.y = best[i]!.y;
  });
  return true;
}

/** An external merge can change the route past a source. Keep the source on its own
 * edge and compare the actual world-space wires before choosing its attachment point. */
function alignLinkedOrigins(assembly: Assembly, frames: ReadonlyMap<Built, Bounds>, cells: Cells, kidsOf: (id: string) => readonly string[]): void {
  if (!canScoreWires(assembly.nodes.length, assembly.edges.length)) return;
  const indices = new Map(assembly.nodes.map((n, i) => [n.id, i]));
  const links = assembly.edges.map((e) => ({ from: indices.get(e.from)!, to: indices.get(e.to)! }));
  const anchored = new Set(assembly.edges.filter((e) => e.phase === "link").map((e) => e.to));
  let score = readability(assembly.nodes, links);
  for (const [item, frame] of frames) {
    if (anchored.has(item.origin.id)) continue;
    const children = new Set(kidsOf(item.origin.id));
    if (children.size < 3) continue;
    const kids = item.nodes.flatMap((n, i) => children.has(n.id) ? [i] : []);
    const index = indices.get(item.origin.id)!;
    let best = item.origin;
    for (const hub of hubPositions(item.nodes, 0, kids, cells)) {
      if (hub.x < frame.x || hub.y < frame.y || hub.x + hub.w > frame.x + frame.w || hub.y + hub.h > frame.y + frame.h) continue;
      if (!clearAtY(assembly.nodes, index, hub.y, cells)) continue;
      const trial = assembly.nodes.map((n, i) => i === index ? hub : n);
      const quality = readability(trial, links, score.obstructed);
      if (quality && quality.crossings <= score.crossings && clearer(quality, score)) {
        score = quality;
        best = hub;
      }
    }
    if (best !== item.origin) {
      item.origin.x = best.x;
      item.origin.y = best.y;
      anchorBlock(item.nodes, item.origin.id, kidsOf);
    }
  }
}

export function refineReset(assembly: Assembly, area: Area, cap: number, compact: boolean, kidsOf: (id: string) => readonly string[]): boolean {
  const cells = cellsFor(compact);
  const boxes = boundsOf(assembly.nodes);
  const fit = Math.min(area.w / boxes.w, area.h / boxes.h);
  // When the board already determines the zoom, use its exact fit again on the next
  // click. Only spend the camera's rounding tolerance when the user's zoom is the limit.
  const scale = fit * HOLD_SLACK > cap ? cap * HOLD_SLACK : fit;
  if (!(scale > 0)) return false;
  const owner = new Map<string, { item: Built; index: number }>();
  const links = new Map<Built, LayoutLink[]>();
  const crossBlock = new Set<Built>();
  for (const item of assembly.items) {
    links.set(item, []);
    item.nodes.forEach((node, index) => owner.set(node.id, { item, index }));
  }
  for (const edge of assembly.edges) {
    if (edge.phase === "link") continue;
    const from = owner.get(edge.from), to = owner.get(edge.to);
    if (!from || !to) continue;
    if (from.item === to.item) {
      links.get(from.item)!.push({ from: from.index, to: to.index });
    } else {
      crossBlock.add(from.item);
      crossBlock.add(to.item);
    }
  }
  let changed = false;
  for (const item of assembly.items) {
    const edges = links.get(item)!;
    if (item.nodes.length < 4 || !canScoreWires(item.nodes.length, edges.length) || crossBlock.has(item)) continue;
    const fixed = item.nodes.length !== assembly.nodes.length;
    const room = fixed ? { w: item.width, h: item.height } : { w: Math.floor(area.w / scale + 1e-8), h: Math.floor(area.h / scale + 1e-8) };
    if (refineBlock(item, edges, cells, room, fixed)) {
      anchorBlock(item.nodes, item.origin.id, kidsOf);
      changed = true;
    }
  }
  if (arrangeComponents(assembly, area, cap, cells)) changed = true;
  if (crossBlock.size) {
    const frames = new Map([...crossBlock].map((item) => [item, boundsOf(item.nodes)]));
    if (alignExternalJoins(assembly, cells, area, cap, kidsOf)) {
      alignLinkedOrigins(assembly, frames, cells, kidsOf);
      changed = true;
    }
  }
  return changed;
}
