// Solving painter adapted from thinking-orbs by Jakub Antalik (MIT).
// https://github.com/Jakubantalik/thinking-orbs/tree/de85557ca220332586d070d8788c0e1d6e877a0d
import type { OrbDot } from "./geometry";

/** The single dot shape. Its area is πr², exactly the area of the upstream mark. */
const DRAW_DOT = (ctx: CanvasRenderingContext2D, dot: OrbDot): void => {
  const side = Math.sqrt(Math.PI) * dot.r;
  ctx.fillRect(dot.x - side / 2, dot.y - side / 2, side, side);
};

export function paintSolving(ctx: CanvasRenderingContext2D, size: number, dpr: number, dots: readonly OrbDot[]): void {
  const pixels = Math.round(size * dpr);
  const canvas = ctx.canvas;
  if (canvas.width !== pixels) canvas.width = pixels;
  if (canvas.height !== pixels) canvas.height = pixels;
  const scale = pixels / size;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, size, size);
  // Resolve the inherited CSS ink explicitly. Canvas can resolve the literal
  // "currentColor" to black when the color comes from a stylesheet.
  ctx.fillStyle = getComputedStyle(canvas).color;
  for (const dot of dots) {
    ctx.globalAlpha = (1 - Math.min(1, Math.max(0, dot.white))) * (dot.a ?? 1);
    DRAW_DOT(ctx, dot);
  }
  ctx.globalAlpha = 1;
}
