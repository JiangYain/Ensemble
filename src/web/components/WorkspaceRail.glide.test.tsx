import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replay, toSummary } from "@shared/projection";
import { EventLog, testOrigin } from "@shared/testing";
import type { SessionSummary } from "@shared/types";
import { setLang, store } from "../lib/app";
import { buildWorkspaces } from "../lib/workspaces";
import { GLIDE_INTENT_MS, GLIDE_MAX_DISTANCE } from "./railGlide";
import { WorkspaceRail, type WorkspaceRailProps } from "./WorkspaceRail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 左侧栏选中行的滑块。测试里没有布局引擎，也没有过渡，所以：
 * - 行的位置由测试用一张表控制（getBoundingClientRect），换选中、改布局都是改这张表再重新渲染；
 * - “过渡”只能观察到它的前提：滑块在被允许开始过渡的那一刻（样式结算，即读 offsetWidth）停在哪里、过渡开关是否关着，
 *   以及之后停在哪里、过渡开关是否打开。浏览器里实际的过渡与逐帧位置由真实 Chrome 里的采样验证，不在这里。
 */

const T0 = Date.parse("2026-11-21T08:00:00.000Z");
const MINUTE = 60_000;
const A = "cursor:a";
const B = "cursor:b";
const C = "cursor:c";
const FAR = "cursor:far";

function make(id: string, origin: string, n: number): SessionSummary {
  const log = new EventLog(id, T0 + n * MINUTE);
  log.created({
    title: id,
    harness: "cursor",
    createdAt: new Date(T0 + n * MINUTE).toISOString(),
    origin: testOrigin({ key: origin, host: "cursor", hostLabel: "Cursor", hostTitle: origin }),
  });
  return { ...toSummary(replay(log.events)!), phase: "done", updatedAt: new Date(T0 + n * MINUTE).toISOString() };
}

const sessions = [make("sa1", A, 1), make("sa2", A, 2), make("sb1", B, 3), make("sc1", C, 4), make("sf1", FAR, 5)];

// ── 布局表：视口坐标；两个定位容器（栏一层、滚动区）的原点，滚动区的可视范围。
const NAV_TOP = 40;
const SCROLL_TOP = 150;
const SCROLL_HEIGHT = 600;

interface Row {
  top: number;
  height: number;
}

function rect(x: number, y: number, width: number, height: number): DOMRect {
  return DOMRect.fromRect({ x, y, width, height });
}

const isSlider = (el: Element): boolean => el.classList.contains("rail-glide");

describe("WorkspaceRail · 选中滑块", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let previous: ReturnType<typeof store.get>;
  let layout: Map<string, Row>;
  let visual: Map<Element, DOMRect>;
  let settled: Array<{ el: Element; top: number; height: number; moving: boolean }>;
  let reduced: boolean;
  let now: number;
  let observers: Array<{ callback: ResizeObserverCallback; observed: Set<Element>; disconnected: boolean }>;

  const rowKey = (el: HTMLElement): string => {
    if (el.dataset["railView"]) return `view:${el.dataset["railView"]}`;
    return `${el.closest<HTMLElement>(".rail-entry")?.dataset["railOrigin"] ?? ""}|${el.dataset["railRow"] ?? ""}`;
  };
  /** 滑块按样式摆好的位置（视口坐标）：容器原点加上 left / top，大小取样式。 */
  const laid = (el: HTMLElement): DOMRect => {
    const originTop = el.closest(".rail-scroll") ? SCROLL_TOP : NAV_TOP;
    return rect(Number.parseFloat(el.style.left || "0"), originTop + Number.parseFloat(el.style.top || "0"), Number.parseFloat(el.style.width || "0"), Number.parseFloat(el.style.height || "0"));
  };

  beforeEach(() => {
    previous = store.get();
    localStorage.clear();
    location.hash = "";
    setLang("zh");
    reduced = false;
    now = 10_000;
    settled = [];
    visual = new Map();
    observers = [];
    layout = new Map<string, Row>([
      ["view:active", { top: 60, height: 28 }],
      ["view:all", { top: 88, height: 28 }],
      [`${A}|entry`, { top: 200, height: 48 }],
      [`${B}|entry`, { top: 248, height: 48 }],
      [`${C}|entry`, { top: 296, height: 48 }],
      [`${FAR}|entry`, { top: 640, height: 48 }],
    ]);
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
          this.state = { callback, observed: new Set(), disconnected: false };
          observers.push(this.state);
        }
        observe(el: Element): void {
          this.state.observed.add(el);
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
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (isSlider(this)) return visual.get(this) ?? laid(this);
      if (this.classList.contains("rail-glide-host")) return rect(0, this.closest(".rail-scroll") ? SCROLL_TOP : NAV_TOP, 240, 0);
      if (this.classList.contains("rail-scroll")) return rect(0, SCROLL_TOP, 240, SCROLL_HEIGHT);
      if (this.classList.contains("rail-item") || this.classList.contains("rail-sibling")) {
        const row = layout.get(rowKey(this));
        if (row) return rect(0, row.top, 240, row.height);
      }
      return rect(0, 0, 0, 0);
    });
    // 浏览器读 offsetWidth 会结算样式：此刻的位置就是后面的变化“过渡的起点”，此刻过渡开关是否关着决定那次变化是不是过渡。
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      if (isSlider(this)) {
        const at = laid(this);
        settled.push({ el: this, top: at.top, height: at.height, moving: this.hasAttribute("data-moving") });
      }
      return 0;
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    location.hash = "";
    localStorage.clear();
    store.set(previous);
  });

  type Props = Omit<WorkspaceRailProps, "workspaces" | "sessions" | "expanded" | "setExpanded">;
  const render = (props: Props): void => {
    act(() => root.render(<WorkspaceRail workspaces={buildWorkspaces(sessions)} sessions={sessions} expanded={new Set()} setExpanded={() => {}} {...props} />));
  };
  /** 用户在页面上按下了鼠标（滑块据此认定随后的选中变化是“用户切换”）。 */
  const press = (target: Element = document.body): void => {
    act(() => {
      target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
  };
  const resize = (): void => {
    act(() => {
      for (const observer of observers) observer.callback([], {} as ResizeObserver);
    });
  };
  const end = (el: Element): void => {
    act(() => {
      const event = new Event("transitionend", { bubbles: true });
      Object.assign(event, { propertyName: "top" });
      el.dispatchEvent(event);
    });
  };

  const trail = (): HTMLElement => host.querySelector<HTMLElement>(".rail-nav > .rail-glide-host > .rail-glide")!;
  const item = (): HTMLElement => host.querySelector<HTMLElement>('.rail-scroll > .rail-glide-host > .rail-glide:not([data-kind="sibling"])')!;
  const sibling = (): HTMLElement => host.querySelector<HTMLElement>('.rail-scroll > .rail-glide-host > .rail-glide[data-kind="sibling"]')!;
  const shown = (el: HTMLElement): boolean => el.hasAttribute("data-show");
  const moving = (el: HTMLElement): boolean => el.hasAttribute("data-moving");
  const sliders = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>(".rail-glide")];
  const visibleSliders = (): HTMLElement[] => sliders().filter(shown);
  const entry = (origin: string): HTMLElement => host.querySelector<HTMLElement>(`.rail-entry[data-rail-origin="${origin}"] > .rail-item`)!;
  const view = (name: string): HTMLElement => host.querySelector<HTMLElement>(`[data-rail-view="${name}"]`)!;
  const row = (key: string): Row => layout.get(key)!;
  const startsOf = (el: HTMLElement) => settled.filter((s) => s.el === el);

  /** 滑块此刻（样式上）是否正好盖住这一行：位置与高度都对。 */
  const covers = (el: HTMLElement, key: string): boolean => {
    const at = laid(el);
    return shown(el) && Math.abs(at.top - row(key).top) < 0.001 && Math.abs(at.height - row(key).height) < 0.001;
  };

  describe("静止：与选中行重合，没有过渡", () => {
    it("首次渲染：滑块直接盖在选中的 Main Agent 条目上，过渡是关着的，别的滑块都收起", () => {
      render({ currentScope: { kind: "origin", key: B } });
      expect(covers(item(), `${B}|entry`)).toBe(true);
      expect(moving(item())).toBe(false);
      expect(visibleSliders()).toEqual([item()]);
    });

    it("选中的是“全部空间”这类栏一层的行时，用栏一层的滑块，也盖得正好", () => {
      render({ currentScope: { kind: "all" } });
      expect(covers(trail(), "view:all")).toBe(true);
      expect(moving(trail())).toBe(false);
      expect(visibleSliders()).toEqual([trail()]);
    });

    it("滑块是装饰：容器对辅助技术隐藏，选中的语义仍在行本身上", () => {
      render({ currentScope: { kind: "origin", key: B } });
      for (const hostEl of host.querySelectorAll(".rail-glide-host")) expect(hostEl.getAttribute("aria-hidden")).toBe("true");
      expect(entry(B).getAttribute("aria-current")).toBe("page");
      expect(entry(B).hasAttribute("data-active")).toBe(true);
    });
  });

  describe("用户切换选中", () => {
    it("在滚动区里换一个条目：先停在旧条目的位置结算，再换到新条目的位置，并且过渡打开", () => {
      render({ currentScope: { kind: "origin", key: A } });
      settled.length = 0;
      press(entry(B));
      render({ currentScope: { kind: "origin", key: B } });

      const starts = startsOf(item());
      expect(starts.length).toBeGreaterThan(0);
      const last = starts[starts.length - 1]!;
      expect(last.top).toBe(row(`${A}|entry`).top);
      expect(last.height).toBe(row(`${A}|entry`).height);
      expect(last.moving).toBe(false); // 起点结算时过渡关着：起点不是“过渡出来”的
      expect(covers(item(), `${B}|entry`)).toBe(true);
      expect(moving(item())).toBe(true);
    });

    it("高度不同的两行（条目 48 → 视图 28）之间，位置与高度一起换，起点是旧行的位置与高度", () => {
      render({ currentScope: { kind: "origin", key: A } });
      settled.length = 0;
      press(view("all"));
      render({ currentScope: { kind: "all" } });

      const starts = startsOf(trail());
      const last = starts[starts.length - 1]!;
      expect(last.top).toBe(row(`${A}|entry`).top);
      expect(last.height).toBe(48);
      expect(covers(trail(), "view:all")).toBe(true);
      expect(laid(trail()).height).toBe(28);
      expect(moving(trail())).toBe(true);
    });

    it("点击的当下 data-active 与 aria-current 就换到新行，不等动画走完", () => {
      render({ currentScope: { kind: "origin", key: A } });
      press(entry(B));
      render({ currentScope: { kind: "origin", key: B } });
      expect(entry(B).getAttribute("aria-current")).toBe("page");
      expect(entry(B).hasAttribute("data-active")).toBe(true);
      expect(entry(A).hasAttribute("data-active")).toBe(false);
      expect(entry(A).getAttribute("aria-current")).toBeNull();
      expect(moving(item())).toBe(true); // 此刻动画还在进行
    });

    it("过渡结束（transitionend）后关掉过渡，滑块留在终点，不留收尾状态", () => {
      render({ currentScope: { kind: "origin", key: A } });
      press(entry(B));
      render({ currentScope: { kind: "origin", key: B } });
      end(item());
      expect(moving(item())).toBe(false);
      expect(covers(item(), `${B}|entry`)).toBe(true);
      expect(item().style.transform).toBe("");
    });

    it("过渡的事件没有来（被打断、不可见）时，按样式里的时长兜底收尾", () => {
      vi.useFakeTimers();
      try {
        render({ currentScope: { kind: "origin", key: A } });
        press(entry(B));
        render({ currentScope: { kind: "origin", key: B } });
        expect(moving(item())).toBe(true);
        act(() => {
          vi.advanceTimersByTime(1000);
        });
        expect(moving(item())).toBe(false);
        expect(covers(item(), `${B}|entry`)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("从栏一层的行走到滚动区里的条目：栏一层的滑块走完全程，结束后在同一刻把底交给滚动区里的滑块", () => {
      render({ currentScope: { kind: "all" } });
      settled.length = 0;
      press(entry(B));
      render({ currentScope: { kind: "origin", key: B } });

      // 途中：只有栏一层的滑块可见，它从“全部空间”的位置出发
      expect(visibleSliders()).toEqual([trail()]);
      const starts = startsOf(trail());
      expect(starts[starts.length - 1]!.top).toBe(row("view:all").top);
      expect(covers(trail(), `${B}|entry`)).toBe(true);
      expect(moving(trail())).toBe(true);

      end(trail());
      expect(visibleSliders()).toEqual([item()]);
      expect(covers(item(), `${B}|entry`)).toBe(true);
      expect(moving(item())).toBe(false);
      expect(moving(trail())).toBe(false);
    });

    it("滚动区里的条目走到栏一层的行：同样由栏一层的滑块走全程，终点就是它自己的位置", () => {
      render({ currentScope: { kind: "origin", key: C } });
      press(view("active"));
      render({ currentScope: { kind: "active" } });
      expect(visibleSliders()).toEqual([trail()]);
      expect(covers(trail(), "view:active")).toBe(true);
      end(trail());
      expect(visibleSliders()).toEqual([trail()]);
      expect(covers(trail(), "view:active")).toBe(true);
    });

    it("滑动途中又换了选中：从滑块此刻看得见的位置接着滑，而不是从旧行或新行重来", () => {
      render({ currentScope: { kind: "origin", key: A } });
      press(entry(B));
      render({ currentScope: { kind: "origin", key: B } });
      // 过渡进行到一半时，滑块看得见的位置在 A 与 B 之间
      visual.set(item(), rect(0, 222, 240, 48));
      settled.length = 0;
      press(entry(C));
      render({ currentScope: { kind: "origin", key: C } });

      const starts = startsOf(item());
      expect(starts[starts.length - 1]!.top).toBe(222);
      expect(starts[starts.length - 1]!.moving).toBe(false);
      expect(covers(item(), `${C}|entry`)).toBe(true);
      expect(moving(item())).toBe(true);
    });

    it("滑动途中改选后，被换掉的那段过渡晚一帧发来的 transitioncancel 不会把新的一程当场收尾", () => {
      render({ currentScope: { kind: "origin", key: A } });
      press(entry(B));
      render({ currentScope: { kind: "origin", key: B } });
      press(entry(C));
      render({ currentScope: { kind: "origin", key: C } });
      act(() => {
        const event = new Event("transitioncancel", { bubbles: true });
        Object.assign(event, { propertyName: "top" });
        item().dispatchEvent(event);
      });
      expect(moving(item())).toBe(true);
      end(item());
      expect(moving(item())).toBe(false);
      expect(covers(item(), `${C}|entry`)).toBe(true);
    });

    it("聚焦页：同一空间里换当前会话，只有会话行的滑块滑，条目的滑块留在原地", () => {
      layout.set(`${A}|session:sa1`, { top: 260, height: 24 });
      layout.set(`${A}|session:sa2`, { top: 284, height: 24 });
      render({ currentScope: { kind: "origin", key: A }, focusedSessionId: "sa1", focusedOriginKey: A });
      expect(covers(item(), `${A}|entry`)).toBe(true);
      expect(covers(sibling(), `${A}|session:sa1`)).toBe(true);
      expect(moving(sibling())).toBe(false);

      settled.length = 0;
      press(host.querySelector(`.rail-sibling[data-rail-row="session:sa2"]`)!);
      render({ currentScope: { kind: "origin", key: A }, focusedSessionId: "sa2", focusedOriginKey: A });

      const starts = startsOf(sibling());
      expect(starts[starts.length - 1]!.top).toBe(260);
      expect(covers(sibling(), `${A}|session:sa2`)).toBe(true);
      expect(moving(sibling())).toBe(true);
      expect(moving(item())).toBe(false);
      expect(covers(item(), `${A}|entry`)).toBe(true);
    });
  });

  describe("不该动的时候直接到位", () => {
    it("没有用户输入的选中变化（页面刚打开、数据到达后自动选定某个空间）直接到位，不滑", () => {
      render({ currentScope: { kind: "all" } });
      settled.length = 0;
      render({ currentScope: { kind: "origin", key: A } });
      expect(covers(item(), `${A}|entry`)).toBe(true);
      expect(moving(item())).toBe(false);
      expect(moving(trail())).toBe(false);
      expect(visibleSliders()).toEqual([item()]);
      expect(settled).toEqual([]); // 连“放在起点、结算”这一步都没有
    });

    it("输入已经过去很久（超过窗口），之后的选中变化也直接到位", () => {
      render({ currentScope: { kind: "origin", key: A } });
      press(entry(B));
      now += GLIDE_INTENT_MS + 1;
      render({ currentScope: { kind: "origin", key: B } });
      expect(covers(item(), `${B}|entry`)).toBe(true);
      expect(moving(item())).toBe(false);
    });

    it("窗口之内的输入有效", () => {
      render({ currentScope: { kind: "origin", key: A } });
      press(entry(B));
      now += GLIDE_INTENT_MS - 1;
      render({ currentScope: { kind: "origin", key: B } });
      expect(moving(item())).toBe(true);
    });

    it("键盘输入同样算用户切换", () => {
      render({ currentScope: { kind: "origin", key: A } });
      act(() => {
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "]", bubbles: true }));
      });
      render({ currentScope: { kind: "origin", key: B } });
      expect(moving(item())).toBe(true);
    });

    it("布局变了、选中没换（数据刷新、窗口缩放、展开收起把行推开）：滑块跟着行走，不播过渡，哪怕刚点过", () => {
      render({ currentScope: { kind: "origin", key: B } });
      press(entry(B));
      settled.length = 0;
      layout.set(`${B}|entry`, { top: 290, height: 48 });
      resize();
      expect(covers(item(), `${B}|entry`)).toBe(true);
      expect(moving(item())).toBe(false);
      expect(settled).toEqual([]);

      layout.set(`${B}|entry`, { top: 248, height: 48 });
      render({ currentScope: { kind: "origin", key: B } }); // 数据刷新：同一选中的重新渲染
      expect(covers(item(), `${B}|entry`)).toBe(true);
      expect(moving(item())).toBe(false);
    });

    it("布局变化不改变选中身份：行被推到别处再换回来，也不算换了选中", () => {
      render({ currentScope: { kind: "origin", key: B } });
      press(entry(B));
      layout.set(`${B}|entry`, { top: 500, height: 48 });
      render({ currentScope: { kind: "origin", key: B } });
      expect(moving(item())).toBe(false);
      expect(covers(item(), `${B}|entry`)).toBe(true);
    });

    it("减弱动效：选中变化直接到位，不进入过渡", () => {
      reduced = true;
      render({ currentScope: { kind: "origin", key: A } });
      press(entry(B));
      render({ currentScope: { kind: "origin", key: B } });
      expect(covers(item(), `${B}|entry`)).toBe(true);
      expect(moving(item())).toBe(false);

      press(view("all"));
      render({ currentScope: { kind: "all" } });
      expect(covers(trail(), "view:all")).toBe(true);
      expect(moving(trail())).toBe(false);
      expect(visibleSliders()).toEqual([trail()]);
    });

    it(`一程太远（超过 ${GLIDE_MAX_DISTANCE}px）直接到位，不让滑块飞一大段`, () => {
      render({ currentScope: { kind: "origin", key: A } });
      press(entry(FAR));
      render({ currentScope: { kind: "origin", key: FAR } });
      expect(row(`${FAR}|entry`).top - row(`${A}|entry`).top).toBeGreaterThan(GLIDE_MAX_DISTANCE);
      expect(covers(item(), `${FAR}|entry`)).toBe(true);
      expect(moving(item())).toBe(false);
    });

    it(`上限是 ${GLIDE_MAX_DISTANCE}px：正好到上限还滑，多出 1px 就直接到位`, () => {
      const cTop = row(`${C}|entry`).top;
      layout.set(`${FAR}|entry`, { top: cTop + GLIDE_MAX_DISTANCE, height: 48 });
      render({ currentScope: { kind: "origin", key: C } });
      press(entry(FAR));
      render({ currentScope: { kind: "origin", key: FAR } });
      expect(moving(item())).toBe(true);
      expect(covers(item(), `${FAR}|entry`)).toBe(true);

      now += GLIDE_INTENT_MS + 1;
      render({ currentScope: { kind: "origin", key: C } }); // 输入早已过去：直接回到 C
      expect(moving(item())).toBe(false);
      layout.set(`${FAR}|entry`, { top: cTop + GLIDE_MAX_DISTANCE + 1, height: 48 });
      press(entry(FAR));
      render({ currentScope: { kind: "origin", key: FAR } });
      expect(moving(item())).toBe(false);
      expect(covers(item(), `${FAR}|entry`)).toBe(true);
    });

    it("起点或终点被滚出滚动区的可视范围时，不跨区去滑，直接到位", () => {
      render({ currentScope: { kind: "all" } });
      layout.set(`${A}|entry`, { top: SCROLL_TOP - 20, height: 48 }); // 条目被滚动区裁掉了一截
      press(entry(A));
      render({ currentScope: { kind: "origin", key: A } });
      expect(covers(item(), `${A}|entry`)).toBe(true);
      expect(moving(trail())).toBe(false);
      expect(moving(item())).toBe(false);
      expect(visibleSliders()).toEqual([item()]);
    });
  });

  describe("没有选中行", () => {
    it("选中行不存在时一块滑块都不显示；之后选中行出现，直接盖上去，不从别处飞来", () => {
      render({ currentScope: { kind: "origin", key: "cursor:gone" } });
      expect(visibleSliders()).toEqual([]);

      press(entry(B));
      render({ currentScope: { kind: "origin", key: B } });
      expect(covers(item(), `${B}|entry`)).toBe(true);
      expect(moving(item())).toBe(false);
      expect(visibleSliders()).toEqual([item()]);
    });

    it("选中行消失（回到没有选中行的状态）：滑块收起，不留在旧位置", () => {
      render({ currentScope: { kind: "origin", key: B } });
      expect(visibleSliders()).toEqual([item()]);
      render({ currentScope: { kind: "origin", key: "cursor:gone" } });
      expect(visibleSliders()).toEqual([]);
    });

    it("聚焦页以外的概览页上，没有会话行滑块", () => {
      render({ currentScope: { kind: "origin", key: A } });
      expect(shown(sibling())).toBe(false);
    });
  });

  describe("卸载", () => {
    it("ResizeObserver 断开，之后的输入也不再被监听", () => {
      render({ currentScope: { kind: "origin", key: A } });
      const mine = observers.filter((o) => o.observed.size > 0);
      expect(mine.length).toBeGreaterThan(0);
      const remove = vi.spyOn(document, "removeEventListener");
      act(() => root.unmount());
      expect(mine.every((o) => o.disconnected)).toBe(true);
      expect(remove.mock.calls.map((call) => call[0])).toEqual(expect.arrayContaining(["pointerdown", "keydown", "click"]));
      // 重新挂一棵树，供 afterEach 卸载
      root = createRoot(host);
    });
  });
});
