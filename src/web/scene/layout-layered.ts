import { layerOf } from "@shared/lineage";
import type { Cells } from "./layout-cells";
import type { Area, LayoutNode } from "./layout-geometry";
import type { LayoutLink } from "./layout-readability";

/**
 * Fit ordered nodes to the rows suggested by their neighbours. Subtracting the row
 * index turns the one-card separation constraint into an ordinary isotonic fit:
 * pool adjacent groups whose means are out of order, then add the row index back.
 */
function placeRows(column: number[], target: Float64Array, row: Float64Array, height: number): void {
  const pools: { sum: number; count: number }[] = [];
  column.forEach((id, index) => {
    let sum = target[id]! - index, count = 1;
    for (let prev = pools.at(-1); prev && prev.sum / prev.count > sum / count; prev = pools.at(-1)) {
      sum += prev.sum;
      count += prev.count;
      pools.pop();
    }
    pools.push({ sum, count });
  });
  let index = 0;
  for (const pool of pools) {
    const offset = Math.max(0, Math.min(height - column.length, pool.sum / pool.count));
    for (let j = 0; j < pool.count; j++, index++) row[column[index]!] = offset + index;
  }
}

/** All actual parents determine rank; the first parent remains the session's handoff/anchor parent. */
export function* layeredPlacements(nodes: readonly LayoutNode[], links: readonly LayoutLink[], cells: Cells, room: Area): Generator<LayoutNode[]> {
  const ids = nodes.map((n) => n.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const parents = nodes.map((): number[] => []);
  const children = nodes.map((): number[] => []);
  for (const { from, to } of links) {
    parents[to]!.push(from);
    children[from]!.push(to);
  }
  const { depths, cyclic } = layerOf(ids, (id) => parents[index.get(id)!]!.map((p) => ids[p]!));
  if (cyclic.length) return;
  const rank = ids.map((id) => depths.get(id)!);
  const width = Math.max(...rank) + 1;
  const columns = Array.from({ length: width }, (): number[] => []);
  rank.forEach((level, i) => columns[level]!.push(i));
  const height = Math.max(...columns.map((col) => col.length));
  const firstPitch = nodes[0]!.w + cells.gapX;
  if (firstPitch + (width - 1) * cells.pitchX - cells.gapX > room.w || height * cells.pitchY - cells.gapY > room.h) return;

  const row = new Float64Array(nodes.length);
  const target = new Float64Array(nodes.length);
  for (const col of columns) col.forEach((id, i) => { row[id] = (height - col.length) / 2 + i; });
  const points = (): LayoutNode[] => nodes.map((node, i) => ({
    ...node, x: rank[i] === 0 ? 0 : firstPitch + (rank[i]! - 1) * cells.pitchX, y: Math.round(row[i]! * cells.pitchY),
  }));
  const sweep = (reverse: boolean): void => {
    const adjacent = reverse ? children : parents;
    for (let c = 0; c < width; c++) {
      const column = columns[reverse ? width - 1 - c : c]!;
      for (const id of column) {
        const peers = adjacent[id]!;
        target[id] = peers.length ? peers.reduce((sum, peer) => sum + row[peer]!, 0) / peers.length : row[id]!;
      }
      // Stable sort: equivalent branches keep the preceding sweep's order.
      column.sort((a, b) => target[a]! - target[b]!);
      placeRows(column, target, row, height);
    }
  };
  yield points();
  for (let pass = 0; pass < 4; pass++) {
    sweep(pass % 2 === 1);
    yield points();
  }
}
