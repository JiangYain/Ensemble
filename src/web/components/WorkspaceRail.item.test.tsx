import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLang, store } from "../lib/app";
import { summary } from "../lib/archive.fixtures";
import { buildWorkspaces } from "../lib/workspaces";
import { WorkspaceRail } from "./WorkspaceRail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sessions = [summary("a", { phase: "done" })];

// 布局以浏览器测得的实际位置为准，这里验证图标与文字的 DOM 结构。
describe("WorkspaceRail · 一项（Main Agent、全部活跃、全部空间）里图标与文字的竖向关系", () => {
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
    act(() => root.render(<WorkspaceRail workspaces={buildWorkspaces(sessions)} sessions={sessions} currentScope={{ kind: "all" }} expanded={new Set()} setExpanded={() => {}} />));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    location.hash = "";
    localStorage.clear();
    store.set(previous);
  });

  const items = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>(".rail-item")];
  const classes = (parent: Element): string[] => [...parent.children].map((child) => child.className);

  describe("骨架：图标不在标题行里", () => {
    it("三类项都在（全部活跃、全部空间、一个 Main Agent），不多不少", () => {
      expect(items().map((item) => item.querySelector(".rail-item-title")?.textContent)).toEqual([
        "全部活跃",
        "全部空间",
        expect.stringMatching(/\S/), // 唯一的 Main Agent 项，标题取决于夹具里的来源
      ]);
      expect(host.querySelectorAll(".rail-entry .rail-item")).toHaveLength(1);
    });

    it("图标是整项的直接子元素，排在文字列之前；标题行里只有标题与徽标，图标不在里面", () => {
      for (const item of items()) {
        expect(classes(item), item.textContent ?? "").toEqual(["rail-item-ico", "rail-item-body"]);
        const top = item.querySelector(".rail-item-top")!;
        expect(top.parentElement?.className).toBe("rail-item-body");
        expect(classes(top)).toEqual(["rail-item-title", "rail-item-badges"]);
        expect(top.querySelector(".rail-item-ico")).toBeNull();
      }
    });

    it("Main Agent 的文字列是标题行加副行（日期 · 分支）两行；另两类只有标题行一行", () => {
      const [active, all, entry] = items() as [HTMLElement, HTMLElement, HTMLElement];
      expect(classes(entry.querySelector(".rail-item-body")!)).toEqual(["rail-item-top", "rail-item-sub"]);
      for (const single of [active, all]) {
        expect(classes(single.querySelector(".rail-item-body")!)).toEqual(["rail-item-top"]);
      }
    });
  });

});
