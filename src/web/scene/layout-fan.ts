import { spanY, type Cells } from "./layout-cells";
import type { Area, LayoutNode } from "./layout-geometry";
import type { Point } from "./pipes";

function columnSizes(count: number, columns: number): number[][] {
  const small = Math.floor(count / columns);
  const balanced = Array.from({ length: columns }, (_, i) => small + Number(i >= columns - count % columns));
  // Keep the central channel clear all the way to an odd final leaf.
  const pairs = Math.floor(count / 2);
  const bothBanks = balanced.map((_, i) => 2 * (Math.floor(pairs / columns) + Number(i < pairs % columns)));
  bothBanks[columns - 1]! += count % 2;
  const patterns = bothBanks.every(Boolean) ? [balanced, bothBanks] : [balanced];
  const unique = new Map<string, number[]>();
  for (const pattern of patterns) {
    const reversed = [...pattern].reverse();
    unique.set(pattern.join(","), pattern);
    unique.set(reversed.join(","), reversed);
  }
  return [...unique.values()];
}

function placeFan(nodes: readonly LayoutNode[], sizes: readonly number[], cells: Cells, pitch: number, height: number): LayoutNode[] {
  const origin = nodes[0]!;
  const firstColumn = origin.w + cells.gapX;
  const last = sizes.length - 1;
  const spots: Point[] = [];
  sizes.forEach((size, col) => {
    const spare = height - spanY(cells, size);
    // Open the widest channel next to the origin; the farthest column needs no through traffic.
    const channel = last > 0 ? spare * (last - col) / last : 0;
    for (let row = 0; row < size; row++) {
      const bank = Math.sign(2 * row + 1 - size);
      const y = spare / 2 + row * cells.pitchY + bank * channel / 2;
      spots.push({ x: firstColumn + col * pitch, y: Math.round(y) });
    }
  });
  spots.sort((a, b) => a.y - b.y || a.x - b.x);
  const head = { x: 0, y: Math.round((height - origin.h) / 2) };
  return nodes.map((node, index) => ({ ...node, ...(index === 0 ? head : spots[index - 1]!) }));
}

/** Keep the origin in the left lane and fan independent sessions into columns on its right. */
export function* fanPlacements(nodes: readonly LayoutNode[], cells: Cells, room: Area): Generator<LayoutNode[]> {
  const origin = nodes[0]!;
  const count = nodes.length - 1;
  const firstColumn = origin.w + cells.gapX;
  const maxColumns = Math.min(count, Math.floor((room.w - origin.w) / cells.pitchX));
  const fullHeight = Math.floor(Math.min(room.h, spanY(cells, count)));
  const minColumns = room.w >= room.h ? 2 : 1;
  for (let columns = minColumns; columns <= maxColumns; columns++) {
    const fullPitch = columns > 1 ? Math.floor((room.w - firstColumn - cells.agentW) / (columns - 1)) : cells.pitchX;
    const pitches = new Set([cells.pitchX, fullPitch]);
    for (const sizes of columnSizes(count, columns)) {
      const span = spanY(cells, Math.max(...sizes));
      if (span > fullHeight) continue;
      const heights = new Set([span, Math.min(span + cells.pitchY / 2, fullHeight), fullHeight]);
      for (const height of heights) {
        for (const pitch of pitches) yield placeFan(nodes, sizes, cells, pitch, height);
      }
    }
  }
}
