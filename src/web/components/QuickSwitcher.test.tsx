import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replay, toSummary } from "@shared/projection";
import { EventLog, testOrigin } from "@shared/testing";
import { openSwitcher, setLang, store } from "../lib/app";
import { LEAVE_MS } from "../lib/floating";
import { buildWorkspaces } from "../lib/workspaces";
import { QuickSwitcher } from "./QuickSwitcher";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(id: string, originKey: string, title: string, hostTitle: string) {
  const log = new EventLog(id);
  log.created({
    id,
    title,
    harness: "cursor",
    origin: testOrigin({ key: originKey, host: "cursor", hostLabel: "Cursor", hostTitle, workspace: "C:\\Desktop\\Ensemble" }),
  });
  return toSummary(replay(log.events)!);
}

const originalSize = { width: window.innerWidth, height: window.innerHeight };

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true, writable: true });
}

/** 让异步的定位（computePosition 是一串 Promise）落定。 */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 等淡出收起走完（真实计时器）。 */
async function afterLeave(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, LEAVE_MS + 60));
  });
}

function key(target: Element, name: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  act(() => void target.dispatchEvent(event));
  return event;
}

const scopeMenu = (): HTMLElement | null => document.body.querySelector<HTMLElement>(".switcher-scope-menu");

describe("QuickSwitcher（⌘K 快速切换器）", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let previous: ReturnType<typeof store.get>;

  beforeEach(() => {
    previous = store.get();
    location.hash = "";
    store.set({ switcherOpen: false, recentOrigins: ["cursor:a", "cursor:b"] });
    setLang("zh");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    location.hash = "";
    store.set(previous);
    vi.restoreAllMocks();
    setViewport(originalSize.width, originalSize.height);
  });

  /** 打开切换器（两个会话、两个 Main Agent），返回对话框与范围按钮。 */
  const mount = (): { dialog: HTMLElement; scopeBtn: HTMLButtonElement; input: HTMLInputElement } => {
    const sessions = [
      makeSession("ses_1", "cursor:a", "画布标头改造", "任务 A"),
      makeSession("ses_2", "cursor:b", "审查日志轮转", "任务 B"),
    ];
    const workspaces = buildWorkspaces(sessions);
    act(() => openSwitcher());
    act(() =>
      root.render(
        <QuickSwitcher
          workspaces={workspaces}
          sessions={sessions}
          currentScope={{ kind: "origin", key: "cursor:a" }}
        />,
      ),
    );
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="快速切换"]')!;
    return { dialog, scopeBtn: dialog.querySelector<HTMLButtonElement>(".switcher-scope")!, input: dialog.querySelector<HTMLInputElement>(".switcher-input")! };
  };

  it("打开后聚焦搜索框、按极简单行呈现标题/目录/相对时间、默认把刚离开的 Main Agent 排第一，按 Enter 直接切换", () => {
    const sessions = [
      makeSession("ses_1", "cursor:a", "重构 UI", "任务 A"),
      makeSession("ses_2", "cursor:b", "修 DSH", "任务 B"),
    ];
    const workspaces = buildWorkspaces(sessions);
    act(() => openSwitcher());
    act(() =>
      root.render(
        <QuickSwitcher
          workspaces={workspaces}
          sessions={sessions}
          currentScope={{ kind: "origin", key: "cursor:a" }}
        />,
      ),
    );

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="快速切换"]')!;
    expect(dialog).not.toBeNull();
    const input = dialog.querySelector<HTMLInputElement>(".switcher-input")!;
    expect(document.activeElement).toBe(input);
    // 参考图 2 风格：无底栏、无分组标题
    expect(dialog.querySelector(".switcher-foot")).toBeNull();
    expect(dialog.querySelector(".switcher-group")).toBeNull();

    const options = [...dialog.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options[0]!.querySelector(".switcher-primary")?.textContent).toBe("任务 B");
    expect(options[0]!.querySelector(".switcher-dir")?.textContent).toContain("Ensemble");
    expect(options[0]!.querySelector(".switcher-age")?.textContent).toBeTruthy();

    // 直接回车：立刻切到刚离开的“任务 B”，复现 Alt+Tab 手感
    act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    expect(store.get().switcherOpen).toBe(false);
    expect(location.hash).toBe("#/m/cursor%3Ab");
  });

  it("支持左上角范围下拉（会话 / Main Agent / 全局视图）与右上角仅活跃过滤", () => {
    const sessions = [
      makeSession("ses_1", "cursor:a", "画布标头改造", "任务 A"),
      makeSession("ses_2", "cursor:b", "审查日志轮转", "任务 B"),
    ];
    const workspaces = buildWorkspaces(sessions);
    act(() => openSwitcher());
    act(() =>
      root.render(
        <QuickSwitcher
          workspaces={workspaces}
          sessions={sessions}
          currentScope={{ kind: "origin", key: "cursor:a" }}
        />,
      ),
    );

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="快速切换"]')!;
    const scopeBtn = dialog.querySelector<HTMLButtonElement>(".switcher-scope")!;
    act(() => scopeBtn.click());
    // 范围菜单门户在对话框的 .overlay 里，不在会被裁剪的面板里。
    expect(scopeMenu()).not.toBeNull();

    // 按 Esc 先收起下拉菜单而不关闭整个切换器
    act(() => void scopeBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(scopeMenu()).toBeNull();
    expect(store.get().switcherOpen).toBe(true);

    // 切到“会话”范围，无输入也能直接浏览所有会话
    act(() => scopeBtn.click());
    const menuItems = [...document.body.querySelectorAll<HTMLButtonElement>(".switcher-scope-option")];
    const sessionsOpt = menuItems.find((el) => el.textContent?.includes("会话"))!;
    act(() => sessionsOpt.click());
    expect(scopeMenu()).toBeNull();

    const options = [...dialog.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options).toHaveLength(2);
    expect(options.map((el) => el.querySelector(".switcher-primary")?.textContent)).toEqual(
      expect.arrayContaining(["画布标头改造", "审查日志轮转"]),
    );

    // 开启“仅活跃”过滤：所有会话都是待命/默认态（刚 created 为 starting，活跃），再验证按钮 aria-pressed 状态切换
    const filterBtn = dialog.querySelector<HTMLButtonElement>(".switcher-filter-btn")!;
    expect(filterBtn.getAttribute("aria-pressed")).toBe("false");
    act(() => filterBtn.click());
    expect(filterBtn.getAttribute("aria-pressed")).toBe("true");
  });

  it("支持方向键移动选中与输入文字模糊搜索会话", () => {
    const sessions = [
      makeSession("ses_1", "cursor:a", "画布标头改造", "任务 A"),
      makeSession("ses_2", "cursor:b", "审查日志轮转", "任务 B"),
    ];
    const workspaces = buildWorkspaces(sessions);
    act(() => openSwitcher());
    act(() =>
      root.render(
        <QuickSwitcher
          workspaces={workspaces}
          sessions={sessions}
          currentScope={{ kind: "origin", key: "cursor:a" }}
        />,
      ),
    );

    const input = document.body.querySelector<HTMLInputElement>(".switcher-input")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "日志轮转");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const options = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options).toHaveLength(1);
    expect(options[0]!.textContent).toContain("审查日志轮转");

    act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    expect(location.hash).toBe("#/s/ses_2");
  });

  describe("范围下拉菜单", () => {
    it("门户到对话框的 .overlay（不在面板里）：五项齐全，打开后焦点落在当前选中的那一项", () => {
      const { dialog, scopeBtn } = mount();
      expect(scopeBtn.getAttribute("aria-expanded")).toBe("false");
      act(() => scopeBtn.click());
      const menu = scopeMenu()!;
      expect(menu.getAttribute("role")).toBe("menu");
      expect(menu.parentElement!.classList.contains("overlay")).toBe(true);
      expect(dialog.contains(menu)).toBe(false);
      expect(scopeBtn.getAttribute("aria-expanded")).toBe("true");
      const radios = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
      expect(radios).toHaveLength(3);
      expect(menu.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
      // 当前范围是“全部”：它是唯一被勾选的，焦点在它上面。
      expect(radios.map((radio) => radio.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
      expect(document.activeElement).toBe(radios[0]);
    });

    it("↑ ↓ Home End 在五项里循环；点一项：单选状态跟着变、菜单收起、焦点回到搜索框", () => {
      const { scopeBtn, input } = mount();
      act(() => scopeBtn.click());
      const options = [...scopeMenu()!.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
      expect(options).toHaveLength(5);
      expect(document.activeElement).toBe(options[0]);
      for (const next of [1, 2, 3, 4, 0]) {
        key(document.activeElement!, "ArrowDown");
        expect(document.activeElement).toBe(options[next]);
      }
      key(document.activeElement!, "ArrowUp");
      expect(document.activeElement).toBe(options[4]);
      key(document.activeElement!, "Home");
      expect(document.activeElement).toBe(options[0]);
      key(document.activeElement!, "End");
      expect(document.activeElement).toBe(options[4]);

      act(() => options[2]!.click());
      expect(scopeMenu()).toBeNull();
      expect(document.activeElement).toBe(input);
      // 单选：重新打开时勾在“会话”上，别的都没勾。
      act(() => scopeBtn.click());
      const radios = [...scopeMenu()!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
      expect(radios.map((radio) => radio.getAttribute("aria-checked"))).toEqual(["false", "false", "true"]);
      expect(document.activeElement).toBe(radios[2]);
    });

    it("在关闭的范围按钮上按 ↓ 打开菜单", () => {
      const { scopeBtn } = mount();
      const event = key(scopeBtn, "ArrowDown");
      expect(event.defaultPrevented).toBe(true);
      expect(scopeMenu()).not.toBeNull();
    });

    it("第一下 Esc 只收起范围菜单并把焦点还给范围按钮（切换器不关）；第二下 Esc 才关闭切换器", () => {
      const { scopeBtn } = mount();
      act(() => scopeBtn.click());
      expect(scopeMenu()).not.toBeNull();
      const first = key(document.activeElement!, "Escape");
      expect(first.defaultPrevented).toBe(true);
      expect(scopeMenu()).toBeNull();
      expect(document.activeElement).toBe(scopeBtn);
      expect(store.get().switcherOpen).toBe(true);
      key(document.activeElement!, "Escape");
      expect(store.get().switcherOpen).toBe(false);
    });

    it("Tab 收起菜单并把焦点还给范围按钮", () => {
      const { scopeBtn } = mount();
      act(() => scopeBtn.click());
      const event = key(document.activeElement!, "Tab");
      expect(event.defaultPrevented).toBe(true);
      expect(scopeMenu()).toBeNull();
      expect(document.activeElement).toBe(scopeBtn);
      expect(store.get().switcherOpen).toBe(true);
    });

    it("点菜单之外立即收起；范围按钮自己的按下不算外部（点击负责开合）", () => {
      const { scopeBtn, input } = mount();
      act(() => scopeBtn.click());
      act(() => void scopeBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true })));
      expect(scopeMenu()).not.toBeNull();
      act(() => scopeBtn.click());
      expect(scopeMenu()).toBeNull();

      act(() => scopeBtn.click());
      act(() => void input.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true })));
      expect(scopeMenu()).toBeNull();
      expect(store.get().switcherOpen).toBe(true);
    });

    it("菜单之外（结果列表等）发生滚动：淡出后收起，切换器不关；菜单自己内部的滚动保持打开", async () => {
      const { dialog, scopeBtn } = mount();
      act(() => scopeBtn.click());
      const menu = scopeMenu()!;
      act(() => void menu.dispatchEvent(new Event("scroll")));
      expect(menu.hasAttribute("data-leaving")).toBe(false);

      act(() => void dialog.querySelector(".switcher-list")!.dispatchEvent(new Event("scroll")));
      expect(menu.hasAttribute("data-leaving")).toBe(true);
      expect(scopeMenu()).toBe(menu);
      await afterLeave();
      expect(scopeMenu()).toBeNull();
      expect(store.get().switcherOpen).toBe(true);
    });

    it("全局视图直达（全部活跃 / 全部空间）：关闭切换器并切换空间，菜单不留在退出动画里", async () => {
      const { scopeBtn } = mount();
      act(() => scopeBtn.click());
      const [, all] = [...scopeMenu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      act(() => all!.click());
      expect(store.get().switcherOpen).toBe(false);
      await settle();
      expect(scopeMenu()).toBeNull();
    });

    it("矮窗口（390×200）：菜单限高并在内部滚动、仍在按钮下方；五项都能用键盘到达", async () => {
      setViewport(390, 200);
      const rects = new Map<Element, DOMRectInit>();
      const isMenu = (el: HTMLElement): boolean => el.classList.contains("switcher-scope-menu");
      const limited = (natural: number, limit: string): number => (Number.isFinite(Number.parseFloat(limit)) ? Math.min(natural, Number.parseFloat(limit)) : natural);
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
        return isMenu(this) ? limited(156, this.style.maxWidth) : 0;
      });
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return isMenu(this) ? limited(171, this.style.maxHeight) : 0;
      });
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        return DOMRect.fromRect(rects.get(this) ?? { x: 0, y: 0, width: 0, height: 0 });
      });
      const { scopeBtn } = mount();
      rects.set(scopeBtn, { x: 28, y: 27, width: 80, height: 30 });
      act(() => scopeBtn.click());
      await settle();
      const menu = scopeMenu()!;
      // 按钮下方 8px 起，下沿距窗口底 16px：200 − 16 − 65 = 119；上方只有 27 − 8 − 16 = 3，更小，不翻。
      expect(menu.style.top).toBe("65px");
      expect(menu.style.left).toBe("28px");
      expect(menu.style.maxHeight).toBe("119px");
      expect(menu.hasAttribute("data-ready")).toBe(true);
      const options = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
      expect(options).toHaveLength(5);
      key(document.activeElement!, "End");
      expect(document.activeElement).toBe(options[4]);
    });
  });

  describe("样式（读 CSS 文本；真实的布局在浏览器里量）", () => {
    const css = readFileSync("src/web/styles/quick-switcher.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const body = (selector: string): string => {
      const found = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[[\].()*]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1];
      // 找不到规则时不能悄悄通过。
      expect(found, `quick-switcher.css 里缺少 ${selector} 规则`).toBeDefined();
      return found!;
    };

    it("对话框的最小高度服从面板的可用高度：不再写死 240px 撑过 390×200 的面板", () => {
      const switcher = body(".switcher");
      expect(switcher).not.toMatch(/min-height:\s*240px/);
      // 回退行（不认 cqh 的浏览器）在前，认的在后；二者都以窗口放得下为前提才取 240px。
      expect(switcher).toMatch(/min-height:\s*min\(240px,\s*calc\(100vh - 32px\)\)/);
      expect(switcher).toMatch(/min-height:\s*min\(240px,\s*100cqh\)/);
      expect(switcher.indexOf("calc(100vh")).toBeLessThan(switcher.indexOf("100cqh"));
      expect(switcher).toMatch(/max-height:\s*min\(560px,\s*76vh\)/);
    });

    it("搜索栏固定在顶（不收缩），底边 1px 发丝线；结果区吃剩下的高度、自己滚动", () => {
      const bar = body(".switcher-bar");
      expect(bar).toMatch(/flex:\s*none/);
      expect(bar).toMatch(/border-bottom:\s*1px solid/);
      const list = body(".switcher-list");
      expect(list).toMatch(/flex:\s*1/);
      expect(list).toMatch(/min-height:\s*0/);
      expect(list).toMatch(/overflow-y:\s*auto/);
    });

    it("范围菜单：固定定位、起点在 (0, 0)、限高后内部滚动；有淡入与淡出（data-ready / data-leaving）", () => {
      const menu = body(".switcher-scope-menu");
      expect(menu).toMatch(/position:\s*fixed/);
      expect(menu).not.toMatch(/position:\s*absolute/);
      expect(menu).toMatch(/left:\s*0/);
      expect(menu).toMatch(/top:\s*0/);
      expect(menu).toMatch(/overflow-y:\s*auto/);
      expect(body(".switcher-scope-menu[data-ready]")).toMatch(/opacity:\s*1/);
      expect(body(".switcher-scope-menu[data-leaving]")).toMatch(/pointer-events:\s*none/);
      expect(css.indexOf(".switcher-scope-menu[data-leaving]")).toBeGreaterThan(css.indexOf(".switcher-scope-menu[data-ready]"));
      expect(body(".switcher-scope-wrap")).not.toMatch(/position:/);
    });

    it("全站零圆角：这份样式表里没有任何圆角声明", () => {
      expect(css).not.toMatch(/radius/);
    });
  });
});
