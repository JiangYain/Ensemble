// Solving clock and reduced-motion pose based on thinking-orbs by Jakub Antalik (MIT).
// https://github.com/Jakubantalik/thinking-orbs/tree/de85557ca220332586d070d8788c0e1d6e877a0d
import { frameRubik, solvingPreset, type OrbDot } from "./geometry";
import { paintSolving } from "./paint";

interface Orb {
  ctx: CanvasRenderingContext2D;
  size: number;
  still: boolean;
}

let shared: ReturnType<typeof createClock> | undefined;

function createClock() {
  const orbs = new Map<Element, Orb>();
  const visible = new Set<Orb>();
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const theme = window.matchMedia("(prefers-color-scheme: dark)");
  const resolution = () => window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  let density = resolution();
  let pending: number | undefined;

  function paint(time: number, still: boolean): void {
    const bySize = new Map<number, OrbDot[]>();
    for (const orb of visible) {
      if (still && orb.still) continue;
      let dots = bySize.get(orb.size);
      if (!dots) {
        const seconds = still ? 0.6 : (time / 1000) * solvingPreset(orb.size).speed;
        dots = frameRubik(orb.size, seconds).dots;
        bySize.set(orb.size, dots);
      }
      paintSolving(orb.ctx, orb.size, window.devicePixelRatio || 1, dots);
      orb.still = still;
    }
  }

  function tick(time: number): void {
    paint(time, false);
    pending = requestAnimationFrame(tick);
  }

  function sync(): void {
    if (visible.size && !document.hidden && !motion.matches) {
      pending ??= requestAnimationFrame(tick);
      return;
    }
    if (pending !== undefined) cancelAnimationFrame(pending);
    pending = undefined;
    if (!document.hidden && motion.matches) paint(0, true);
  }

  function invalidate(): void {
    for (const orb of visible) orb.still = false;
    sync();
  }

  // A button can finish transitioning to its disabled text color after the
  // static pose was painted. Refresh its ink without starting the clock.
  function settleInk(event: TransitionEvent): void {
    if (!motion.matches || event.propertyName !== "color" || !(event.target instanceof Element)) return;
    for (const orb of visible) {
      if (event.target.contains(orb.ctx.canvas)) orb.still = false;
    }
    sync();
  }

  function changeDensity(): void {
    density.removeEventListener("change", changeDensity);
    density = resolution();
    density.addEventListener("change", changeDensity);
    invalidate();
  }

  const observer = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const orb = orbs.get(entry.target);
      if (!orb) continue;
      if (entry.isIntersecting) visible.add(orb);
      else {
        visible.delete(orb);
        orb.still = false;
      }
    }
    sync();
  });
  document.addEventListener("visibilitychange", sync);
  document.addEventListener("transitionend", settleInk);
  document.addEventListener("transitioncancel", settleInk);
  motion.addEventListener("change", invalidate);
  theme.addEventListener("change", invalidate);
  density.addEventListener("change", changeDensity);

  return (orb: Orb) => {
    const canvas = orb.ctx.canvas;
    orbs.set(canvas, orb);
    if (observer) observer.observe(canvas);
    else visible.add(orb);
    sync();
    return () => {
      observer?.unobserve(canvas);
      orbs.delete(canvas);
      visible.delete(orb);
      sync();
      if (orbs.size) return;
      observer?.disconnect();
      document.removeEventListener("visibilitychange", sync);
      document.removeEventListener("transitionend", settleInk);
      document.removeEventListener("transitioncancel", settleInk);
      motion.removeEventListener("change", invalidate);
      theme.removeEventListener("change", invalidate);
      density.removeEventListener("change", changeDensity);
      shared = undefined;
    };
  };
}

export function registerSolving(canvas: HTMLCanvasElement, size: number): (() => void) | undefined {
  const ctx = canvas.getContext("2d");
  if (!ctx || size <= 0) return;
  shared ??= createClock();
  return shared({ ctx, size, still: false });
}
