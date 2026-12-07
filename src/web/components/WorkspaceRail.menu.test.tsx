import { act, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@shared/types";
import { patchSummary, setLang, store } from "../lib/app";
import { stubApi } from "../lib/archive.fixtures";
import { summary } from "../lib/archive.fixtures";
import { bindT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { buildWorkspaces } from "../lib/workspaces";
import type { MenuEntry } from "./Menu";
import { originMenuEntries } from "./originMenu";
import { ConfirmDialog } from "./Overlays";
import { nodeMenuItems, sessionMenuItems } from "./sessionActions";
import { WorkspaceRail } from "./WorkspaceRail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 侧栏右键菜单的内容来自哪里、动作做完之后焦点落在哪里。
 * 会话行的菜单就是画布节点的那一份（`nodeMenuItems`），Main Agent 那一项的菜单就是画布来源卡的那一份（`originMenuEntries`）：
 * 这里拿同一时刻、同一份状态调用它们，逐项对照名字、顺序、分隔线与可用状态，而不是另抄一份清单。
 * 侧栏与确认框都接在真实的状态上，服务端用假 fetch 应答；归档的结果像真实页面那样由推送（patchSummary）送回来。
 */

const ORIGIN = summary("probe").origin.key;
const T0 = Date.parse("2026-11-21T08:00:00.000Z");
const at = (minute: number): string => new Date(T0 + minute * 60_000).toISOString();

function make(id: string, minute: number, patch: Partial<SessionSummary> = {}): SessionSummary {
  return summary(id, { phase: "done", status: "idle", createdAt: at(minute), updatedAt: at(minute), ...patch });
}

function StoreRail({ focus }: { focus?: string }) {
  const sessions = useStore(store, (state) => state.sessions);
  const list = useMemo(() => Object.values(sessions), [sessions]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set([ORIGIN]));
  return (
    <>
      <WorkspaceRail
        workspaces={buildWorkspaces(list)}
        sessions={list}
        currentScope={{ kind: "all" }}
        expanded={expanded}
        setExpanded={setExpanded}
        {...(focus ? { focusedSessionId: focus, focusedOriginKey: ORIGIN } : {})}
      />
      <ConfirmDialog />
    </>
  );
}

const t = bindT("zh");

const menuEl = (): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>('[role="menu"]')];
  if (found.length !== 1) throw new Error(`应该恰好有一个菜单，实际 ${found.length} 个`);
  return found[0]!;
};
const menuItems = (): HTMLElement[] => [...menuEl().querySelectorAll<HTMLElement>('[role="menuitem"]')];
const labels = (): string[] => menuItems().map((item) => item.textContent ?? "");
const itemNamed = (name: string | RegExp): HTMLElement => {
  const found = menuItems().find((item) => (typeof name === "string" ? item.textContent === name : name.test(item.textContent ?? "")));
  if (!found) throw new Error(`菜单里没有：${String(name)}（现有：${labels().join(" / ")}）`);
  return found;
};
/** 每一项上面有没有分隔线、能不能用：与 `MenuItem` 的 separatorAbove / disabled 对照。 */
const shape = (): Array<{ label: string; sep: boolean; disabled: boolean }> =>
  menuItems().map((item) => ({
    label: item.textContent ?? "",
    sep: item.previousElementSibling?.getAttribute("role") === "separator",
    disabled: item.getAttribute("aria-disabled") === "true",
  }));
const expected = (entries: readonly MenuEntry[]): Array<{ label: string; sep: boolean; disabled: boolean }> =>
  entries.map((entry) => {
    if (!("onSelect" in entry)) throw new Error("侧栏菜单里不该有分组标题或紧凑行");
    return { label: entry.label, sep: entry.separatorAbove === true, disabled: entry.disabled === true };
  });

describe("WorkspaceRail · 右键菜单的内容（单一来源）与动作后的焦点", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let previous: ReturnType<typeof store.get>;

  beforeEach(() => {
    previous = store.get();
    localStorage.clear();
    location.hash = "";
    setLang("zh");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    location.hash = "";
    localStorage.clear();
    store.set(previous);
  });

  /** `archivedCount` 缺省为 0（服务懂归档）；传 `null` 表示老服务（快照里没有这个数）。 */
  const seed = (sessions: SessionSummary[], count: number | null = 0): void => {
    const archivedCount = count ?? undefined;
    act(() => store.set({ sessions: Object.fromEntries(sessions.map((s) => [s.id, s])), archived: {}, archivedCount, confirm: undefined, collapsedOrigins: new Set(), toasts: [] }));
  };
  const mount = (focus?: string): void => {
    act(() => root.render(<StoreRail {...(focus ? { focus } : {})} />));
  };
  const row = (id: string): HTMLElement | null => host.querySelector<HTMLElement>(`[data-rail-row="session:${id}"]`);
  const entry = (): HTMLElement => host.querySelector<HTMLElement>(`.rail-entry[data-rail-origin="${CSS.escape(ORIGIN)}"] .rail-item`)!;
  const contextmenu = (target: HTMLElement): void => {
    target.focus();
    act(() => void target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 100, clientY: 100 })));
  };
  const settled = async (): Promise<void> => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="dialog"]');
  const dialogButton = (name: string): HTMLButtonElement =>
    [...(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((button) => button.textContent?.includes(name))!;

  it("会话行：被指会话的菜单与画布节点同一份（nodeMenuItems），之后隔一条线是列表级的“收起”", () => {
    const sessions = [make("ses_a", 3), make("ses_b", 2, { phase: "running", status: "running", activeRunId: "run_1" }), make("ses_c", 1)];
    seed(sessions);
    mount();
    for (const session of sessions) {
      contextmenu(row(session.id)!);
      expect(menuEl().getAttribute("aria-label")).toBe("会话操作");
      expect(shape()).toEqual([...expected(nodeMenuItems(store.get().sessions[session.id]!, t)), { label: "收起", sep: true, disabled: false }]);
      act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    }
    // 归档与导出只在服务懂归档时出现（与节点菜单同一个判断）。
    contextmenu(row("ses_a")!);
    expect(labels()).toContain("归档");
    expect(labels()).toContain("导出 Markdown");
  });

  it("聚焦页里正在看的那个会话：用聚焦页头部那一份（没有“打开会话”），别的会话行仍有“打开会话”；不足一段时没有列表级的项", () => {
    const sessions = [make("ses_a", 2), make("ses_b", 1)];
    seed(sessions);
    mount("ses_a");
    contextmenu(row("ses_a")!);
    expect(shape()).toEqual(expected(sessionMenuItems(sessions[0]!, t)));
    expect(labels()).not.toContain("打开会话");
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    contextmenu(row("ses_b")!);
    expect(shape()).toEqual(expected(nodeMenuItems(sessions[1]!, t)));
  });

  it("Main Agent 那一项：与画布来源卡同一份（originMenuEntries），之后隔一条线是“收起”；选“隐藏相关节点”改的是同一个偏好，并由读屏播报", () => {
    const sessions = [make("ses_a", 2), make("ses_b", 1)];
    seed(sessions);
    mount();
    contextmenu(entry());
    expect(menuEl().getAttribute("aria-label")).toBe("Main Agent 操作");
    const origin = originMenuEntries({ key: ORIGIN, sessions, collapsed: new Set(), t, announce: () => {}, archiveSupported: true })!;
    expect(shape()).toEqual([...expected(origin), { label: "收起", sep: true, disabled: false }]);
    act(() => itemNamed("隐藏相关节点（2 个会话）").click());
    expect(store.get().collapsedOrigins.has(ORIGIN)).toBe(true);
    expect(host.querySelector('.rail-panel > .sr-only[aria-live="polite"]')?.textContent).toBe("已隐藏这个 Main Agent 的相关节点（2 个会话）");
    expect(document.activeElement).toBe(entry());
    contextmenu(entry());
    expect(labels()[0]).toBe("显示相关节点（2 个会话）");
  });

  it("服务不懂归档（老服务）：会话行与 Main Agent 那一项都没有归档、导出", () => {
    seed([make("ses_a", 2), make("ses_b", 1)], null);
    mount();
    for (const target of [row("ses_a")!, entry()]) {
      contextmenu(target);
      expect(labels().some((label) => /归档|导出/.test(label))).toBe(false);
      act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    }
  });

  it("菜单开着时会话的阶段变了：“中断当前运行”跟着变灰，菜单不关", () => {
    const running = make("ses_b", 2, { phase: "running", status: "running", activeRunId: "run_1" });
    seed([make("ses_a", 3), running]);
    mount();
    contextmenu(row("ses_b")!);
    expect(itemNamed("中断当前运行").getAttribute("aria-disabled")).toBeNull();
    act(() => store.set({ sessions: { ...store.get().sessions, ses_b: { ...running, phase: "done", status: "idle", activeRunId: undefined, seq: running.seq + 1 } } }));
    expect(itemNamed("中断当前运行").getAttribute("aria-disabled")).toBe("true");
  });

  it("归档（不确认）让这一行消失：焦点交给同一列表里的下一行，不落到 body", async () => {
    seed([make("ses_a", 3), make("ses_b", 2), make("ses_c", 1)]);
    mount();
    const order = [...host.querySelectorAll<HTMLElement>('[data-rail-row^="session:"]')].map((el) => el.dataset.railRow);
    const target = order[1]!.slice("session:".length);
    const next = order[2]!;
    const calls = stubApi(() => ({ body: { changed: [target], skipped: [] } }));
    contextmenu(row(target)!);
    act(() => itemNamed("归档").click());
    await settled();
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(["POST /api/sessions/archive"]);
    expect(document.activeElement).toBe(row(target));
    // 服务端的推送把它标成已归档：那一行从侧栏里消失。
    act(() => patchSummary({ ...store.get().sessions[target]!, archivedAt: "2026-11-21T09:00:00.000Z", archivedBy: "user" }));
    expect(row(target)).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect((document.activeElement as HTMLElement).dataset.railRow).toBe(next);
  });

  it("删除记录：确认框打开时焦点在框里；取消后回到这一行（与画布节点一致）；确认删除后这一行消失，焦点交给邻行，不落到 body", async () => {
    seed([make("ses_a", 3), make("ses_b", 2), make("ses_c", 1)]);
    mount();
    const order = [...host.querySelectorAll<HTMLElement>('[data-rail-row^="session:"]')].map((el) => el.dataset.railRow!);
    const last = order[2]!.slice("session:".length);
    const calls = stubApi(() => ({ body: { removed: last } }));

    contextmenu(row(last)!);
    act(() => itemNamed("删除记录").click());
    expect(dialog()?.contains(document.activeElement)).toBe(true);
    act(() => dialogButton("取消").click());
    expect(document.activeElement).toBe(row(last));

    contextmenu(row(last)!);
    act(() => itemNamed("删除记录").click());
    await act(async () => {
      dialogButton("删除记录").click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([`DELETE /api/sessions/${last}`]);
    expect(row(last)).toBeNull();
    // 它是列表里最后一行：交给它上面那一行。
    expect(document.activeElement).not.toBe(document.body);
    expect((document.activeElement as HTMLElement).dataset.railRow).toBe(order[1]);
  });

  it("关闭会话：确认之后那一行还在，焦点回到它（与画布节点一致）", async () => {
    const session = make("ses_a", 2);
    seed([session, make("ses_b", 1)]);
    mount();
    stubApi(() => ({ body: { summary: { ...session, status: "stopped", seq: session.seq + 1 } } }));
    contextmenu(row("ses_a")!);
    act(() => itemNamed("关闭会话").click());
    await act(async () => {
      dialogButton("关闭会话").click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(store.get().sessions.ses_a?.status).toBe("stopped");
    expect(dialog()?.closest(".overlay")?.hasAttribute("data-closing") ?? true).toBe(true);
    expect(document.activeElement).toBe(row("ses_a"));
  });

  it("归档整个 Main Agent 空间：确认后条目整个消失，焦点留在侧栏里，不落到 body", async () => {
    const sessions = [make("ses_a", 2), make("ses_b", 1)];
    seed(sessions);
    mount();
    stubApi(() => ({ body: { changed: sessions.map((s) => s.id), skipped: [] } }));
    contextmenu(entry());
    act(() => itemNamed("归档整个 Main Agent 空间（2 个会话）").click());
    expect(dialog()).not.toBeNull();
    await act(async () => {
      dialogButton("归档").click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    for (const session of sessions) act(() => patchSummary({ ...session, archivedAt: "2026-11-21T09:00:00.000Z", archivedBy: "user" }));
    expect(host.querySelector(".rail-entry")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(host.querySelector(".rail-panel")?.contains(document.activeElement)).toBe(true);
  });

  it("选了一项之后用户自己点到别处：之后那一行消失也不再抢焦点", async () => {
    seed([make("ses_a", 3), make("ses_b", 2)]);
    mount();
    stubApi(() => ({ body: { changed: ["ses_b"], skipped: [] } }));
    contextmenu(row("ses_b")!);
    act(() => itemNamed("归档").click());
    await settled();
    const outside = document.createElement("button");
    document.body.append(outside);
    act(() => {
      outside.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      outside.focus();
    });
    act(() => patchSummary({ ...store.get().sessions.ses_b!, archivedAt: "2026-11-21T09:00:00.000Z", archivedBy: "user" }));
    expect(document.activeElement).toBe(outside);
  });
});
