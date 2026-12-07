import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askConfirm, closeConfirm, setLang, store, toast } from "../lib/app";
import { ConfirmDialog, Toasts } from "./Overlays";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("ConfirmDialog：固定的头、可收缩且自己滚动的说明、固定的按钮栏", () => {
  let host: HTMLDivElement;
  let root: Root;
  const previous = store.get();

  beforeEach(() => {
    setLang("zh");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root.render(<ConfirmDialog />));
  });

  afterEach(() => {
    act(() => closeConfirm());
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    store.set({ confirm: undefined, lang: previous.lang });
  });

  const panel = (): HTMLElement => document.querySelector<HTMLElement>('[role="dialog"]')!;
  const ask = (body?: string): void =>
    void act(() => askConfirm({ title: "删除这条很长很长的记录？", ...(body ? { body } : {}), confirmLabel: "删除", tone: "danger", onConfirm: () => undefined }));

  it("三段式：头（图标 + 标题）、说明（独立滚动区）、按钮栏；说明用 ModalScroll，内容包在 .modal-scroll-inner 里", () => {
    ask("说明很长。".repeat(40));
    const frame = panel().querySelector(".confirm")!;
    expect(frame.classList.contains("modal-frame")).toBe(true);
    expect([...frame.children].map((child) => child.classList[0])).toEqual(["confirm-head", "modal-scroll", "confirm-actions"]);

    const head = frame.querySelector(".confirm-head")!;
    expect(head.classList.contains("modal-head")).toBe(true);
    expect([...head.children].map((child) => child.classList[0])).toEqual(["confirm-icon", "confirm-title"]);
    expect(head.querySelector("h2")?.textContent).toBe("删除这条很长很长的记录？");

    const body = frame.querySelector(".confirm-body")!;
    expect(body.classList.contains("modal-scroll")).toBe(true);
    expect(body.querySelector(".modal-scroll-inner")?.textContent).toBe("说明很长。".repeat(40));

    const actions = frame.querySelector(".confirm-actions")!;
    expect(actions.classList.contains("modal-foot")).toBe(true);
    expect([...actions.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["取消", "删除"]);
  });

  it("没有说明时：头后面直接是按钮栏，不渲染空的滚动区", () => {
    ask();
    const frame = panel().querySelector(".confirm")!;
    expect([...frame.children].map((child) => child.classList[0])).toEqual(["confirm-head", "confirm-actions"]);
    expect(frame.querySelector(".confirm-body")).toBeNull();
  });

  it("“取消”仍是默认初始焦点，面板自己没有被滚动（scrollTop 为 0：标题与说明开头不会被顶出可见区）", () => {
    ask("说明很长。".repeat(40));
    expect(document.activeElement).toBe(panel().querySelector("[data-autofocus]"));
    expect(document.activeElement?.textContent).toBe("取消");
    expect(panel().scrollTop).toBe(0);
  });

  describe("样式（读 overlays.css 文本；真实量测在浏览器里做）", () => {
    const css = strip(readFileSync("src/web/styles/overlays.css", "utf8"));
    const rule = (selector: string): string => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[[\].+>]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

    it("面板不再带内边距：头、说明、按钮栏各带自己的左右内边距，滚动线从面板左缘画到右缘", () => {
      expect(rule(".confirm")).not.toMatch(/padding/);
      expect(rule(".confirm-head")).toMatch(/padding:\s*24px 24px 8px;/);
      expect(rule(".confirm-actions")).toMatch(/padding:\s*0 24px 20px;/);
      expect(rule(".confirm-head + .confirm-actions")).toMatch(/padding-top:\s*16px;/);
      expect(css).toMatch(/\.confirm-body \.modal-scroll-inner\s*\{\s*padding:\s*0 24px 24px;/);
    });

    it("头、图标、标题、按钮栏都不被压缩；只有说明在 flex 里收缩并滚动", () => {
      expect(rule(".confirm-icon")).toMatch(/flex:\s*none;/);
      expect(rule(".confirm-title")).toMatch(/flex:\s*none;/);
      expect(rule(".modal-foot")).toMatch(/flex:\s*none;/);
      expect(rule(".modal-scroll")).toMatch(/flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/);
    });

    it("矮窗口（遮罩内容盒 ≤ 400px）：图标挪到标题左边、字与边距收一档，标题在横排里占满剩余宽度并折行", () => {
      const compact = css.slice(css.indexOf("@container overlay (max-height: 400px)"));
      expect(compact).toMatch(/\.confirm-head\s*\{[^}]*flex-direction:\s*row;/);
      expect(compact).toMatch(/\.confirm-icon\s*\{[^}]*width:\s*32px;[^}]*height:\s*32px;/);
      expect(compact).toMatch(/\.confirm \.confirm-title\s*\{[^}]*flex:\s*1 1 0%;[^}]*min-width:\s*0;/);
    });
  });
});

describe("Toasts：门户到 body，四周 16px，按看得见的底栏实测，堆栈限高、溢出才内滚", () => {
  let host: HTMLDivElement;
  let root: Root;
  const previous = store.get();
  /** 按 class 返回的布局矩形（happy-dom 没有布局）。 */
  let rects: Record<string, { left: number; top: number; width: number; height: number }>;

  const rectOf = (box: { left: number; top: number; width: number; height: number }): DOMRect =>
    ({ ...box, x: box.left, y: box.top, right: box.left + box.width, bottom: box.top + box.height, toJSON: () => ({}) }) as DOMRect;

  beforeEach(() => {
    setLang("zh");
    store.set({ toasts: [], settings: { open: false, section: undefined }, switcherOpen: false, confirm: undefined });
    rects = {};
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const key = Object.keys(rects).find((name) => this.classList.contains(name));
      return rectOf(key ? rects[key]! : { left: 0, top: 0, width: 0, height: 0 });
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root.render(<Toasts />));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    // 原样还回去：clientHeight、offsetHeight 等是 happy-dom 的 HTMLElement 自带的访问器，直接删掉会把它们一并带走。
    for (const [name, original] of stubbed.splice(0).reverse()) {
      if (original) Object.defineProperty(HTMLElement.prototype, name, original);
      else Reflect.deleteProperty(HTMLElement.prototype, name);
    }
    vi.restoreAllMocks();
    store.set({ toasts: previous.toasts, settings: previous.settings, switcherOpen: previous.switcherOpen, confirm: previous.confirm, lang: previous.lang });
  });

  /** 给 HTMLElement 原型上的数值访问器打桩（happy-dom 没有布局）；afterEach 还原。 */
  const stubbed: Array<[string, PropertyDescriptor | undefined]> = [];
  const stubGetter = (name: string, get: (this: HTMLElement) => number): void => {
    stubbed.push([name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)]);
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get });
  };
  /** 往页面里放一个底栏（输入区、比例尺、对齐条）；它的矩形由 rects[类名] 给出。 */
  const addBar = (className: string): void => {
    const bar = document.createElement("div");
    bar.className = className;
    document.body.append(bar);
  };

  const stack = (): HTMLElement => document.querySelector<HTMLElement>(".toasts")!;
  const vars = (): { bottom: string; right: string; max: string } => ({
    bottom: stack().style.getPropertyValue("--toast-bottom"),
    right: stack().style.getPropertyValue("--toast-right"),
    max: stack().style.getPropertyValue("--toast-max"),
  });
  /** happy-dom 没有布局：用窗口高度（innerHeight）作为可见高度。 */
  const viewHeight = (): number => document.documentElement.clientHeight || window.innerHeight;
  const stackBox = { left: 600, top: 300, width: 380, height: 120 };

  it("渲染在 document.body 的门户里，不在 React 根容器、也不在 .app 里；仍是带名字的 region，每条按语气给 alert / status", () => {
    act(() => {
      toast("error", "出错了", 0);
      toast("info", "好了", 0);
    });
    expect(host.querySelector(".toasts")).toBeNull();
    expect(stack().parentElement).toBe(document.body);
    expect(stack().closest(".app")).toBeNull();
    expect(stack().getAttribute("role")).toBe("region");
    expect(stack().getAttribute("aria-label")).toBe("通知");
    expect([...stack().querySelectorAll(".toast")].map((item) => item.getAttribute("role"))).toEqual(["alert", "status"]);
  });

  it("没有可见底栏：距窗口底、右各 16px，高度上限是可见高度的一半；没有通知时不写任何变量", () => {
    expect(vars()).toEqual({ bottom: "", right: "", max: "" });
    act(() => toast("info", "一条", 0));
    expect(vars()).toEqual({ bottom: "16px", right: "16px", max: `${Math.floor(viewHeight() * 0.5)}px` });
  });

  it("与堆栈水平相交的底栏（聚焦页的输入区、概览的比例尺、多选对齐条）：停在它上方 16px；高度上限不超过顶部 16px 与底部锚点之间的空间", () => {
    addBar("composer");
    rects = { toasts: stackBox, composer: { left: 100, top: viewHeight() - 120, width: 800, height: 100 } };
    act(() => toast("info", "一条", 0));
    const bottom = 120 + 16; // 视口底到输入区上沿 120，再加 16
    expect(vars().bottom).toBe(`${bottom}px`);
    expect(Number.parseInt(vars().max, 10)).toBeLessThanOrEqual(viewHeight() - 16 - bottom);

    // 换成概览的两条栏：比例尺（900–1000）与对齐条（500–800）都和堆栈的水平范围（600–980）相交，取更靠上的那个上沿；输入区此刻没有矩形，不算。
    addBar("canvas-scale");
    addBar("arrange");
    rects = { toasts: stackBox, "canvas-scale": { left: 900, top: viewHeight() - 48, width: 100, height: 32 }, arrange: { left: 500, top: viewHeight() - 100, width: 300, height: 32 } };
    act(() => toast("info", "又一条", 0));
    expect(vars().bottom).toBe(`${100 + 16}px`);
  });

  it("水平上不相交的栏、看不见的栏（零尺寸）不让位：宽屏里输入区在左、通知在右，通知仍贴角", () => {
    addBar("composer");
    addBar("canvas-scale");
    rects = { toasts: stackBox, composer: { left: 0, top: viewHeight() - 120, width: 500, height: 100 }, "canvas-scale": { left: 900, top: viewHeight() - 48, width: 0, height: 0 } };
    act(() => toast("info", "一条", 0));
    expect(vars().bottom).toBe("16px");
  });

  it("有对话框打开时：不让位、距窗口底 16px，高度上限收紧到可见高度的 40%（压不到对话框顶部的分区标签）", () => {
    addBar("composer");
    rects = { toasts: stackBox, composer: { left: 100, top: viewHeight() - 120, width: 800, height: 100 } };
    act(() => store.set({ settings: { open: true, section: undefined } }));
    act(() => toast("error", "设置里保存失败", 0));
    expect(vars().bottom).toBe("16px");
    expect(vars().max).toBe(`${Math.floor(viewHeight() * 0.4)}px`);
    // 对话框关掉，回到让位的位置与一半的上限。
    act(() => store.set({ settings: { open: false, section: undefined } }));
    expect(vars().bottom).toBe(`${120 + 16}px`);
    expect(vars().max).toBe(`${Math.min(Math.floor(viewHeight() * 0.5), viewHeight() - 16 - 136)}px`);
  });

  it("已有通知留在遮罩后，当前对话框的通知可操作，关闭对话框后恢复已有通知", () => {
    act(() => toast("error", "页面导出失败", 0));
    act(() => store.set({ settings: { open: true, section: undefined } }));
    expect(stack().hasAttribute("data-background")).toBe(true);
    expect(stack().inert).toBe(true);
    act(() => toast("error", "设置保存失败", 0));
    expect(stack().inert).toBe(false);
    expect(stack().textContent).toBe("设置保存失败");
    act(() => store.set({ settings: { open: false, section: undefined } }));
    expect(stack().textContent).toBe("页面导出失败设置保存失败");
  });

  it("可见视口被软键盘遮住时：底边与右边都加上被遮住的像素，通知留在看得见的那块里", () => {
    const viewport = Object.assign(new EventTarget(), { offsetTop: 0, offsetLeft: 0, width: window.innerWidth - 40, height: viewHeight() - 250 });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
    try {
      act(() => toast("info", "一条", 0));
      expect(vars().bottom).toBe("266px");
      expect(vars().right).toBe("56px");
    } finally {
      Reflect.deleteProperty(window, "visualViewport");
    }
  });

  it("只有溢出（内容比上限高）时才带 data-overflow：开内部滚动并接管鼠标；放得下就去掉", () => {
    let content = 900;
    stubGetter("scrollHeight", function () { return this.classList.contains("toasts") ? content : 0; });
    stubGetter("clientHeight", function () { return this.classList.contains("toasts") ? 300 : 0; });
    act(() => toast("error", "很长的错误", 0));
    expect(stack().hasAttribute("data-overflow")).toBe(true);
    content = 200;
    act(() => toast("info", "短的", 0));
    expect(stack().hasAttribute("data-overflow")).toBe(false);
    act(() => store.set({ toasts: [] }));
    expect(stack().hasAttribute("data-overflow")).toBe(false);
  });

  it("溢出时新来的一条：它比可见区高就让它的开头露出来，读得完的短通知则贴底显示全", () => {
    stubGetter("scrollHeight", function () { return this.classList.contains("toasts") ? 900 : 0; });
    stubGetter("clientHeight", function () { return this.classList.contains("toasts") ? 300 : 0; });
    let height = 500;
    stubGetter("offsetHeight", function () { return this.classList.contains("toast") ? height : 0; });
    stubGetter("offsetTop", function () { return this.classList.contains("toast") ? 420 : 0; });

    act(() => toast("error", "比可见区还高的长错误", 0));
    expect(stack().scrollTop).toBe(420);
    height = 100;
    act(() => toast("info", "短通知", 0));
    expect(stack().scrollTop).toBe(600);
  });
});

describe("样式：通知堆栈的层级与对话框的关系", () => {
  it("--z-toast 高于 --z-overlay（设置里操作失败的通知仍可见），限高让它压不到对话框顶部", () => {
    const tokens = strip(readFileSync("src/web/styles/tokens.css", "utf8"));
    const z = (name: string): number => Number(new RegExp(`--z-${name}:\\s*(\\d+);`).exec(tokens)?.[1]);
    expect(z("toast")).toBeGreaterThan(z("overlay"));
    expect(z("tip")).toBeGreaterThan(z("toast"));
    const editorial = strip(readFileSync("src/web/styles/editorial.css", "utf8"));
    expect(editorial).toMatch(/\.toasts\s*\{[^}]*max-height:\s*var\(--toast-max,/);
  });
});
