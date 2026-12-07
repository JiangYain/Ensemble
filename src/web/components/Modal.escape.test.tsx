import { readFileSync } from "node:fs";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Modal, ModalScroll } from "./Modal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EXIT_MS = 160;

describe("Modal：焦点丢到 body 上之后的 Esc 兜底，与退出样式", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
    onClose.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const BUTTONS = (
    <>
      <button id="first" type="button">甲</button>
      <button id="second" type="button">乙</button>
    </>
  );
  const render = (modals: ReactNode): void => void act(() => root.render(modals));
  const show = (open: boolean): void =>
    render(
      <Modal open={open} onClose={onClose} label="测试">
        {BUTTONS}
      </Modal>,
    );
  const wait = (ms: number): void => void act(() => void vi.advanceTimersByTime(ms));
  const active = (): Element | null => document.activeElement;
  /** 真实 Chrome 里，刚按过的按钮随即被禁用或移除，焦点就回到 body。 */
  const lose = (): void => void act(() => (active() as HTMLElement).blur());
  const key = (name: string, init: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
    act(() => void active()!.dispatchEvent(event));
    return event;
  };

  describe("焦点丢到 body 上（面板收不到按键）", () => {
    it("Esc 仍能关掉对话框，且只关一次", () => {
      show(true);
      lose();
      expect(active()).toBe(document.body);
      const event = key("Escape");
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
      key("Escape", { isComposing: true });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("焦点在面板里时仍只关一次（面板自己处理了，兜底不重复）", () => {
      show(true);
      key("Escape");
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("别处已经处理过的 Esc（比如菜单先收起）不再兜底关对话框", () => {
      show(true);
      lose();
      const handled = (event: Event): void => event.preventDefault();
      document.body.addEventListener("keydown", handled);
      try {
        key("Escape");
        expect(onClose).not.toHaveBeenCalled();
      } finally {
        document.body.removeEventListener("keydown", handled);
      }
    });

    it("关闭之后（含退出动画期间）不再响应；重新打开又恢复", () => {
      show(true);
      show(false);
      lose();
      key("Escape");
      wait(EXIT_MS + 1);
      key("Escape");
      expect(onClose).not.toHaveBeenCalled();
      show(true);
      lose();
      key("Escape");
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("层叠的对话框：只关最上面（后打开）的那个，它收起之后才轮到下面那个", () => {
      const closeBottom = vi.fn();
      const closeTop = vi.fn();
      const stack = (top: boolean): void =>
        render(
          <>
            <Modal open onClose={closeBottom} label="下层">{BUTTONS}</Modal>
            <Modal open={top} onClose={closeTop} label="上层"><button type="button">上层按钮</button></Modal>
          </>,
        );
      stack(false);
      stack(true);
      lose();
      key("Escape");
      expect(closeTop).toHaveBeenCalledTimes(1);
      expect(closeBottom).not.toHaveBeenCalled();
      stack(false);
      lose();
      key("Escape");
      expect(closeTop).toHaveBeenCalledTimes(1);
      expect(closeBottom).toHaveBeenCalledTimes(1);
    });
  });

  it("退出样式用关键帧：入场 animation 结束后停在终值，同一次样式更新里改成 transition 不会起算（真实 Chrome 里面板一帧消失），不能退回 animation: none + transition", () => {
    const css = readFileSync("src/web/styles/overlays.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (selector: string) => css.match(new RegExp(`${selector.replace(/[[\].]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
    const panelExit = rule(".overlay[data-closing] .overlay-panel");
    const backdropExit = rule(".overlay[data-closing] .overlay-backdrop");
    expect(panelExit).toMatch(/animation:\s*dialog-out\s+0\.16s[^;]*\bboth\b/);
    expect(backdropExit).toMatch(/animation:\s*backdrop-out\s+0\.16s[^;]*\bboth\b/);
    expect(panelExit + backdropExit).not.toMatch(/animation:\s*none|transition/);
    expect(css).toMatch(/@keyframes dialog-out\s*\{\s*to\s*\{[^}]*opacity:\s*0/);
    expect(css).toMatch(/@keyframes backdrop-out\s*\{\s*to\s*\{[^}]*opacity:\s*0/);
  });
});

describe("Modal：外壳在可见窗口里的边界、动态背景 inert、固定头尾与可收缩的滚动正文", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();

  beforeEach(() => {
    onClose.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    Reflect.deleteProperty(window, "visualViewport");
    // 原样还回去：happy-dom 的 clientHeight 等是 HTMLElement 自带的访问器，直接删掉会把它们一并带走。
    for (const [name, original] of stubbed.splice(0).reverse()) {
      if (original) Object.defineProperty(HTMLElement.prototype, name, original);
      else Reflect.deleteProperty(HTMLElement.prototype, name);
    }
    vi.restoreAllMocks();
  });

  /** 给 HTMLElement 原型上的数值访问器打桩（happy-dom 没有布局）；afterEach 还原。 */
  const stubbed: Array<[string, PropertyDescriptor | undefined]> = [];
  const stubGetter = (name: string, get: (this: HTMLElement) => number): void => {
    stubbed.push([name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)]);
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get });
  };

  const renderModal = (open: boolean, body: ReactNode = <button type="button">里面</button>): void =>
    void act(() =>
      root.render(
        <Modal open={open} onClose={onClose} label="测试">
          {body}
        </Modal>,
      ),
    );
  /** 让 MutationObserver 的微任务跑完。 */
  const flush = async (): Promise<void> => void (await act(async () => void (await Promise.resolve())));
  const overlay = (): HTMLElement => document.querySelector<HTMLElement>(".overlay")!;

  describe("样式：四边至少 16px，高度以可见视口为界", () => {
    const css = readFileSync("src/web/styles/overlays.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const body = (selector: string): string => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[[\].()>:]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

    it("遮罩铺满窗口，四边内边距 = max(16px, 安全区) + 被软键盘 / 缩放遮住的像素（--vv-*）；是名为 overlay 的尺寸容器，100cqh 即面板可用高度", () => {
      const rule = body(".overlay");
      expect(rule).toMatch(/--overlay-edge:\s*16px;/);
      expect(rule).toMatch(/position:\s*fixed;\s*inset:\s*0;/);
      for (const side of ["top", "right", "bottom", "left"]) {
        expect(rule, side).toMatch(new RegExp(`max\\(var\\(--overlay-edge\\),\\s*env\\(safe-area-inset-${side},\\s*0px\\)\\)\\s*\\+\\s*var\\(--vv-${side},\\s*0px\\)`));
      }
      expect(rule).toMatch(/container:\s*overlay\s*\/\s*size;/);
    });

    it("窄屏不再把边距收成 12px：没有任何针对 .overlay 的 padding 覆盖，面板最大高度是遮罩内容盒的 100%（= 可见高度 − 32px）", () => {
      expect(css).not.toMatch(/\.overlay\s*\{\s*padding:\s*12px/);
      expect(css).not.toMatch(/@media[^{]*\{\s*\.overlay\s*\{/);
      expect(body(".overlay-panel")).toMatch(/max-height:\s*100%;/);
    });

    it("固定头 / 可收缩的滚动正文 / 固定尾：正文 flex 1 1 auto + min-height: 0 + overflow-y: auto，头尾不被压成 0；线是 sticky 伪元素，滚过边缘才显示", () => {
      expect(body(".modal-frame")).toMatch(/flex-direction:\s*column;[^}]*min-height:\s*0;/);
      const scroll = body(".modal-scroll");
      expect(scroll).toMatch(/flex:\s*1 1 auto;/);
      expect(scroll).toMatch(/min-height:\s*0;/);
      expect(scroll).toMatch(/overflow-y:\s*auto;/);
      expect(body(".modal-foot")).toMatch(/flex:\s*none;/);
      expect(body(".modal-head")).toMatch(/min-height:\s*0;/);
      const lines = css.match(/\.modal-scroll::before,\s*\.modal-scroll::after\s*\{([^}]*)\}/)?.[1] ?? "";
      expect(lines).toMatch(/position:\s*sticky;/);
      expect(lines).toMatch(/height:\s*1px;/);
      expect(lines).toMatch(/opacity:\s*0;/);
      expect(css).toMatch(/\.modal-scroll\[data-edge-top\]::before,\s*\.modal-scroll\[data-edge-bottom\]::after\s*\{\s*opacity:\s*1;/);
    });
  });

  describe("可见视口（软键盘、缩放）", () => {
    const stubViewport = (init: { offsetTop?: number; offsetLeft?: number; width: number; height: number }): EventTarget & { height: number } => {
      const viewport = Object.assign(new EventTarget(), { offsetTop: 0, offsetLeft: 0, ...init });
      Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
      return viewport;
    };

    it("没有 visualViewport（旧浏览器、测试环境）时四边全是 0px：面板只留 16px 的安全边距", () => {
      renderModal(true);
      for (const side of ["top", "right", "bottom", "left"]) expect(overlay().style.getPropertyValue(`--vv-${side}`), side).toBe("0px");
    });

    it("被遮住的四边写成 .overlay 上的 --vv-*（可见视口之外的像素数），可见视口变化时跟着更新", () => {
      const viewport = stubViewport({ width: window.innerWidth - 100, height: window.innerHeight - 300 });
      renderModal(true);
      expect(overlay().style.getPropertyValue("--vv-top")).toBe("0px");
      expect(overlay().style.getPropertyValue("--vv-left")).toBe("0px");
      expect(overlay().style.getPropertyValue("--vv-right")).toBe("100px");
      expect(overlay().style.getPropertyValue("--vv-bottom")).toBe("300px");

      viewport.height = window.innerHeight - 400; // 软键盘又高了 100
      act(() => void viewport.dispatchEvent(new Event("resize")));
      expect(overlay().style.getPropertyValue("--vv-bottom")).toBe("400px");
    });
  });

  describe("初始聚焦不滚动", () => {
    it("聚焦默认元素用 preventScroll：面板自己不滚，聚焦底部的按钮不会把前面的内容顶出可见区", () => {
      const focus = vi.spyOn(HTMLElement.prototype, "focus");
      renderModal(true);
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    });
  });

  describe("背景 inert 跟着新挂载的区域（窗口跨断点时才出现的侧栏等）", () => {
    it("对话框打开之后才挂上的 data-modal-inert 区域（含整块挂入时里面嵌套的）立即 inert，关闭后全部恢复", async () => {
      renderModal(true);
      const late = document.createElement("aside");
      late.setAttribute("data-modal-inert", "");
      late.innerHTML = '<button type="button">背景</button>';
      const wrapper = document.createElement("div");
      wrapper.innerHTML = '<section id="nested" data-modal-inert></section><p id="plain">不是背景区域</p>';
      document.body.append(late, wrapper);
      await flush();
      expect(late.inert).toBe(true);
      expect(wrapper.querySelector<HTMLElement>("#nested")!.inert).toBe(true);
      expect(wrapper.querySelector<HTMLElement>("#plain")!.inert).toBe(false);

      renderModal(false);
      expect(late.inert).toBe(false);
      expect(wrapper.querySelector<HTMLElement>("#nested")!.inert).toBe(false);
    });

    it("标记后加上或去掉：加上标记的区域跟着 inert，去掉标记的区域不留着 inert", async () => {
      renderModal(true);
      const region = document.createElement("div");
      document.body.append(region);
      await flush();
      expect(region.inert).toBe(false);
      region.setAttribute("data-modal-inert", "");
      await flush();
      expect(region.inert).toBe(true);
      region.removeAttribute("data-modal-inert");
      await flush();
      expect(region.inert).toBe(false);
    });

    it("遮罩自己、门户到 body 的活动菜单从不被锁死（即使标记错位落在它们上面）", async () => {
      renderModal(true);
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      menu.setAttribute("data-modal-inert", "");
      const popup = document.createElement("div");
      popup.setAttribute("data-menu-popup", "");
      popup.setAttribute("data-modal-inert", "");
      overlay().setAttribute("data-modal-inert", "");
      document.body.append(menu, popup);
      await flush();
      expect(menu.inert).toBe(false);
      expect(popup.inert).toBe(false);
      expect(overlay().inert).toBe(false);
    });

    it("没有打开的对话框时不监听：之后挂上的标记区域不会被锁", async () => {
      renderModal(true);
      renderModal(false);
      const late = document.createElement("div");
      late.setAttribute("data-modal-inert", "");
      document.body.append(late);
      await flush();
      expect(late.inert).toBe(false);
    });
  });

  describe("ModalScroll：滚动正文的上 / 下沿状态", () => {
    /** 内容 400、可见 200：happy-dom 没有布局，用样式类认出滚动区。 */
    const stubLayout = (): void => {
      stubGetter("scrollHeight", function () { return this.classList.contains("modal-scroll") ? 400 : 0; });
      stubGetter("clientHeight", function () { return this.classList.contains("modal-scroll") ? 200 : 0; });
    };
    const scroller = (): HTMLElement => document.querySelector<HTMLElement>(".modal-scroll")!;
    const scrollTo = (top: number): void => {
      scroller().scrollTop = top;
      act(() => void scroller().dispatchEvent(new Event("scroll")));
    };

    it("在顶上：下面还有内容（data-edge-bottom），没有 data-edge-top；滚到中间两条线都在；滚到底只剩上沿的线", () => {
      stubLayout();
      renderModal(true, (
        <div className="modal-frame">
          <ModalScroll className="long">很长的说明</ModalScroll>
        </div>
      ));
      expect(scroller().className).toBe("modal-scroll long");
      expect(scroller().hasAttribute("data-edge-top")).toBe(false);
      expect(scroller().hasAttribute("data-edge-bottom")).toBe(true);
      scrollTo(60);
      expect(scroller().hasAttribute("data-edge-top")).toBe(true);
      expect(scroller().hasAttribute("data-edge-bottom")).toBe(true);
      scrollTo(200);
      expect(scroller().hasAttribute("data-edge-top")).toBe(true);
      expect(scroller().hasAttribute("data-edge-bottom")).toBe(false);
      scrollTo(0);
      expect(scroller().hasAttribute("data-edge-top")).toBe(false);
      expect(scroller().hasAttribute("data-edge-bottom")).toBe(true);
    });

    it("内容放得下时一条线都没有；正文包在 .modal-scroll-inner 里（尺寸变化由它观察）", () => {
      renderModal(true, <ModalScroll>短说明</ModalScroll>);
      expect(scroller().hasAttribute("data-edge-top")).toBe(false);
      expect(scroller().hasAttribute("data-edge-bottom")).toBe(false);
      expect(scroller().firstElementChild?.className).toBe("modal-scroll-inner");
      expect(scroller().textContent).toBe("短说明");
    });
  });
});
