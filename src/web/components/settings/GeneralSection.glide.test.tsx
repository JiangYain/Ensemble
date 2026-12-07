import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SetConcurrencyResponse } from "@shared/protocol";
import { api } from "../../lib/api";
import { setLang, store } from "../../lib/app";
import { base, capacity } from "./ConcurrencyRow.fixtures";
import { GeneralSection } from "./GeneralSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 设置 → 通用里的两组分段控件（语言、并发上限）与选中滑块（SegmentedMark）的联动。测试里没有布局引擎，所以：
 * - 格的位置与大小由测试按“按钮上的字”给一张宽度表，位置是同一组里前面几格的宽度加间距（offsetLeft / offsetWidth 等）；
 * - “过渡”只能观察到它的前提：滑块在被允许开始过渡的那一刻（读它的 offsetWidth）停在哪里、过渡开关是否关着，之后停在哪里、过渡是否打开。
 *   浏览器里实际的过渡与逐帧位置由真实 Chrome 里的采样验证，不在这里。
 * 宽度表里 “限制” 与 “Limit” 不一样宽：换语言时并发组选中的那一格会变宽，选中却没换，滑块要贴合新宽度而不是滑。
 */

const PAD = 2;
const GAP = 2;
const HEIGHT = 28;
const WIDTHS: Record<string, number> = { 中文: 84, English: 92, 限制: 84, 不限制: 84, Limit: 96, "No limit": 108 };

describe("设置 · 通用：分段控件的选中滑块", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let settled: Array<{ mark: HTMLElement; left: number; glide: boolean }>;
  const previous = store.get();

  const isRadio = (el: HTMLElement): boolean => el.getAttribute("role") === "radio";
  const siblings = (el: HTMLElement): HTMLElement[] => [...(el.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])];
  const widthOf = (el: HTMLElement): number => WIDTHS[el.textContent ?? ""] ?? 0;
  const leftOf = (el: HTMLElement): number =>
    siblings(el)
      .slice(0, siblings(el).indexOf(el))
      .reduce((sum, radio) => sum + widthOf(radio) + GAP, PAD);

  beforeEach(() => {
    settled = [];
    localStorage.removeItem("ensemble.lang");
    setLang("zh");
    store.set({
      conn: "live",
      concurrency: base,
      capacity: capacity(20),
      pendingConcurrency: undefined,
      toasts: [],
      settings: { open: false, section: undefined },
    });
    // 请求一律挂起：测试从不碰真实的 fetch。
    vi.spyOn(api, "setConcurrency").mockImplementation(() => new Promise<SetConcurrencyResponse>(() => {}));
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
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
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
      return isRadio(this) ? leftOf(this) : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return isRadio(this) ? PAD : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return isRadio(this) ? HEIGHT : 0;
    });
    // 浏览器读 offsetWidth 会结算样式：此刻的位置就是后面的变化“过渡的起点”，此刻过渡开关是否关着决定那次变化是不是过渡。
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("segmented-mark")) {
        settled.push({ mark: this, left: Number.parseFloat(this.style.left || "0"), glide: this.hasAttribute("data-glide") });
        return 0;
      }
      return isRadio(this) ? widthOf(this) : 0;
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root.render(<GeneralSection />));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    store.set({
      lang: previous.lang,
      conn: previous.conn,
      concurrency: previous.concurrency,
      capacity: previous.capacity,
      pendingConcurrency: previous.pendingConcurrency,
      toasts: previous.toasts,
      settings: previous.settings,
    });
    localStorage.removeItem("ensemble.lang");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const marks = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>(".segmented-mark")];
  const radios = (): HTMLButtonElement[] => [...document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const checkedIn = (group: number): HTMLElement => siblings(marks()[group]!).find((radio) => radio.getAttribute("aria-checked") === "true")!;
  const laid = (mark: HTMLElement): { left: number; top: number; width: number; height: number } => ({
    left: Number.parseFloat(mark.style.left),
    top: Number.parseFloat(mark.style.top),
    width: Number.parseFloat(mark.style.width),
    height: Number.parseFloat(mark.style.height),
  });
  const covers = (group: number): boolean => {
    const mark = marks()[group]!;
    const radio = checkedIn(group);
    const at = laid(mark);
    return mark.hasAttribute("data-show") && at.left === leftOf(radio) && at.top === PAD && at.width === widthOf(radio) && at.height === HEIGHT;
  };
  const gliding = (group: number): boolean => marks()[group]!.hasAttribute("data-glide");
  const startsOf = (group: number) => settled.filter((entry) => entry.mark === marks()[group]);

  it("打开：语言与并发上限各有一块滑块，都直接贴着选中格，首帧没有过渡，没有结算过任何起点", () => {
    expect(marks()).toHaveLength(2);
    expect(radios().map((radio) => radio.textContent)).toEqual(["中文", "English", "限制", "不限制"]);
    expect(covers(0)).toBe(true);
    expect(covers(1)).toBe(true);
    expect(laid(marks()[0]!).left).toBe(2);
    expect(laid(marks()[1]!).left).toBe(2);
    expect(gliding(0)).toBe(false);
    expect(gliding(1)).toBe(false);
    expect(settled).toEqual([]);
  });

  it("滑块是各自单选组的第一个子元素，对读屏隐藏；组里没有多余的按钮", () => {
    for (const mark of marks()) {
      expect(mark.getAttribute("aria-hidden")).toBe("true");
      expect(mark.parentElement?.getAttribute("role")).toBe("radiogroup");
      expect(mark.parentElement?.firstElementChild).toBe(mark);
      expect(mark.parentElement?.querySelectorAll("button:not([role='radio'])")).toHaveLength(0);
    }
  });

  it("并发上限在服务没给出这项设置时整行不出现：只剩语言那一块滑块", () => {
    act(() => store.set({ concurrency: undefined }));
    expect(marks()).toHaveLength(1);
    expect(covers(0)).toBe(true);
  });

  it("点“English”：语言组选中换了，滑块从“中文”的位置滑到“English”；并发组选中没换，只是文案变宽，滑块直接贴合新宽度、不滑", () => {
    act(() => radios()[1]!.click());
    expect(store.get().lang).toBe("en");
    expect(radios().map((radio) => radio.textContent)).toEqual(["中文", "English", "Limit", "No limit"]);

    // 语言组：起点在旧格（“中文”）上结算、此刻过渡关着；之后过渡打开，终点是“English”
    expect(startsOf(0)).toEqual([{ mark: marks()[0], left: 2, glide: false }]);
    expect(gliding(0)).toBe(true);
    expect(covers(0)).toBe(true);
    expect(laid(marks()[0]!)).toEqual({ left: 88, top: 2, width: 92, height: 28 });

    // 并发组：选中还是第一格，它从 84 变成 96：立即贴合新宽度，过渡关着，也没有结算过起点
    expect(checkedIn(1).textContent).toBe("Limit");
    expect(covers(1)).toBe(true);
    expect(laid(marks()[1]!)).toEqual({ left: 2, top: 2, width: 96, height: 28 });
    expect(gliding(1)).toBe(false);
    expect(startsOf(1)).toEqual([]);
  });

  it("语言切回中文：并发组的滑块同样直接贴合回 84；语言组滑动途中再点回去，过渡一直开着、终点改回“中文”", () => {
    act(() => radios()[1]!.click());
    act(() => radios()[0]!.click());
    expect(store.get().lang).toBe("zh");
    expect(startsOf(0)).toEqual([
      { mark: marks()[0], left: 2, glide: false },
      { mark: marks()[0], left: 88, glide: true },
    ]);
    expect(gliding(0)).toBe(true);
    expect(covers(0)).toBe(true);
    expect(laid(marks()[0]!).left).toBe(2);
    expect(covers(1)).toBe(true);
    expect(laid(marks()[1]!).width).toBe(84);
    expect(gliding(1)).toBe(false);
    expect(startsOf(1)).toEqual([]);
  });

  it("在并发组里点“不限制”：这一组滑块滑过去，语言组不动", () => {
    act(() => radios()[3]!.click());
    expect(checkedIn(1).textContent).toBe("不限制");
    expect(startsOf(1)).toEqual([{ mark: marks()[1], left: 2, glide: false }]);
    expect(gliding(1)).toBe(true);
    expect(covers(1)).toBe(true);
    expect(laid(marks()[1]!).left).toBe(88);
    expect(startsOf(0)).toEqual([]);
    expect(gliding(0)).toBe(false);
    expect(covers(0)).toBe(true);
  });

  it("方向键换选中同样滑：键盘与鼠标是同一条路", () => {
    act(() => radios()[0]!.focus());
    act(() => void radios()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })));
    expect(store.get().lang).toBe("en");
    expect(document.activeElement).toBe(radios()[1]);
    expect(gliding(0)).toBe(true);
    expect(covers(0)).toBe(true);
  });
});
