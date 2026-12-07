import { readFileSync } from "node:fs";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FLIGHT_MS, SegmentedMark } from "./SegmentedMark";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 分段控件里选中格下面的滑块。测试里没有布局引擎，也没有过渡，所以：
 * - 格的位置与大小由测试用一张表控制（offsetLeft / offsetTop / offsetWidth / offsetHeight），换选中、改文案变宽都是改这张表再重新渲染（或触发 ResizeObserver）；
 * - “过渡”只能观察到它的前提：滑块在被允许开始过渡的那一刻（样式结算，即读它的 offsetWidth）停在哪里、过渡开关是否关着，
 *   以及之后停在哪里、过渡开关是否打开。浏览器里实际的过渡与逐帧位置由真实 Chrome 里的采样验证，不在这里。
 */

const PAD = 2;
const GAP = 2;
const HEIGHT = 28;

function Group({ value, labels }: { value: number; labels: string[] }): ReactNode {
  return (
    <div className="segmented" role="radiogroup" aria-label="测试">
      <SegmentedMark />
      {labels.map((label, index) => (
        <button
          key={index}
          type="button"
          role="radio"
          aria-checked={value === index}
          tabIndex={value === index ? 0 : -1}
          data-active={value === index ? "" : undefined}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

const A_B = ["A", "B"];

describe("SegmentedMark · 分段控件的选中滑块", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let unmounted: boolean;
  let widths: number[];
  let reduced: boolean;
  let now: number;
  let settled: Array<{ left: number; glide: boolean }>;
  let observers: Array<{ callback: ResizeObserverCallback; observed: Set<Element>; boxes: Array<ResizeObserverBoxOptions | undefined>; disconnected: boolean }>;

  const radioIndex = (el: HTMLElement): number => (el.getAttribute("role") === "radio" ? [...(el.parentElement?.querySelectorAll('[role="radio"]') ?? [])].indexOf(el) : -1);
  const leftOf = (index: number): number => PAD + widths.slice(0, index).reduce((sum, width) => sum + width + GAP, 0);

  beforeEach(() => {
    unmounted = false;
    widths = [84, 84];
    reduced = false;
    now = 10_000;
    settled = [];
    observers = [];
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: reduced && query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
      onchange: null,
    }));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private readonly state: (typeof observers)[number];
        constructor(callback: ResizeObserverCallback) {
          this.state = { callback, observed: new Set(), boxes: [], disconnected: false };
          observers.push(this.state);
        }
        observe(el: Element, options?: ResizeObserverOptions): void {
          this.state.observed.add(el);
          this.state.boxes.push(options?.box);
        }
        unobserve(el: Element): void {
          this.state.observed.delete(el);
        }
        disconnect(): void {
          this.state.disconnected = true;
          this.state.observed.clear();
        }
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
      const index = radioIndex(this);
      return index < 0 ? 0 : leftOf(index);
    });
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return radioIndex(this) < 0 ? 0 : PAD;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return radioIndex(this) < 0 ? 0 : HEIGHT;
    });
    // 浏览器读 offsetWidth 会结算样式：此刻的位置就是后面的变化“过渡的起点”，此刻过渡开关是否关着决定那次变化是不是过渡。
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("segmented-mark")) {
        settled.push({ left: Number.parseFloat(this.style.left || "0"), glide: this.hasAttribute("data-glide") });
        return 0;
      }
      const index = radioIndex(this);
      return index < 0 ? 0 : (widths[index] ?? 0);
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    if (!unmounted) act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const render = (value: number, labels: string[] = A_B): void => void act(() => root.render(<Group value={value} labels={labels} />));
  /** 浏览器在布局变了之后（字体到位、窗口缩放）会通知 ResizeObserver。 */
  const resize = (): void =>
    void act(() => {
      for (const observer of observers) observer.callback([], {} as ResizeObserver);
    });

  const mark = (): HTMLElement => host.querySelector<HTMLElement>(".segmented-mark")!;
  const radios = (): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const laid = (): { left: number; top: number; width: number; height: number } => ({
    left: Number.parseFloat(mark().style.left),
    top: Number.parseFloat(mark().style.top),
    width: Number.parseFloat(mark().style.width),
    height: Number.parseFloat(mark().style.height),
  });
  const shown = (): boolean => mark().hasAttribute("data-show");
  const gliding = (): boolean => mark().hasAttribute("data-glide");
  /** 第 index 格此刻应当被盖住的位置与大小。 */
  const cell = (index: number): { left: number; top: number; width: number; height: number } => ({ left: leftOf(index), top: PAD, width: widths[index] ?? 0, height: HEIGHT });

  describe("静止：与选中格重合，没有过渡", () => {
    it("首次渲染：滑块直接贴着选中格（位置与大小取自格），过渡关着，也没有结算过什么起点", () => {
      render(0);
      expect(shown()).toBe(true);
      expect(laid()).toEqual(cell(0));
      expect(laid()).toEqual({ left: 2, top: 2, width: 84, height: 28 });
      expect(gliding()).toBe(false);
      expect(settled).toEqual([]);
    });

    it("首次渲染时选中的就是第二格：直接落在第二格上，不从第一格或左上角飞来", () => {
      render(1);
      expect(laid()).toEqual(cell(1));
      expect(laid().left).toBe(88);
      expect(gliding()).toBe(false);
      expect(settled).toEqual([]);
    });

    it("滑块是装饰：对读屏隐藏、不是按钮、不在 Tab 顺序里，是分段控件的第一个子元素；单选的语义仍在各格本身上", () => {
      render(0);
      const block = mark();
      expect(host.querySelectorAll(".segmented-mark")).toHaveLength(1);
      expect(block.tagName).toBe("SPAN");
      expect(block.getAttribute("aria-hidden")).toBe("true");
      expect(block.hasAttribute("tabindex")).toBe(false);
      expect(block.parentElement?.getAttribute("role")).toBe("radiogroup");
      expect(block.parentElement?.firstElementChild).toBe(block);
      // 组里的按钮只有两个单选格：滑块不算一项
      expect(host.querySelectorAll("button")).toHaveLength(2);
      expect(radios().map((radio) => radio.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    });

    it("重新渲染但选中没换、格也没动：什么也不做（正在走的过渡不被打断）", () => {
      render(0);
      render(1);
      settled.length = 0;
      expect(gliding()).toBe(true);
      render(1);
      render(1);
      expect(gliding()).toBe(true);
      expect(settled).toEqual([]);
      expect(laid()).toEqual(cell(1));
    });
  });

  describe("用户切换选中：滑过去", () => {
    it("换一格：先在旧格上结算起点（此刻过渡还关着），再打开过渡、写新格的位置与大小", () => {
      render(0);
      render(1);
      expect(settled).toEqual([{ left: 2, glide: false }]);
      expect(laid()).toEqual(cell(1));
      expect(gliding()).toBe(true);
    });

    it("格宽不同时位置与宽度一起换，起点是旧格的位置", () => {
      widths = [84, 120];
      render(0);
      render(1);
      expect(settled).toEqual([{ left: 2, glide: false }]);
      expect(laid()).toEqual({ left: 88, top: 2, width: 120, height: 28 });
      expect(gliding()).toBe(true);
    });

    it("点击的当下 aria-checked 与 data-active 就换到新格，不等动画走完", () => {
      render(0);
      render(1);
      expect(radios().map((radio) => radio.getAttribute("aria-checked"))).toEqual(["false", "true"]);
      expect(radios().map((radio) => radio.hasAttribute("data-active"))).toEqual([false, true]);
      expect(radios().map((radio) => radio.tabIndex)).toEqual([-1, 0]);
    });

    it("滑动途中点回去：过渡一直开着，终点改回第一格（由浏览器从滑块此刻的位置接着走）", () => {
      render(0);
      render(1);
      render(0);
      expect(settled).toEqual([
        { left: 2, glide: false },
        { left: 88, glide: true },
      ]);
      expect(laid()).toEqual(cell(0));
      expect(gliding()).toBe(true);
    });

    it("减弱动效：换选中也直接到位，不打开过渡，也没有结算起点", () => {
      reduced = true;
      render(0);
      render(1);
      expect(gliding()).toBe(false);
      expect(laid()).toEqual(cell(1));
      expect(settled).toEqual([]);
    });
  });

  describe("选中没换、只是格变了（换语言让按钮文案变宽、字体到位、窗口缩放）：直接贴合，不慢慢追", () => {
    const EN = ["Limit", "No limit"];

    it("选中的是第一格、它变宽了：过渡关着，宽度立即是新的，也不结算起点", () => {
      render(0);
      widths = [100, 120];
      render(0, EN);
      expect(laid()).toEqual({ left: 2, top: 2, width: 100, height: 28 });
      expect(gliding()).toBe(false);
      expect(settled).toEqual([]);
    });

    it("选中的是第二格、前一格变宽把它推开了：位置与宽度立即是新的", () => {
      render(1);
      widths = [100, 120];
      render(1, EN);
      expect(laid()).toEqual({ left: 104, top: 2, width: 120, height: 28 });
      expect(gliding()).toBe(false);
      expect(settled).toEqual([]);
    });

    it("一次滑动已经落定（FLIGHT_MS 之后）、按钮才变宽：过渡随即关掉，直接贴合，不是又滑一遍", () => {
      render(0);
      render(1);
      expect(gliding()).toBe(true);
      now += FLIGHT_MS + 1;
      widths = [100, 120];
      render(1, EN);
      expect(gliding()).toBe(false);
      expect(laid()).toEqual({ left: 104, top: 2, width: 120, height: 28 });
    });

    it("一次滑动刚开始不久（FLIGHT_MS 之内）、按钮又变了：过渡接着走向新终点，不把滑了一半的动画斩断", () => {
      render(0);
      render(1);
      now += FLIGHT_MS - 100;
      widths = [100, 120];
      render(1, EN);
      expect(gliding()).toBe(true);
      expect(laid()).toEqual({ left: 104, top: 2, width: 120, height: 28 });
    });

    it("真实浏览器里过渡一走完（transitionend）当场收起 data-glide；此后即使未满 FLIGHT_MS，按钮变宽也直接贴合而不慢速追赶", () => {
      render(0);
      render(1);
      expect(gliding()).toBe(true);
      // 无关属性的 transitionend 或 transitioncancel 不收起滑块的过渡。
      act(() => {
        mark().dispatchEvent(Object.assign(new Event("transitionend"), { propertyName: "color" }));
        mark().dispatchEvent(Object.assign(new Event("transitioncancel"), { propertyName: "left" }));
      });
      expect(gliding()).toBe(true);

      act(() => {
        mark().dispatchEvent(Object.assign(new Event("transitionend"), { propertyName: "left" }));
      });
      expect(gliding()).toBe(false);
      now += 20;
      widths = [100, 120];
      render(1, EN);
      expect(gliding()).toBe(false);
      expect(laid()).toEqual({ left: 104, top: 2, width: 120, height: 28 });
    });

    it("没有重新渲染、只有布局变了：ResizeObserver 通知之后直接贴合新位置", () => {
      render(1);
      widths = [100, 84];
      resize();
      expect(laid()).toEqual({ left: 104, top: 2, width: 84, height: 28 });
      expect(gliding()).toBe(false);
      expect(settled).toEqual([]);
    });

    it("ResizeObserver 通知了但选中格的位置与大小没变（例如别的格内部变了）：不动它", () => {
      render(0);
      render(1);
      render(0);
      settled.length = 0;
      widths = [84, 120];
      resize();
      expect(laid()).toEqual(cell(0));
      expect(gliding()).toBe(true);
      expect(settled).toEqual([]);
    });
  });

  describe("盯着布局：ResizeObserver", () => {
    it("盯分段控件本身与每一格，量边框盒；卸载时断开", () => {
      render(0);
      expect(observers).toHaveLength(1);
      const [observer] = observers;
      expect(observer?.observed.size).toBe(3);
      expect(observer?.observed.has(host.querySelector(".segmented")!)).toBe(true);
      for (const radio of radios()) expect(observer?.observed.has(radio)).toBe(true);
      expect(observer?.boxes.every((box) => box === "border-box")).toBe(true);
      act(() => root.unmount());
      unmounted = true;
      expect(observer?.disconnected).toBe(true);
    });

    it("格增减之后跟着重新盯：新来的格被盯上，走了的不再盯", () => {
      render(0);
      render(0, ["A", "B", "C"]);
      const [observer] = observers;
      expect(observer?.observed.size).toBe(4);
      render(0, ["A"]);
      expect(observer?.observed.size).toBe(2);
    });
  });

  describe("没有可贴的格", () => {
    it("没有选中的格：滑块不显示；之后有了选中，直接出现在位置上，不带过渡", () => {
      render(-1);
      expect(shown()).toBe(false);
      render(1);
      expect(shown()).toBe(true);
      expect(laid()).toEqual(cell(1));
      expect(gliding()).toBe(false);
      expect(settled).toEqual([]);
    });

    it("选中被取消：滑块收起，过渡也一并关掉", () => {
      render(0);
      render(1);
      expect(gliding()).toBe(true);
      render(-1);
      expect(shown()).toBe(false);
      expect(gliding()).toBe(false);
    });

    it("控件量出来没有大小（不可见）：滑块不显示；等有了大小再落位，期间换过选中也不滑", () => {
      widths = [0, 0];
      render(0);
      expect(shown()).toBe(false);
      render(1);
      expect(shown()).toBe(false);
      widths = [84, 84];
      resize();
      expect(shown()).toBe(true);
      expect(laid()).toEqual(cell(1));
      expect(gliding()).toBe(false);
      expect(settled).toEqual([]);
    });
  });

  describe("样式（读 CSS 文本；真实的位置与动效在浏览器里量）", () => {
    const strip = (file: string): string => readFileSync(`src/web/styles/${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const body = (css: string, selector: string): string => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[[\].()]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
    // 找不到规则时不能悄悄通过：每一条被检查的规则都必须存在。
    const rule = (css: string, selector: string): string => {
      const found = body(css, selector);
      expect(found, selector).not.toBe("");
      return found;
    };
    const controls = strip("controls.css");
    const editorial = strip("editorial.css");
    const overlays = strip("overlays.css");

    it("分段控件是滑块的定位容器；按钮也是定位元素，排在滑块之后，所以文字与焦点环盖在滑块上面", () => {
      expect(rule(controls, ".segmented")).toMatch(/position:\s*relative/);
      expect(rule(controls, ".segmented button")).toMatch(/position:\s*relative/);
    });

    it("滑块：绝对定位、不接鼠标、没有选中格时不显示；没有圆角", () => {
      const block = rule(controls, ".segmented-mark");
      expect(block).toMatch(/position:\s*absolute/);
      expect(block).toMatch(/pointer-events:\s*none/);
      expect(block).toMatch(/display:\s*none/);
      expect(rule(controls, ".segmented-mark[data-show]")).toMatch(/display:\s*block/);
      expect(controls).not.toMatch(/radius/);
    });

    it("选中的按钮自己不再画底：底是它下面的滑块（基础、editorial 与设置窗口三层都一样）", () => {
      expect(rule(controls, ".segmented button[data-active]")).not.toMatch(/background|box-shadow/);
      expect(rule(editorial, ".segmented button[data-active]")).not.toMatch(/background|box-shadow/);
      expect(rule(overlays, ".settings .setting-control button[data-active]")).toMatch(/background:\s*transparent/);
      expect(rule(overlays, ".settings .setting-control button[data-active]")).not.toMatch(/var\(--fill\)/);
    });

    it("过渡只在 data-glide 时有：位置与宽度（及高度、顶边）同一个 --dur、同一条 --ease-out，不用 transform，不过冲", () => {
      expect(body(controls, ".segmented-mark")).not.toMatch(/transition/);
      const glide = rule(controls, ".segmented-mark[data-glide]");
      for (const property of ["left", "top", "width", "height"]) expect(glide).toContain(`${property} var(--dur) var(--ease-out)`);
      expect(glide).not.toMatch(/transform|cubic-bezier|spring/);
    });

    it("减弱动效：滑块直接到位，过渡关掉（tokens.css 只把 --dur 压到 1ms，这里是真的关）", () => {
      expect(controls).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.segmented-mark\[data-glide\] \{\s*transition:\s*none;\s*\}\s*\}/);
    });

    it("设置窗口里：滑块是实心墨色块（--fill）、无阴影；文字色与滑块同一个 --dur 与缓动过渡", () => {
      const block = rule(overlays, ".settings .setting-control .segmented-mark");
      expect(block).toMatch(/background:\s*var\(--fill\)/);
      expect(block).toMatch(/box-shadow:\s*none/);
      expect(rule(overlays, ".settings .setting-control button")).toMatch(/transition:[^;]*color var\(--dur\) var\(--ease-out\)/);
      const active = rule(overlays, ".settings .setting-control button[data-active]");
      expect(active).toMatch(/color:\s*var\(--ink\)/);
      expect(active).toMatch(/font-weight:\s*480/);
    });

    it("editorial 的浅色主题：滑块是白块，选中的字仍是 --text", () => {
      expect(rule(editorial, ".segmented-mark")).toMatch(/background:\s*#fff/);
      expect(rule(editorial, ".segmented button[data-active]")).toMatch(/color:\s*var\(--text\)/);
    });

    it("聚焦环：设置窗口里的分段控件按钮仍向内画（滑块在下面，盖不住它），选中格压在深底上时用不透明朱砂保证对比度，锁定态半透明且未选中字退回 --text-4", () => {
      expect(rule(overlays, ".settings .setting-control button:focus-visible")).toMatch(/outline-offset:\s*-2px/);
      expect(rule(overlays, ".settings .setting-control button[data-active]:focus-visible")).toMatch(/outline-color:\s*var\(--teal\)/);
      expect(rule(overlays, '.settings .setting-control[aria-disabled="true"]')).toMatch(/opacity:\s*0\.5/);
      expect(rule(overlays, ".settings .setting-control button:disabled:not([data-active])")).toMatch(/color:\s*var\(--text-4\)/);
    });

    it("兜底飞行窗口 FLIGHT_MS 严格大于 tokens.css 的 --dur，避免动画尚未结束就被判成已落定", () => {
      const tokens = strip("tokens.css");
      const durMatch = tokens.match(/--dur:\s*(\d+(?:\.\d+)?)(ms|s)\s*;/);
      expect(durMatch).not.toBeNull();
      const durMs = Number(durMatch![1]) * (durMatch![2] === "s" ? 1000 : 1);
      expect(FLIGHT_MS).toBeGreaterThan(durMs);
    });
  });
});
