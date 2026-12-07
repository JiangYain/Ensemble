import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parentFields } from "@shared/lineage";
import { replay, toSummary } from "@shared/projection";
import { EventLog, testOrigin } from "@shared/testing";
import type { SessionSummary } from "@shared/types";
import { setLang, store } from "../lib/app";
import { buildWorkspaces, sessionsInScope } from "../lib/workspaces";
import { SessionList } from "./SessionList";
import { WorkspaceRail, type WorkspaceRailProps } from "./WorkspaceRail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 每个 Main Agent 的侧栏右键菜单：从默认收起的条目展开全部，或从聚焦页的六行窗口展开其余会话。
 * 真实的侧栏 + 真实的菜单弹层；会话的先后与可见窗口的规则在 WorkspaceRail.test.tsx 里，这里只管菜单与展开。
 */

const A = "cursor:a";
const B = "cursor:b";
const T0 = Date.parse("2026-11-21T08:00:00.000Z");
const MINUTE = 60_000;

const pad = (n: number): string => String(n).padStart(2, "0");
const idOf = (n: number, origin = A): string => (origin === A ? `ses_${pad(n)}` : `ses_b${pad(n)}`);
const titleOf = (n: number, origin = A): string => (origin === A ? `会话 ${pad(n)}` : `乙会话 ${pad(n)}`);
/** 从 hi 数到 lo 的标题（新→旧），就是根会话在稳定顺序里的样子。 */
const down = (hi: number, lo: number, origin = A): string[] => Array.from({ length: hi - lo + 1 }, (_, i) => titleOf(hi - i, origin));

function make(n: number, origin = A): SessionSummary {
  const log = new EventLog(idOf(n, origin), T0 + n * MINUTE);
  log.created({
    title: titleOf(n, origin),
    harness: "cursor",
    createdAt: new Date(T0 + n * MINUTE).toISOString(),
    origin: testOrigin({ key: origin, host: "cursor", hostLabel: "Cursor", hostTitle: "批量改造" }),
  });
  return { ...toSummary(replay(log.events)!), phase: "done", updatedAt: new Date(T0 + n * MINUTE).toISOString() };
}

/** from … to 号根会话（都是已结束的）。 */
const batch = (from: number, to: number, origin = A): SessionSummary[] =>
  Array.from({ length: to - from + 1 }, (_, i) => make(from + i, origin));

/** 偶数下标的在运行：这个 Main Agent 因此从“最近”换到“进行中”那一段，条目整个重新挂载。 */
const churn = (sessions: readonly SessionSummary[]): SessionSummary[] =>
  sessions.map((session, index) => ({ ...session, phase: index % 2 === 0 ? "running" : "failed" }));

const menus = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role="menu"]')];
const menuEl = (): HTMLElement => {
  const found = menus();
  if (found.length !== 1) throw new Error(`应该恰好有一个菜单，实际 ${found.length} 个`);
  return found[0]!;
};
async function expectMenuPosition(x: number, y: number): Promise<void> {
  const menu = menuEl();
  await vi.waitFor(() => expect(menu.hasAttribute("data-ready")).toBe(true));
  expect(menu.style.left).toBe(`${x}px`);
  expect(menu.style.top).toBe(`${y}px`);
}
const menuItems = (): HTMLElement[] => [...menuEl().querySelectorAll<HTMLElement>('[role="menuitem"]')];
const items = (): string[] => menuItems().map((entry) => entry.textContent ?? "");
/** 列表级的“展开 / 收起”：有它时总在菜单最后（被指对象自己的动作在前）。 */
const item = (): HTMLElement => menuItems().at(-1)!;
const listLabel = (): string => item().textContent ?? "";
/** 打开菜单时焦点落在第一项上。 */
const firstItem = (): HTMLElement => menuItems()[0]!;

function contextmenu(target: Element, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 120, clientY: 210, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}
function press(name: string, init: KeyboardEventInit = {}, target: EventTarget = document.activeElement ?? document.body): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }));
  });
}

/** 键盘选列表级的那一项：它在最后，End 走到它，回车选择。 */
function chooseList(): void {
  press("End");
  press("Enter");
}

function RailPage(props: Omit<WorkspaceRailProps, "expanded" | "setExpanded">) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  return <WorkspaceRail {...props} expanded={expanded} setExpanded={setExpanded} />;
}

describe("WorkspaceRail · 会话列表的右键菜单", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let previous: ReturnType<typeof store.get>;

  beforeEach(() => {
    previous = store.get();
    localStorage.clear();
    location.hash = "";
    setLang("zh");
    // happy-dom 没有布局，给菜单和触发行固定的矩形以核对锚点坐标。
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("menu") ? 240 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("menu") ? 120 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("menu")) return DOMRect.fromRect({ x: 0, y: 0, width: 240, height: 120 });
      if (this.classList.contains("rail-sibling") || this.classList.contains("rail-item")) {
        return DOMRect.fromRect({ x: 60, y: 300, width: 200, height: 24 });
      }
      return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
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
    location.hash = "";
    localStorage.clear();
    store.set(previous);
  });

  /** 在同一个 root 里反复渲染，像真实页面里换会话、来新事件那样：页面的展开状态和侧栏的窗口位置会留着。 */
  const render = (
    sessions: readonly SessionSummary[],
    focus?: string,
    origin = A,
    view: Partial<Pick<WorkspaceRailProps, "currentScope">> = {},
  ): void => {
    act(() =>
      root.render(
        <RailPage
          workspaces={buildWorkspaces(sessions)}
          sessions={sessions}
          currentScope={{ kind: "origin", key: origin }}
          {...(focus ? { focusedSessionId: focus, focusedOriginKey: origin } : {})}
          {...view}
        />,
      ),
    );
  };

  const originEntry = (origin: string): HTMLElement | null =>
    host.querySelector<HTMLElement>(`.rail-entry[data-rail-origin="${origin}"]`);
  const entryOf = (origin = A): HTMLElement => originEntry(origin)!.querySelector<HTMLElement>(".rail-item")!;
  const siblingRows = (origin?: string): HTMLElement[] =>
    [...((origin ? originEntry(origin) : host)?.querySelectorAll<HTMLElement>(".rail-siblings .rail-sibling:not(.rail-sibling--more)") ?? [])];
  const rowTitle = (row: HTMLElement): string => row.querySelector(".rail-sibling-title")?.textContent ?? "";
  const titles = (origin?: string): string[] => siblingRows(origin).map(rowTitle);
  const rowOf = (title: string): HTMLElement => {
    const found = siblingRows().find((row) => rowTitle(row) === title);
    if (!found) throw new Error(`侧栏里没有这一行：${title}（现有：${titles().join(" / ")}）`);
    return found;
  };
  const moreRow = (): HTMLElement | null => host.querySelector<HTMLElement>(".rail-sibling--more");
  const announcement = (): string => host.querySelector('.rail-panel > .sr-only[aria-live="polite"]')?.textContent ?? "";

  /** 把同一批会话交给列表视图渲染，读出它的行序。 */
  const listOrder = (sessions: readonly SessionSummary[]): string[] => {
    const listHost = document.createElement("div");
    document.body.append(listHost);
    const listRoot = createRoot(listHost);
    try {
      act(() => listRoot.render(<SessionList sessions={sessions} />));
      return [...listHost.querySelectorAll<HTMLElement>(".slist-row .slist-title")].map((el) => el.textContent ?? "");
    } finally {
      act(() => listRoot.unmount());
      listHost.remove();
    }
  };

  it("会话多于露出的 6 行：在会话行上右键拦下原生菜单，会话自己的动作之后是列表级的“展开”，数的是被藏起来的个数，贴着指针", async () => {
    render(batch(1, 13), idOf(13));
    const event = contextmenu(rowOf(titleOf(11)), { clientX: 120, clientY: 210 });
    expect(event.defaultPrevented).toBe(true);
    expect(menuEl().getAttribute("aria-label")).toBe("会话操作");
    expect(listLabel()).toBe("展开其余 7 个会话");
    expect(items()[0]).toBe("打开会话");
    expect(item().querySelector("svg path")?.getAttribute("d")).toBeTruthy();
    await expectMenuPosition(120, 210);
    // 打开菜单本身不改任何东西：行、顺序、“另有 n 个会话”原样。
    expect(titles()).toEqual(down(13, 8));
    expect(moreRow()?.textContent).toBe("另有 7 个会话");
  });

  it("聚焦空间默认已露出全部 6 行：仍接管右键，给被指对象自己的菜单，没有“展开 / 收起”，也不留多余的分隔线", () => {
    render(batch(1, 6), idOf(6));
    for (const target of [rowOf(titleOf(4)), entryOf()]) {
      expect(target.getAttribute("aria-haspopup")).toBe("menu");
      const event = contextmenu(target);
      expect(event.defaultPrevented).toBe(true);
      expect(items().some((label) => /展开|收起/.test(label))).toBe(false);
      // 最后一项之后没有分隔线，分隔线也不会落在第一项之前。
      const marks = [...menuEl().querySelectorAll('[role="menuitem"], [role="separator"]')].map((el) => el.getAttribute("role"));
      expect(marks[0]).toBe("menuitem");
      expect(marks.at(-1)).toBe("menuitem");
      expect(marks.join(" ")).not.toContain("separator separator");
      press("Escape");
      expect(document.activeElement).toBe(target);
    }
  });

  it("点“展开”：列出全部会话（先后与列表视图完全一致），“另有 n 个会话”消失；菜单关闭、焦点回到被右键的那一行，读屏播报", () => {
    const sessions = batch(1, 13);
    render(sessions, idOf(13));
    const row = rowOf(titleOf(11));
    row.focus();
    contextmenu(row);
    act(() => item().click());

    expect(menus()).toHaveLength(0);
    expect(titles()).toEqual(down(13, 1));
    expect(titles()).toEqual(listOrder(sessions));
    expect(moreRow()).toBeNull();
    expect(document.activeElement).toBe(row);
    expect(announcement()).toBe("已展开，共 13 个会话");
    // 展开只是多露出行：当前会话仍是同一行，只靠高亮标出。
    expect(siblingRows().filter((r) => r.hasAttribute("data-active")).map(rowTitle)).toEqual([titleOf(13)]);
  });

  it("已经展开：同一项变成“收起（只显示 6 个会话）”，点了回到展开之前那一段，“另有 n 个会话”回来、数字如实", () => {
    const ten = batch(1, 10);
    // 当前是 02：窗口是 07 … 02（见 WorkspaceRail.test.tsx 的窗口规则）。
    render(ten, idOf(2));
    expect(titles()).toEqual(down(7, 2));
    contextmenu(rowOf(titleOf(5)));
    act(() => item().click());
    expect(titles()).toEqual(down(10, 1));

    contextmenu(rowOf(titleOf(5)));
    expect(listLabel()).toBe("收起（只显示 6 个会话）");
    expect(item().querySelector("svg path")?.getAttribute("d")).toBeTruthy();
    act(() => item().click());
    expect(titles()).toEqual(down(7, 2));
    expect(moreRow()?.textContent).toBe("另有 4 个会话");
    expect(announcement()).toBe("已收起，显示 6 个会话");
  });

  it("展开之后当前会话仍在视野里：对当前行请求最少的滚动（nearest）", () => {
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value: scroll, configurable: true, writable: true });
    try {
      render(batch(1, 10), idOf(2));
      contextmenu(rowOf(titleOf(5)));
      act(() => item().click());
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
      expect(scroll.mock.contexts[0]).toBe(rowOf(titleOf(2)));
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  it("三处都能打开菜单，列表级的那一项都一样：会话行（会话操作）、“另有 n 个会话”（只有这一项）、Main Agent 自己那一项（Main Agent 操作）", () => {
    render(batch(1, 13), idOf(13));
    for (const [target, label, only] of [
      [rowOf(titleOf(12)), "会话操作", false],
      [moreRow()!, "会话列表操作", true],
      [entryOf(), "Main Agent 操作", false],
    ] as const) {
      const event = contextmenu(target);
      expect(event.defaultPrevented).toBe(true);
      expect(menuEl().getAttribute("aria-label")).toBe(label);
      expect(listLabel()).toBe("展开其余 7 个会话");
      expect(items().length === 1).toBe(only);
      // 只有这一项时没有分隔线；前面有被指对象的动作时，它上面有一条。
      expect(item().previousElementSibling?.getAttribute("role") === "separator").toBe(!only);
      press("Escape");
      expect(menus()).toHaveLength(0);
    }
  });

  const overviewViews = [
    { name: "Main Agent 画布", currentScope: { kind: "origin", key: A }, viewMode: "canvas" },
    { name: "列表视图", currentScope: { kind: "origin", key: A }, viewMode: "list" },
    { name: "全部空间", currentScope: { kind: "all" }, viewMode: "canvas" },
    { name: "全部活跃", currentScope: { kind: "active" }, viewMode: "canvas" },
  ] as const;
  it.each(overviewViews)("$name 下，只有一个会话的条目也能用右键展开和收起", ({ currentScope, viewMode }) => {
    act(() => store.set({ viewMode }));
    render([make(1)], undefined, A, { currentScope });
    const trigger = entryOf();
    expect(titles()).toEqual([]);
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(contextmenu(trigger).defaultPrevented).toBe(true);
    expect(listLabel()).toBe("展开 1 个会话");
    expect(trigger.hasAttribute("data-menu-open")).toBe(true);
    expect(location.hash).toBe("");
    act(() => item().click());
    expect(titles()).toEqual([titleOf(1)]);
    expect(document.activeElement).toBe(trigger);
    expect(announcement()).toBe("已展开，共 1 个会话");
    expect(trigger.hasAttribute("data-menu-open")).toBe(false);

    contextmenu(trigger);
    expect(listLabel()).toBe("收起");
    act(() => item().click());
    expect(titles()).toEqual([]);
    expect(announcement()).toBe("已收起");
  });

  it("进行中、最近、更早都能独立展开；收起更早分段时关闭菜单，重开后保留展开", () => {
    const earlier = "cursor:earlier";
    const newer = Array.from({ length: 4 }, (_, i) => make(31 + i, `cursor:newer-${i}`));
    render([...churn(batch(1, 2)), make(30, B), make(3, earlier), ...newer]);
    expect(originEntry(earlier)).toBeNull();
    const showEarlier = host.querySelector<HTMLButtonElement>(".rail-section-toggle")!;
    act(() => showEarlier.click());
    for (const [scope, label, count] of [[A, "进行中", 2], [B, "最近", 1], [earlier, "更早", 1]] as const) {
      const trigger = entryOf(scope);
      expect(trigger.closest(".rail-section")?.querySelector(".rail-section-label, .rail-section-toggle")?.textContent).toContain(label);
      contextmenu(trigger);
      expect(listLabel()).toBe(`展开 ${count} 个会话`);
      act(() => item().click());
      expect(titles(scope)).toHaveLength(count);
    }

    contextmenu(entryOf(earlier));
    act(() => showEarlier.click());
    expect(menus()).toHaveLength(0);
    act(() => showEarlier.click());
    expect(titles(earlier)).toEqual([titleOf(3, earlier)]);
  });

  it("长列表留在侧栏滚动区；展开条目和从末行收起都把条目留在视野里", () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value: scrollIntoView, configurable: true, writable: true });
    try {
      render(batch(1, 115));
      const trigger = entryOf();
      contextmenu(trigger);
      expect(listLabel()).toBe("展开 115 个会话");
      act(() => item().click());
      expect(titles()).toEqual(down(115, 1));
      const scroll = host.querySelector(".rail-scroll")!;
      const last = rowOf(titleOf(1));
      expect(scroll.contains(last)).toBe(true);
      expect(scroll.closest(".rail-nav")?.nextElementSibling?.className).toBe("rail-foot");
      expect(host.querySelector(".rail-foot .rail-settings")?.closest(".rail-scroll")).toBeNull();

      contextmenu(last);
      act(() => item().click());
      expect(titles()).toEqual([]);
      expect(document.activeElement).toBe(trigger);
      expect(scrollIntoView.mock.calls).toEqual([[{ block: "nearest" }], [{ block: "nearest" }]]);
      expect(scrollIntoView.mock.contexts).toEqual([trigger, trigger]);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  it("按根来源计入嵌套与汇聚会话，菜单数量、总数徽标和列表行一致", () => {
    const rootA = make(1);
    const rootB = make(2, B);
    const nested = { ...make(3, B), ...parentFields([rootA.id]) };
    const joined = { ...make(4, B), ...parentFields([nested.id, rootB.id]) };
    const all = [joined, rootB, nested, rootA];
    render(all);
    expect(entryOf().querySelector(".rail-count")?.textContent).toBe("3");
    contextmenu(entryOf());
    expect(listLabel()).toBe("展开 3 个会话");
    act(() => item().click());
    expect(titles(A)).toEqual([rootA.title, nested.title, joined.title]);
    expect(titles(A)).toEqual(listOrder(sessionsInScope(all, { kind: "origin", key: A })));
    expect(entryOf(B).querySelector(".rail-count")?.textContent).toBe("1");
    contextmenu(entryOf(B));
    expect(listLabel()).toBe("展开 1 个会话");
    act(() => item().click());
    expect(titles(B)).toEqual([rootB.title]);
  });

  it("聚焦页下也能展开别的 Main Agent；点它的会话行进入聚焦页，保留展开并高亮当前会话", () => {
    const all = [...batch(1, 13), ...batch(1, 9, B)];
    render(all, idOf(13));
    expect(titles(B)).toEqual([]);
    expect(contextmenu(entryOf(B)).defaultPrevented).toBe(true);
    expect(listLabel()).toBe("展开 9 个会话");
    act(() => item().click());
    expect(titles(A)).toEqual(down(13, 8));
    expect(titles(B)).toEqual(down(9, 1, B));
    expect(siblingRows(B).some((row) => row.hasAttribute("data-active"))).toBe(false);

    act(() => rowOf(titleOf(8, B)).click());
    expect(location.hash).toBe(`#/s/${idOf(8, B)}`);
    render(all, idOf(8, B), B);
    expect(titles(A)).toEqual([]);
    expect(titles(B)).toEqual(down(9, 1, B));
    expect(rowOf(titleOf(8, B)).getAttribute("aria-current")).toBe("page");
  });

  it("点“另有 n 个会话”这一行本身仍是回到该空间的概览（右键没有改它的去向）", () => {
    render(batch(1, 9), idOf(9));
    contextmenu(moreRow()!);
    press("Escape");
    act(() => moreRow()!.click());
    expect(location.hash).toBe("#/m/cursor%3Aa");
  });

  it("展开过的 Main Agent 条目左键仍进入该空间的概览", () => {
    render([...batch(1, 9), make(1, B)], idOf(9));
    contextmenu(entryOf(B));
    act(() => item().click());
    act(() => entryOf(B).click());
    expect(location.hash).toBe("#/m/cursor%3Ab");
  });

  it("右键在会话行上并不打开会话，也不换当前会话", () => {
    render(batch(1, 13), idOf(13));
    contextmenu(rowOf(titleOf(9)));
    expect(location.hash).toBe("");
    expect(siblingRows().filter((r) => r.hasAttribute("aria-current")).map(rowTitle)).toEqual([titleOf(13)]);
  });

  it("macOS 上 Ctrl+点击也是右键：同样打开这个菜单", async () => {
    render(batch(1, 13), idOf(13));
    const event = contextmenu(rowOf(titleOf(12)), { button: 0, ctrlKey: true, clientX: 90, clientY: 130 });
    expect(event.defaultPrevented).toBe(true);
    await expectMenuPosition(90, 130);
  });

  it("各 Main Agent 独立记住展开状态，切换会话和概览仍保留已展开的列表", () => {
    const all = [...batch(1, 10), ...batch(1, 8, B)];
    render(all, idOf(10));
    contextmenu(rowOf(titleOf(8)));
    act(() => item().click());
    expect(titles()).toEqual(down(10, 1));

    // 换到 B：B 的窗口从最上面开始，A 的全部会话仍看得见。
    render(all, idOf(8, B), B);
    expect(titles(A)).toEqual(down(10, 1));
    expect(titles(B)).toEqual(down(8, 3, B));
    expect(moreRow()?.textContent).toBe("另有 2 个会话");
    render(all, idOf(7));
    expect(titles(A)).toEqual(down(10, 1));
    expect(titles(B)).toEqual([]);
    expect(moreRow()).toBeNull();
    render(all, idOf(3));
    expect(titles()).toEqual(down(10, 1));

    render(all);
    expect(titles()).toEqual(down(10, 1));
    expect(host.querySelector(".rail-sibling[data-active]")).toBeNull();
    render(all, idOf(4));
    expect(titles()).toEqual(down(10, 1));

    // 在 B 里展开不影响 A，反之亦然：A 收起后 B 仍是展开的。
    contextmenu(entryOf(B));
    act(() => item().click());
    act(() => store.set({ viewMode: "list" }));
    render(all, undefined, A, { currentScope: { kind: "all" } });
    expect(titles(A)).toEqual(down(10, 1));
    expect(titles(B)).toEqual(down(8, 1, B));
    render(all, idOf(4));
    contextmenu(rowOf(titleOf(4)));
    expect(listLabel()).toBe("收起（只显示 6 个会话）");
    act(() => item().click());
    expect(titles(A)).toEqual(down(9, 4));
    expect(titles(B)).toEqual(down(8, 1, B));
    render(all, idOf(8, B), B);
    expect(titles()).toEqual(down(8, 1, B));
  });

  it("展开之后新会话来了：它出现在顶部，列表仍是全部；“收起”数的是此刻真正露出的行数", () => {
    const ten = batch(1, 10);
    render(ten, idOf(10));
    contextmenu(rowOf(titleOf(9)));
    act(() => item().click());
    render([...ten, make(11)], idOf(10));
    expect(titles()).toEqual(down(11, 1));
    contextmenu(rowOf(titleOf(9)));
    expect(listLabel()).toBe("收起（只显示 6 个会话）");
  });

  it("菜单开着时被右键的那一行保持悬停外观（data-menu-open），别的行没有；关闭后恢复", () => {
    render(batch(1, 13), idOf(13));
    const row = rowOf(titleOf(11));
    contextmenu(row);
    expect(row.hasAttribute("data-menu-open")).toBe(true);
    expect(siblingRows().filter((r) => r.hasAttribute("data-menu-open"))).toEqual([row]);
    expect(moreRow()!.hasAttribute("data-menu-open")).toBe(false);
    expect(entryOf().hasAttribute("data-menu-open")).toBe(false);
    press("Escape");
    expect(menus()).toHaveLength(0);
    expect(host.querySelectorAll("[data-menu-open]")).toHaveLength(0);

    // 在“另有 n 个会话”上右键：标记落在那一行，而不是别处。
    contextmenu(moreRow()!);
    expect(moreRow()!.hasAttribute("data-menu-open")).toBe(true);
    expect(siblingRows().some((r) => r.hasAttribute("data-menu-open"))).toBe(false);
  });

  it("菜单开着再右键另一行：旧菜单被换掉，只剩一个，标记跟着走", async () => {
    render(batch(1, 13), idOf(13));
    const first = rowOf(titleOf(12));
    const second = rowOf(titleOf(10));
    contextmenu(first);
    contextmenu(second, { clientX: 150, clientY: 240 });
    await expectMenuPosition(150, 240);
    expect(first.hasAttribute("data-menu-open")).toBe(false);
    expect(second.hasAttribute("data-menu-open")).toBe(true);
  });

  it("键盘：行上按菜单键或 Shift+F10 打开同一个菜单，放在这一行左上角偏内；Esc 回到这一行，回车选择", async () => {
    render(batch(1, 13), idOf(13));
    const row = rowOf(titleOf(11));
    row.focus();
    press("ContextMenu", {}, row);
    const event = contextmenu(row, { button: 0, clientX: 0, clientY: 0 });
    expect(event.defaultPrevented).toBe(true);
    // 触发行的包围盒（测试里固定为 x=60, y=300），加画布节点同一个键盘偏移 14。
    await expectMenuPosition(60 + 14, 300 + 14);
    expect(document.activeElement).toBe(firstItem());
    press("Escape");
    expect(menus()).toHaveLength(0);
    expect(document.activeElement).toBe(row);

    press("F10", { shiftKey: true }, row);
    contextmenu(row, { button: 0, clientX: 0, clientY: 0 });
    chooseList();
    expect(titles()).toEqual(down(13, 1));
    expect(document.activeElement).toBe(row);
  });

  it("没有收到按键、但 contextmenu 的坐标是 (0,0)：也当作键盘来的（有的浏览器就是这样报的），放在这一行左上角偏内", async () => {
    render(batch(1, 13), idOf(13));
    const row = rowOf(titleOf(11));
    contextmenu(row, { button: 0, clientX: 0, clientY: 0 });
    await expectMenuPosition(60 + 14, 300 + 14);
  });

  it("按过别的键、或点过一下之后，下一次 contextmenu 不再被当成来自键盘（坐标可信）", async () => {
    render(batch(1, 13), idOf(13));
    const row = rowOf(titleOf(11));
    press("ContextMenu", {}, row);
    act(() => {
      row.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    contextmenu(row, { clientX: 77, clientY: 88 });
    await expectMenuPosition(77, 88);
  });

  const menuKeys: Array<[string, KeyboardEventInit]> = [
    ["ContextMenu", {}],
    ["F10", { shiftKey: true }],
  ];
  it.each(menuKeys)("非聚焦条目用 %s 打开菜单，Esc 回到条目，回车展开", async (key, init) => {
    render([make(1)]);
    const trigger = entryOf();
    trigger.focus();
    press(key, init, trigger);
    contextmenu(trigger, { button: 0, clientX: 160, clientY: 312 });
    expect(listLabel()).toBe("展开 1 个会话");
    expect(document.activeElement).toBe(firstItem());
    await expectMenuPosition(60 + 14, 300 + 14);
    press("Escape");
    expect(document.activeElement).toBe(trigger);
    expect(menus()).toHaveLength(0);

    press(key, init, trigger);
    contextmenu(trigger, { button: 0, clientX: 0, clientY: 0 });
    chooseList();
    expect(titles()).toEqual([titleOf(1)]);
    expect(document.activeElement).toBe(trigger);
  });

  it.each(menuKeys)("按下 %s 之后 contextmenu 带着非零坐标（有的浏览器报的是元素中心）：仍当作键盘来的，放在这一行左上角偏内，不跟着那个坐标", async (key, init) => {
    render(batch(1, 13), idOf(13));
    const row = rowOf(titleOf(11));
    press(key, init, row);
    contextmenu(row, { button: 0, clientX: 160, clientY: 312 });
    await expectMenuPosition(60 + 14, 300 + 14);
  });

  it("F10 单独按不是菜单键（Windows 上它是激活菜单栏）：之后的 contextmenu 按指针坐标", async () => {
    render(batch(1, 13), idOf(13));
    const row = rowOf(titleOf(11));
    press("F10", {}, row);
    contextmenu(row, { clientX: 77, clientY: 88 });
    await expectMenuPosition(77, 88);
  });

  it("菜单键只管紧随其后的那一次 contextmenu：用完就清，没有新的按键时再来一次，按指针坐标", async () => {
    render(batch(1, 13), idOf(13));
    const row = rowOf(titleOf(11));
    press("ContextMenu", {}, row);
    contextmenu(row, { button: 0, clientX: 160, clientY: 312 });
    await expectMenuPosition(60 + 14, 300 + 14);
    press("Escape");
    // 没有新的按键、也没有 pointerdown（比如脚本派发的事件）：上一次的标记已经用掉了。
    contextmenu(row, { clientX: 77, clientY: 88 });
    await expectMenuPosition(77, 88);
  });

  it("再打开菜单时先清掉上一次的播报：同样的话下次再说，读屏才会再读一遍", () => {
    render(batch(1, 13), idOf(13));
    contextmenu(rowOf(titleOf(11)));
    act(() => item().click());
    expect(announcement()).toBe("已展开，共 13 个会话");
    contextmenu(rowOf(titleOf(11)));
    expect(announcement()).toBe("");
  });

  it("收起时被右键的那一行不在窗口里了：焦点交给当前会话，不落到页面开头", () => {
    render(batch(1, 10), idOf(2));
    contextmenu(rowOf(titleOf(5)));
    act(() => item().click());
    // 10 号只有展开着才看得见：键盘走到它，再收起。
    const far = rowOf(titleOf(10));
    far.focus();
    press("ContextMenu", {}, far);
    contextmenu(far, { button: 0, clientX: 0, clientY: 0 });
    expect(listLabel()).toBe("收起（只显示 6 个会话）");
    chooseList();
    expect(far.isConnected).toBe(false);
    expect(titles()).toEqual(down(7, 2));
    expect(document.activeElement).toBe(rowOf(titleOf(2)));
  });

  it("菜单开着时这个 Main Agent 的条目被换到另一段（整个重新挂载）：选了之后焦点仍交给现存的当前会话行，标记跟着换过去", () => {
    const ten = batch(1, 10);
    render(ten, idOf(2));
    contextmenu(rowOf(titleOf(5)));
    act(() => item().click());
    const far = rowOf(titleOf(10));
    far.focus();
    press("ContextMenu", {}, far);
    contextmenu(far, { button: 0, clientX: 0, clientY: 0 });

    // 此刻全体变成“在运行”：条目从“最近”换到“进行中”，旧的那一行已经摘下来，菜单还开着。
    render(churn(ten), idOf(2));
    expect(host.querySelector(".rail-section-label")?.textContent).toBe("进行中");
    expect(far.isConnected).toBe(false);
    expect(menus()).toHaveLength(1);
    // 菜单所指的那一行（按会话认，不按元素认）在新挂载的列表里继续带着标记。
    expect(rowOf(titleOf(10)).hasAttribute("data-menu-open")).toBe(true);

    chooseList();
    expect(titles()).toEqual(down(7, 2));
    expect(document.activeElement).toBe(rowOf(titleOf(2)));
  });

  it("别的 Main Agent 换分段时，菜单和焦点跟随同一条目，收起后焦点回到它的条目", () => {
    const a = batch(1, 10);
    const b = batch(1, 3, B);
    render([...a, ...b], idOf(10));
    contextmenu(entryOf(B));
    chooseList();
    const oldRow = rowOf(titleOf(3, B));
    contextmenu(oldRow);
    render([...a, ...churn(b)], idOf(10));
    expect(oldRow.isConnected).toBe(false);
    const remounted = rowOf(titleOf(3, B));
    expect(remounted.hasAttribute("data-menu-open")).toBe(true);
    expect(listLabel()).toBe("收起");
    press("Escape");
    expect(document.activeElement).toBe(remounted);

    // 再开一次菜单后把条目换回“最近”，选择时原触发行又已重挂。
    contextmenu(remounted);
    render([...a, ...b], idOf(10));
    expect(remounted.isConnected).toBe(false);
    chooseList();
    expect(titles(B)).toEqual([]);
    expect(document.activeElement).toBe(entryOf(B));
    expect(titles(A)).toEqual(down(10, 5));
  });

  it("菜单开着时会话数降到不足一段（归档、删除了）：菜单自己收起，不留一个指着空的菜单", () => {
    render(batch(1, 13), idOf(13));
    const trigger = rowOf(titleOf(11));
    contextmenu(trigger);
    expect(menus()).toHaveLength(1);
    render(batch(9, 13), idOf(13));
    expect(menus()).toHaveLength(0);
    expect(host.querySelectorAll("[data-menu-open]")).toHaveLength(0);
    expect(document.activeElement).toBe(trigger);
  });

  it("离开聚焦页时，六行窗口消失会关闭菜单，已展开的行和菜单继续显示", () => {
    const sessions = batch(1, 13);
    render(sessions, idOf(13));
    contextmenu(rowOf(titleOf(11)));
    expect(menus()).toHaveLength(1);
    render(sessions);
    expect(menus()).toHaveLength(0);
    expect(titles()).toEqual([]);

    contextmenu(entryOf());
    act(() => item().click());
    render(sessions, idOf(13));
    const trigger = rowOf(titleOf(11));
    contextmenu(trigger);
    expect(listLabel()).toBe("收起（只显示 6 个会话）");
    render(sessions);
    expect(listLabel()).toBe("收起");
    expect(trigger.hasAttribute("data-menu-open")).toBe(true);
  });

  it("切换所属 Main Agent 时，菜单取决于原条目的列表是否仍露出", () => {
    const all = [...batch(1, 10), ...batch(1, 8, B)];
    render(all, idOf(10));
    contextmenu(entryOf());
    expect(menus()).toHaveLength(1);
    // A 的条目还在，但它的六行窗口消失了。
    render(all, idOf(8, B), B);
    expect(menus()).toHaveLength(0);
    expect(host.querySelectorAll("[data-menu-open]")).toHaveLength(0);

    // 先指向收起的 A，再进入 A，菜单依当前露出的六行更新；再次离开仍会关闭。
    contextmenu(entryOf());
    expect(listLabel()).toBe("展开 10 个会话");
    render(all, idOf(10));
    expect(listLabel()).toBe("展开其余 4 个会话");
    render(all, idOf(8, B), B);
    expect(menus()).toHaveLength(0);

    contextmenu(entryOf());
    expect(listLabel()).toBe("展开 10 个会话");
    act(() => item().click());
    render(all, idOf(10));
    contextmenu(entryOf());
    render(all, idOf(8, B), B);
    expect(listLabel()).toBe("收起");
    expect(entryOf().hasAttribute("data-menu-open")).toBe(true);
    expect(entryOf(B).hasAttribute("data-menu-open")).toBe(false);
  });

  it("归档移走触发的会话行，或归档清空该 Main Agent，都会关闭原菜单", () => {
    const a = make(1);
    const b1 = make(1, B);
    const b2 = make(2, B);
    render([a, b1, b2]);
    contextmenu(entryOf(B));
    act(() => item().click());
    contextmenu(rowOf(b2.title));
    render([a, b1]);
    expect(titles(B)).toEqual([b1.title]);
    expect(menus()).toHaveLength(0);

    contextmenu(entryOf(B));
    expect(listLabel()).toBe("收起");
    render([a]);
    expect(originEntry(B)).toBeNull();
    expect(menus()).toHaveLength(0);
    expect(host.querySelectorAll("[data-menu-open]")).toHaveLength(0);
  });

  it("侧栏不弹悬停提示，“另有 n 个会话”通过读屏描述说明怎样展开", () => {
    render(batch(1, 13), idOf(13));
    expect(host.querySelector(".rail-panel [data-tip]")).toBeNull();
    expect(moreRow()!.getAttribute("aria-description")).toBe("右键展开其余会话");
    contextmenu(rowOf(titleOf(11)));
    act(() => item().click());
    expect(moreRow()).toBeNull();
  });

  it("英文界面：文案与单复数", () => {
    act(() => setLang("en"));
    // 7 个：露出 6 个，被藏起来的只有 1 个。
    render(batch(1, 7), idOf(7));
    expect(moreRow()!.getAttribute("aria-description")).toBe("Right-click to show the rest");
    contextmenu(rowOf(titleOf(6)));
    expect(menuEl().getAttribute("aria-label")).toBe("Session actions");
    expect(listLabel()).toBe("Show the other 1 session");
    act(() => item().click());
    expect(announcement()).toBe("Expanded, 7 sessions in total");

    contextmenu(rowOf(titleOf(6)));
    expect(listLabel()).toBe("Collapse (show only 6 sessions)");
    act(() => item().click());
    expect(announcement()).toBe("Collapsed, showing 6 sessions");

    render(batch(1, 13), idOf(13));
    contextmenu(rowOf(titleOf(11)));
    expect(listLabel()).toBe("Show the other 7 sessions");

    render([make(1)]);
    contextmenu(entryOf());
    expect(listLabel()).toBe("Show 1 session");
    act(() => item().click());
    expect(announcement()).toBe("Expanded, 1 session in total");
    contextmenu(entryOf());
    expect(listLabel()).toBe("Collapse");
    act(() => item().click());
    expect(announcement()).toBe("Collapsed");
    render(batch(1, 2));
    contextmenu(entryOf());
    expect(listLabel()).toBe("Show 2 sessions");
  });
});
