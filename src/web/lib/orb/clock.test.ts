import { afterEach, expect, it, vi } from "vitest";
import { registerSolving } from "./clock";
import { frameRubik } from "./geometry";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function browser() {
  const media = new Map<string, MediaQueryList>();
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const list = Object.assign(new EventTarget(), { matches: false }) as MediaQueryList;
    media.set(query, list);
    return list;
  });
  const raf = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(7);
  const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const disconnect = vi.fn();
  const unobserve = vi.fn();
  let intersect!: (entries: { target: Element; isIntersecting: boolean }[]) => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof intersect) { intersect = callback; }
    observe() {}
    unobserve = unobserve;
    disconnect = disconnect;
  });
  return { raf, cancel, disconnect, unobserve, media,
    show: (target: Element, isIntersecting: boolean) => intersect([{ target, isIntersecting }]),
    tick: (time: number) => raf.mock.lastCall![0](time),
  };
}

function mount(size: number) {
  const canvas = document.createElement("canvas");
  canvas.style.color = "rgb(217, 70, 50)";
  document.body.append(canvas);
  const ctx = { canvas, fillRect: vi.fn(), setTransform: vi.fn(), clearRect: vi.fn(), globalAlpha: 1, fillStyle: "" };
  vi.spyOn(canvas, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  const unmount = registerSolving(canvas, size)!;
  return {
    canvas, ctx,
    unmount() {
      unmount();
      canvas.remove();
    },
  };
}

it("后来进入视口的实例使用同一帧；离屏、隐藏和最后一个实例卸载都释放帧请求", () => {
  const b = browser();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const first = mount(16), second = mount(16);
  try {
    expect(b.raf).not.toHaveBeenCalled();
    b.show(first.canvas, true);
    b.tick(300);
    first.ctx.fillRect.mockClear();
    b.show(second.canvas, true);
    expect(b.raf).toHaveBeenCalledTimes(2);
    b.tick(1200);
    expect(second.ctx.fillRect.mock.calls).toEqual(first.ctx.fillRect.mock.calls);
    expect(first.ctx.fillRect).toHaveBeenCalledTimes(30);
    b.show(first.canvas, false);
    b.tick(1400);
    expect(first.ctx.fillRect).toHaveBeenCalledTimes(30);
    expect(second.ctx.fillRect).toHaveBeenCalledTimes(60);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(b.cancel).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    b.show(second.canvas, false);
    expect(b.cancel).toHaveBeenCalledTimes(2);
    b.show(first.canvas, true);
  } finally {
    second.unmount();
    first.unmount();
  }
  expect(b.cancel).toHaveBeenCalledTimes(3);
  expect(b.unobserve).toHaveBeenCalledTimes(2);
  expect(b.disconnect).toHaveBeenCalledOnce();
  const count = b.raf.mock.calls.length;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(b.raf).toHaveBeenCalledTimes(count);
});

it("减弱动效显示引擎 0.6s 的方点，DPR 变化重画同一姿态", () => {
  const b = browser();
  vi.stubGlobal("devicePixelRatio", 1);
  const entry = mount(16);
  try {
    const motion = b.media.get("(prefers-reduced-motion: reduce)")!;
    Object.assign(motion, { matches: true });
    motion.dispatchEvent(new Event("change"));
    b.show(entry.canvas, true);
    const dot = frameRubik(16, 0.6).dots[0]!;
    const side = Math.sqrt(Math.PI) * dot.r;
    expect(entry.ctx.fillRect.mock.calls[0]).toEqual([dot.x - side / 2, dot.y - side / 2, side, side]);
    expect(entry.ctx.fillStyle).toBe("rgb(217, 70, 50)");
    expect(entry.canvas.width).toBe(16);
    expect(entry.ctx.fillRect).toHaveBeenCalledTimes(30);
    b.show(entry.canvas, true);
    expect(entry.ctx.fillRect).toHaveBeenCalledTimes(30);
    vi.stubGlobal("devicePixelRatio", 2);
    b.media.get("(resolution: 1dppx)")!.dispatchEvent(new Event("change"));
    expect([entry.canvas.width, entry.canvas.height]).toEqual([32, 32]);
    expect(entry.ctx.fillRect.mock.calls.slice(30)).toEqual(entry.ctx.fillRect.mock.calls.slice(0, 30));
    expect(b.raf).not.toHaveBeenCalled();
    Object.assign(motion, { matches: false });
    motion.dispatchEvent(new Event("change"));
    expect(b.raf).toHaveBeenCalledOnce();
  } finally {
    entry.unmount();
  }
});

it("减弱动效时，按钮禁用过渡结束后按最终字色重画同一帧", () => {
  const b = browser();
  const entry = mount(16);
  const button = document.createElement("button");
  document.body.append(button);
  button.append(entry.canvas);
  entry.canvas.style.color = "inherit";
  button.style.color = "rgb(64, 64, 64)";
  try {
    Object.assign(b.media.get("(prefers-reduced-motion: reduce)")!, { matches: true });
    b.show(entry.canvas, true);
    button.style.color = "rgb(115, 115, 115)";
    // happy-dom's TransitionEvent omits propertyName.
    button.dispatchEvent(Object.assign(new Event("transitionend", { bubbles: true }), { propertyName: "color" }));
    expect(entry.ctx.fillStyle).toBe("rgb(115, 115, 115)");
    expect(entry.ctx.fillRect.mock.calls.slice(30)).toEqual(entry.ctx.fillRect.mock.calls.slice(0, 30));
    expect(b.raf).not.toHaveBeenCalled();
  } finally {
    entry.unmount();
    button.remove();
  }
});
