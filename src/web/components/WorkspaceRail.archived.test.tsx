import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLang, store } from "../lib/app";
import { summary } from "../lib/archive.fixtures";
import { buildWorkspaces } from "../lib/workspaces";
import { WorkspaceRail, WorkspaceTopBar, type WorkspaceRailProps } from "./WorkspaceRail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sessions = [summary("a", { phase: "done" })];
const ORIGIN = sessions[0]!.origin.key;

describe("WorkspaceRail · 侧栏不再有“已归档”入口；窄屏顶栏", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let previous: ReturnType<typeof store.get>;

  beforeEach(() => {
    previous = store.get();
    localStorage.clear();
    location.hash = "";
    setLang("zh");
    store.set({ archivedCount: undefined });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    location.hash = "";
    localStorage.clear();
    store.set(previous);
  });

  const render = (extra: Partial<WorkspaceRailProps> = {}): void =>
    act(() =>
      root.render(<WorkspaceRail workspaces={buildWorkspaces(sessions)} sessions={sessions} currentScope={{ kind: "all" }} expanded={new Set()} setExpanded={() => {}} {...extra} />),
    );
  const current = (): Element[] => [...host.querySelectorAll('[aria-current="page"]')];
  const titleOf = (element: Element | null | undefined): string | undefined => element?.querySelector(".rail-item-title")?.textContent ?? undefined;

  it("有归档、没有归档、服务不报个数：侧栏都没有“已归档”这一行（已归档的会话在设置“历史”里看）", () => {
    for (const archivedCount of [344, 0, undefined]) {
      act(() => store.set({ archivedCount }));
      render();
      expect(host.querySelector(".rail-archived")).toBeNull();
      expect(host.querySelector('[data-rail-view="archived"]')).toBeNull();
      expect(host.querySelector(".rail-nav")?.textContent).not.toContain("已归档");
    }
  });

  it("导航里只剩两个视图行和会话列表：“全部活跃”“全部空间”之后就是 Main Agent 列表，列表之后就是底栏", () => {
    store.set({ archivedCount: 5 });
    render();
    const views = [...host.querySelectorAll("[data-rail-view]")].map((element) => element.getAttribute("data-rail-view"));
    expect(views).toEqual(["active", "all"]);
    const nav = host.querySelector(".rail-nav")!;
    expect(nav.lastElementChild).toBe(host.querySelector(".rail-scroll"));
    expect(host.querySelector(".rail-scroll")?.nextElementSibling).toBeNull();
    expect(nav.nextElementSibling).toBe(host.querySelector(".rail-foot"));
  });

  it("当前空间照常高亮，只有它一个", () => {
    store.set({ archivedCount: 5 });
    render({ currentScope: { kind: "origin", key: ORIGIN } });
    const marked = current();
    expect(marked).toHaveLength(1);
    expect(marked[0]?.closest(".rail-entry")).not.toBeNull();
    expect(host.querySelectorAll("[data-active]")).toHaveLength(1);

    render({ currentScope: { kind: "all" } });
    expect(titleOf(current()[0])).toBe("全部空间");
  });

  it("英文界面也没有", () => {
    setLang("en");
    store.set({ archivedCount: 3 });
    render();
    expect(host.querySelector(".rail-nav")?.textContent).not.toContain("Archived");
  });

  describe("窄屏顶栏", () => {
    it("快切入口写当前空间的名字", () => {
      act(() => root.render(<WorkspaceTopBar currentScope={{ kind: "all" }} />));
      expect(host.querySelector(".ws-topbar-name")?.textContent).toBe("全部空间");

      act(() => root.render(<WorkspaceTopBar currentScope={{ kind: "active" }} />));
      expect(host.querySelector(".ws-topbar-name")?.textContent).toBe("全部活跃");
    });

    it("点开是切换空间的快切器", () => {
      store.set({ switcherOpen: false });
      act(() => root.render(<WorkspaceTopBar currentScope={{ kind: "all" }} />));
      act(() => host.querySelector<HTMLButtonElement>(".ws-topbar-switch")!.click());
      expect(store.get().switcherOpen).toBe(true);
    });
  });
});
