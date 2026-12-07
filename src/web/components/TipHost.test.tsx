import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TipHost } from "./ui";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 全局提示：显示中或等待显示时，目标的 data-tip 变了（点一下按钮、文案随状态翻转），提示要跟着换，
 * 不能留着点击之前的旧文案——点击之后恰好是用户在看提示的时候。
 */

describe("TipHost · 目标的 data-tip 在提示期间变了", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let button: HTMLButtonElement;
  let other: HTMLButtonElement;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    button = document.createElement("button");
    button.setAttribute("data-tip", "隐藏未在工作的会话");
    other = document.createElement("button");
    other.setAttribute("data-tip", "别的按钮");
    document.body.append(button, other);
    act(() => root.render(<TipHost />));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    button.remove();
    other.remove();
    vi.useRealTimers();
  });

  const tip = (): string | null => document.querySelector(".tip")?.textContent ?? null;
  const over = (el: Element): void => {
    act(() => {
      el.dispatchEvent(new Event("pointerover", { bubbles: true }));
    });
  };
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  const retext = async (el: Element, text: string | null): Promise<void> => {
    await act(async () => {
      if (text === null) el.removeAttribute("data-tip");
      else el.setAttribute("data-tip", text);
      await vi.advanceTimersByTimeAsync(5);
    });
  };

  it("基线：悬停一会儿后显示目标当前的文案", async () => {
    over(button);
    expect(tip()).toBeNull();
    await wait(300);
    expect(tip()).toBe("隐藏未在工作的会话");
  });

  it("提示显示着，目标的文案变了：提示跟着换成新的", async () => {
    over(button);
    await wait(300);
    await retext(button, "显示全部会话（已隐藏 6 个）");
    expect(tip()).toBe("显示全部会话（已隐藏 6 个）");
  });

  it("点击的真实顺序：按下时提示收起、聚焦时又立刻打开（旧文案）、点击后状态翻转——最终显示新文案", async () => {
    over(button);
    await wait(300);
    // 真实浏览器里这是两个独立的任务（中间 React 已经渲染过），所以分两次 act，刚收起过的提示会立刻重新打开。
    act(() => {
      button.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(tip()).toBeNull();
    act(() => {
      button.dispatchEvent(new Event("focusin", { bubbles: true }));
    });
    expect(tip()).toBe("隐藏未在工作的会话");
    await retext(button, "显示全部会话（已隐藏 6 个）");
    expect(tip()).toBe("显示全部会话（已隐藏 6 个）");
  });

  it("还在等那 260ms 时文案就变了：打开时用的是新文案，不是悬停那一刻读到的", async () => {
    over(button);
    await wait(100);
    await retext(button, "显示全部会话");
    await wait(300);
    expect(tip()).toBe("显示全部会话");
  });

  it("文案被去掉了（目标不再有提示）：提示收起", async () => {
    over(button);
    await wait(300);
    await retext(button, null);
    expect(tip()).toBeNull();
  });

  it("换的是别的元素的文案：当前这条提示不受影响", async () => {
    over(button);
    await wait(300);
    await retext(other, "别的按钮（换了）");
    expect(tip()).toBe("隐藏未在工作的会话");
  });

  it("提示收起之后文案再变：不会凭空冒出一条提示", async () => {
    over(button);
    await wait(300);
    act(() => {
      button.dispatchEvent(new Event("pointerout", { bubbles: true }));
    });
    expect(tip()).toBeNull();
    await retext(button, "显示全部会话");
    await wait(400);
    expect(tip()).toBeNull();
  });
});

/*
 * 定位交给 lib/floating.ts（Floating UI）：提示框保持无箭头的直角框，放在触发元素上方（放不下翻到下方），间距 8px，
 * 距可见视口四边与所避开的固定栏至少 16px，宽不超过 min(340, 可用宽度)，高不超过可用高度；文案长到放不下时框内纵向滚动。
 * happy-dom 没有布局：.tip 的自然大小、触发元素与固定栏的矩形、窗口大小都由测试指定（.tip 的 max-width / max-height 与浏览器一样限制它的大小）。
 */
describe("TipHost · 定位与读长提示", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let button: HTMLButtonElement;
  let other: HTMLButtonElement;
  let rects: Map<Element, DOMRectInit>;
  const originalSize = { width: window.innerWidth, height: window.innerHeight };

  const setViewport = (width: number, height: number): void => {
    Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
    Object.defineProperty(window, "innerHeight", { value: height, configurable: true, writable: true });
  };
  /** 让 .tip 有固定的自然大小（受自己 style 里的 maxWidth / maxHeight 限制），其余元素的矩形由 rects 给出。 */
  const mockLayout = (tipSize: { width: number; height: number }): void => {
    const isTip = (el: Element): boolean => el.classList.contains("tip");
    const limited = (natural: number, limit: string): number => {
      const value = Number.parseFloat(limit);
      return Number.isFinite(value) ? Math.min(natural, value) : natural;
    };
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return isTip(this) ? limited(tipSize.width, this.style.maxWidth) : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return isTip(this) ? limited(tipSize.height, this.style.maxHeight) : 0;
    });
    // 可见高度（clientHeight）受限高约束，内容高度（scrollHeight）是自然高度：二者之差就是“需要滚动”。
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
      return isTip(this) ? limited(tipSize.height, this.style.maxHeight) : 0;
    });
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
      return isTip(this) ? tipSize.height : 0;
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return DOMRect.fromRect(rects.get(this) ?? { x: 0, y: 0, width: 0, height: 0 });
    });
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    setViewport(1000, 800);
    rects = new Map();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    button = document.createElement("button");
    button.setAttribute("data-tip", "提示文案");
    other = document.createElement("button");
    other.setAttribute("data-tip", "另一条提示");
    document.body.append(button, other);
    act(() => root.render(<TipHost />));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    button.remove();
    other.remove();
    document.body.querySelectorAll(".ws-head,.composer").forEach((bar) => bar.remove());
    vi.restoreAllMocks();
    vi.useRealTimers();
    setViewport(originalSize.width, originalSize.height);
  });

  const tipEl = (): HTMLElement | null => document.querySelector<HTMLElement>(".tip");
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  /** 悬停一个元素，等提示出现并让异步的定位落定。 */
  const hover = async (el: Element): Promise<void> => {
    act(() => {
      el.dispatchEvent(new Event("pointerover", { bubbles: true }));
    });
    await wait(300);
    await wait(0);
  };
  const pointerOut = (from: Element, to: Element | null): void => {
    act(() => {
      from.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: to }));
    });
  };
  const bar = (className: string, rect: DOMRectInit): void => {
    const el = document.createElement("div");
    el.className = className;
    document.body.append(el);
    rects.set(el, rect);
  };

  it("放在触发元素上方、水平居中、间距 8px；是没有任何子元素（箭头）的直角框，定位落定后才显示", async () => {
    mockLayout({ width: 200, height: 60 });
    rects.set(button, { x: 400, y: 300, width: 40, height: 24 });
    await hover(button);
    const tip = tipEl()!;
    expect(tip.style.left).toBe("320px");
    expect(tip.style.top).toBe(`${300 - 60 - 8}px`);
    expect(tip.hasAttribute("data-ready")).toBe(true);
    expect(tip.children).toHaveLength(0);
    expect(tip.hasAttribute("data-scroll")).toBe(false);
    expect(tip.style.maxHeight).toBe("");
  });

  it("上方放不下：翻到触发元素下方，间距同样 8px", async () => {
    mockLayout({ width: 200, height: 60 });
    rects.set(button, { x: 400, y: 20, width: 40, height: 24 });
    await hover(button);
    expect(tipEl()!.style.top).toBe(`${20 + 24 + 8}px`);
    expect(tipEl()!.style.left).toBe("320px");
  });

  it("贴着左右边缘：夹在距边 16px 的位置，不会出到视口外（也不会算出负数）", async () => {
    mockLayout({ width: 200, height: 60 });
    rects.set(button, { x: 0, y: 300, width: 20, height: 24 });
    rects.set(other, { x: 980, y: 300, width: 20, height: 24 });
    await hover(button);
    expect(tipEl()!.style.left).toBe("16px");
    await hover(other);
    expect(tipEl()!.style.left).toBe(`${1000 - 16 - 200}px`);
  });

  it("可用宽度不足 340：max-width 取可用宽度，提示框整体落在两侧 16px 之内", async () => {
    setViewport(300, 800);
    mockLayout({ width: 340, height: 60 });
    rects.set(button, { x: 100, y: 300, width: 40, height: 24 });
    await hover(button);
    const tip = tipEl()!;
    expect(tip.style.maxWidth).toBe(`${300 - 16 * 2}px`);
    expect(tip.style.left).toBe("16px");
  });

  it("文案比可用高度还高：限制 max-height（取上方可用高度），框内纵向滚动", async () => {
    mockLayout({ width: 340, height: 900 });
    rects.set(button, { x: 400, y: 400, width: 40, height: 24 });
    await hover(button);
    const tip = tipEl()!;
    // 触发元素上方可用：400 − 8（间距）− 16（边距）= 376，比下方（800 − 16 − 432 = 352）大。
    expect(tip.style.top).toBe("16px");
    expect(tip.style.maxHeight).toBe("376px");
    expect(tip.hasAttribute("data-scroll")).toBe(true);
  });

  it("避开固定栏：顶部页头（.ws-head）占着上面的位置时，放不下就翻到触发元素下方", async () => {
    mockLayout({ width: 200, height: 60 });
    bar("ws-head", { x: 0, y: 0, width: 1000, height: 60 });
    // 没有这条栏时提示放上方：y = 100 − 60 − 8 = 32（在 16px 边距之内）；有栏后上方只能用到 60 + 16。
    rects.set(button, { x: 400, y: 100, width: 40, height: 24 });
    await hover(button);
    expect(tipEl()!.style.top).toBe(`${100 + 24 + 8}px`);
  });

  it("触发元素被固定栏完全盖住：提示收起", async () => {
    mockLayout({ width: 200, height: 60 });
    bar("composer", { x: 0, y: 700, width: 1000, height: 100 });
    rects.set(button, { x: 400, y: 720, width: 40, height: 24 });
    await hover(button);
    expect(tipEl()).toBeNull();
  });

  describe("读长提示（可滚动）", () => {
    const openLong = async (): Promise<HTMLElement> => {
      mockLayout({ width: 340, height: 900 });
      rects.set(button, { x: 400, y: 400, width: 40, height: 24 });
      await hover(button);
      return tipEl()!;
    };

    it("鼠标从触发元素移到提示框上：不收起，一直读到末尾；离开提示框之后才收起", async () => {
      const tip = await openLong();
      expect(tip.hasAttribute("data-scroll")).toBe(true);
      pointerOut(button, tip);
      act(() => {
        tip.dispatchEvent(new Event("pointerover", { bubbles: true }));
      });
      await wait(2000);
      expect(tipEl()).toBe(tip);
      // 可滚动提示框内可以滚动并拖动滚动条。
      act(() => {
        tip.dispatchEvent(new Event("scroll"));
        tip.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      });
      expect(tipEl()).toBe(tip);
      pointerOut(tip, document.body);
      expect(tipEl()).toBeNull();
    });

    it("鼠标离开触发元素、去向别处：留一小段宽限（穿过 8px 间隙用），宽限内没落到提示框上就收起", async () => {
      const tip = await openLong();
      pointerOut(button, document.body);
      await wait(100);
      expect(tipEl()).toBe(tip);
      await wait(150);
      expect(tipEl()).toBeNull();
    });

    it("鼠标穿过空隙后落到提示框上：取消收起", async () => {
      const tip = await openLong();
      pointerOut(button, document.body);
      act(() => document.body.dispatchEvent(new Event("pointerover", { bubbles: true })));
      await wait(100);
      expect(tipEl()).toBe(tip);
      act(() => {
        tip.dispatchEvent(new Event("pointerover", { bubbles: true }));
      });
      await wait(500);
      expect(tipEl()).toBe(tip);
    });

    it("页面别处滚动且锚点仍可见：保留提示", async () => {
      const tip = await openLong();
      act(() => void document.dispatchEvent(new Event("scroll")));
      expect(tipEl()).toBe(tip);
    });
  });

  it("不需要滚动的短提示：鼠标一离开触发元素就收起，没有宽限", async () => {
    mockLayout({ width: 200, height: 60 });
    rects.set(button, { x: 400, y: 300, width: 40, height: 24 });
    await hover(button);
    pointerOut(button, document.body);
    expect(tipEl()).toBeNull();
  });

  it("键盘聚焦也触发：聚焦后显示并定位，失焦收起", async () => {
    mockLayout({ width: 200, height: 60 });
    rects.set(button, { x: 400, y: 300, width: 40, height: 24 });
    act(() => {
      button.dispatchEvent(new Event("focusin", { bubbles: true }));
    });
    await wait(300);
    await wait(0);
    expect(tipEl()!.style.top).toBe(`${300 - 60 - 8}px`);
    act(() => {
      button.dispatchEvent(new Event("focusout", { bubbles: true }));
    });
    expect(tipEl()).toBeNull();
  });

  it("换了触发元素：同一个提示框重新定位到新目标上", async () => {
    mockLayout({ width: 200, height: 60 });
    rects.set(button, { x: 400, y: 300, width: 40, height: 24 });
    rects.set(other, { x: 100, y: 500, width: 40, height: 24 });
    await hover(button);
    expect(tipEl()!.style.top).toBe(`${300 - 60 - 8}px`);
    await hover(other);
    expect(tipEl()!.textContent).toBe("另一条提示");
    expect(tipEl()!.style.top).toBe(`${500 - 60 - 8}px`);
    expect(tipEl()!.style.left).toBe(`${120 - 100}px`);
  });
});

describe("TipHost · 样式（读 CSS 文本；真实的位置与动效在浏览器里量）", () => {
  const css = readFileSync("src/web/styles/controls.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const body = (selector: string): string => {
    const escaped = selector.replace(/[[\].()*]/g, "\\$&");
    const found = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))?.[1];
    // 找不到规则时不能悄悄通过。
    expect(found, `controls.css 里缺少 ${selector} 规则`).toBeDefined();
    return found!;
  };

  it("提示框：直角、无箭头；起点在 (0, 0)，位置由脚本写；长文案框内纵向滚动，滚动时才接收指针", () => {
    const tip = body(".tip");
    expect(tip).toMatch(/position:\s*fixed/);
    expect(tip).toMatch(/left:\s*0/);
    expect(tip).toMatch(/top:\s*0/);
    expect(tip).toMatch(/z-index:\s*var\(--z-tip\)/);
    expect(tip).toMatch(/max-width:\s*340px/);
    expect(tip).toMatch(/overflow-y:\s*auto/);
    expect(tip).toMatch(/overscroll-behavior:\s*contain/);
    expect(tip).toMatch(/pointer-events:\s*none/);
    expect(tip).not.toMatch(/radius/);
    expect(body(".tip[data-scroll]")).toMatch(/pointer-events:\s*auto/);
    expect(css).not.toMatch(/\.tip::(?:before|after)/);
  });

  it("通用菜单：起点在 (0, 0)、内部可滚动、两侧各留 16px；淡出（data-leaving）写在 data-ready 之后", () => {
    const menu = body(".menu");
    expect(menu).toMatch(/left:\s*0/);
    expect(menu).toMatch(/top:\s*0/);
    expect(menu).toMatch(/overflow-y:\s*auto/);
    expect(menu).toMatch(/max-width:\s*min\(320px,\s*calc\(100vw - 32px\)\)/);
    expect(body(".menu[data-leaving]")).toMatch(/opacity:\s*0/);
    expect(body(".menu[data-leaving]")).toMatch(/pointer-events:\s*none/);
    expect(css.indexOf(".menu[data-leaving]")).toBeGreaterThan(css.indexOf(".menu[data-ready]"));
  });
});
