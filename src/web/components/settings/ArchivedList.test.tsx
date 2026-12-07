import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang, store } from "../../lib/app";
import { archiveUi } from "../../lib/archive";
import { archivedSummary, deferred, stubApi } from "../../lib/archive.fixtures";
import { ArchivedList } from "./ArchivedList";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 第 n 秒创建（数字越大越新）。 */
const at = (second: number): string => new Date(Date.UTC(2026, 10, 1, 0, 0, second)).toISOString();

describe("设置 · 历史里的已归档列表（ArchivedList）", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const previous = store.get();

  beforeEach(() => {
    setLang("zh");
    location.hash = "";
    store.set({ sessions: {}, archived: {}, archivedLoaded: false, archivedCount: 0, toasts: [], settings: { open: true, section: "history" } });
    archiveUi.set({ list: { status: "idle" }, busy: 0 });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    location.hash = "";
    store.set({
      sessions: previous.sessions,
      archived: previous.archived,
      archivedLoaded: previous.archivedLoaded,
      archivedCount: previous.archivedCount,
      toasts: [],
      settings: previous.settings,
      lang: previous.lang,
    });
    archiveUi.set({ list: { status: "idle" }, busy: 0 });
  });

  /** 让挂起的微任务与一个宏任务走完（假 fetch 的应答只靠微任务），并把由此产生的更新提交。 */
  const settle = async (): Promise<void> => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  const mount = async (): Promise<void> => {
    await act(async () => {
      root.render(<ArchivedList />);
    });
    await settle();
  };

  const rows = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>(".arow")];
  const titles = (): string[] => rows().map((row) => row.querySelector(".arow-title")?.textContent ?? "");
  const unarchiveButton = (title: string): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>(`button[aria-label="取消归档「${title}」"]`);
  const exportButton = (title: string): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>(`button[aria-label="导出「${title}」"]`);
  const loaded = (...sessions: ReturnType<typeof archivedSummary>[]): void =>
    store.set({ archived: Object.fromEntries(sessions.map((session) => [session.id, session])), archivedLoaded: true, archivedCount: sessions.length });

  it("第一次画出来才读一次整份：读到之前是“正在读取”，读完画出行，按创建先后排（新的在上），之后不再读", async () => {
    store.set({ archivedCount: 2 });
    const gate = deferred();
    const calls = stubApi(async () => {
      await gate.promise;
      return { body: { sessions: [archivedSummary("a", { title: "甲", createdAt: at(1) }), archivedSummary("b", { title: "乙", createdAt: at(2) })] } };
    });
    await act(async () => {
      root.render(<ArchivedList />);
    });
    expect(calls.map((call) => call.path)).toEqual(["/api/sessions?archived=only"]);
    expect(host.querySelector('[role="status"]')?.textContent).toContain("正在读取已归档的会话");
    expect(host.querySelector(".spinner")).not.toBeNull();
    expect(rows()).toHaveLength(0);

    gate.resolve();
    await settle();
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(titles()).toEqual(["乙", "甲"]);
    expect(host.querySelector('[role="list"]')?.getAttribute("aria-label")).toBe("已归档");
    expect(calls).toHaveLength(1);
  });

  it("已经读过：不再读，直接画", async () => {
    loaded(archivedSummary("a", { title: "甲" }));
    const calls = stubApi(() => ({ body: { sessions: [] } }));
    await mount();
    expect(calls).toEqual([]);
    expect(titles()).toEqual(["甲"]);
  });

  it("没有归档的会话：一句话，没有插图、没有列表", async () => {
    store.set({ archivedCount: 0, archivedLoaded: true });
    const calls = stubApi(() => ({ body: { sessions: [] } }));
    await mount();
    expect(host.querySelector(".alist-state")?.textContent).toBe("还没有归档的会话");
    expect(host.querySelector(".alist-state svg, .alist-state img")).toBeNull();
    expect(host.querySelector(".alist")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("取消归档了最后一条：列表自然落到空状态", async () => {
    loaded(archivedSummary("a", { title: "甲" }));
    stubApi(() => ({ body: { changed: ["a"], skipped: [] } }));
    await mount();
    expect(rows()).toHaveLength(1);

    await act(async () => {
      unarchiveButton("甲")!.click();
    });
    await settle();
    // 服务端随后推来取消归档：已归档表里没有它了。
    act(() => store.set({ archived: {}, archivedCount: 0 }));
    expect(rows()).toHaveLength(0);
    expect(host.querySelector(".alist-state")?.textContent).toBe("还没有归档的会话");
  });

  it("读取失败：内联的提示加原因加“重试”，不弹窗、不自己再试；重试成功后画出列表", async () => {
    store.set({ archivedCount: 1 });
    let healthy = false;
    const calls = stubApi(() =>
      healthy
        ? { body: { sessions: [archivedSummary("a", { title: "甲" })] } }
        : { status: 500, body: { error: { code: "internal", message: "boom" } } },
    );
    await mount();
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("读取已归档的会话失败");
    expect(alert?.querySelector(".alist-error")?.textContent).toBe("服务内部错误");
    const retry = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("重试"));
    expect(retry).toBeDefined();
    expect(calls).toHaveLength(1);
    expect(store.get().toasts).toEqual([]);

    healthy = true;
    await act(async () => {
      retry!.click();
    });
    await settle();
    expect(calls).toHaveLength(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(titles()).toEqual(["甲"]);
  });

  it("按任务树缩进：下级紧跟在上级之后；上级写“含 n 个下级”；留存策略自动归档的带“自动归档”，用户归档的没有", async () => {
    const parent = archivedSummary("r", { title: "上级", createdAt: at(1), childIds: ["c"] });
    const child = archivedSummary("c", { title: "下级", createdAt: at(2), parentSessionId: "r" });
    const auto = archivedSummary("x", { title: "自动归档的", createdAt: at(3), archivedBy: "retention" });
    loaded(parent, child, auto);
    await mount();

    expect(titles()).toEqual(["自动归档的", "上级", "下级"]);
    expect(rows().map((row) => row.getAttribute("data-depth"))).toEqual(["0", "0", "1"]);
    const [autoRow, parentRow, childRow] = rows();
    // 缩进靠 --depth，只有下级才有；顶层行没有分支线。
    expect(autoRow!.style.getPropertyValue("--depth")).toBe("");
    expect(childRow!.style.getPropertyValue("--depth")).toBe("1");
    expect(childRow!.querySelector(".arow-branch")).not.toBeNull();
    expect(parentRow!.querySelector(".arow-branch")).toBeNull();
    expect(parentRow!.querySelector(".arow-kids")?.textContent).toBe("含 1 个下级");
    expect(childRow!.querySelector(".arow-kids")).toBeNull();
    expect(autoRow!.querySelector(".chip")?.textContent).toBe("自动归档");
    expect(parentRow!.querySelector(".chip")).toBeNull();
  });

  it.each([false, true])("一行显示执行端、模型、确认的 Fast 档位（%s）与归档时间", async (fast) => {
    loaded(archivedSummary("a", { title: "甲", harness: "codex", model: { requested: "gpt-5.5", resolved: "gpt-5.5", label: "GPT-5.5" }, effort: "high", fast }));
    await mount();
    const row = rows()[0]!;
    expect(row.querySelector(".arow-harness")?.textContent).toBe("Codex");
    expect(row.querySelector(".arow-model")?.textContent).toBe("GPT-5.5");
    expect([...row.querySelectorAll(".arow-spec .a-effort")].map((chip) => chip.textContent)).toEqual(fast ? ["high", "Fast"] : ["high"]);
    expect(row.querySelector(".arow-state")?.textContent).toBe("已完成");
    expect(row.querySelector("time")?.getAttribute("datetime")).toBe("2026-11-20T08:00:00.000Z");
    expect(row.querySelector("time")?.textContent).toMatch(/^归档于 /);
    // 已归档的行不是“在工作”：没有朱砂的工作状态标记。
    expect(row.querySelector(".a-run")).toBeNull();
  });

  it("标题是指向聚焦页的链接：点它收起设置窗口并交给浏览器换地址；带修饰键的点击是“在别处打开”，设置窗口留着", async () => {
    loaded(archivedSummary("a", { title: "甲" }));
    await mount();
    const link = rows()[0]!.querySelector<HTMLAnchorElement>("a.arow-title")!;
    expect(link.getAttribute("href")).toBe("#/s/a");

    const modified = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
    act(() => void link.dispatchEvent(modified));
    expect(store.get().settings.open).toBe(true);

    const plain = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    act(() => void link.dispatchEvent(plain));
    expect(plain.defaultPrevented).toBe(false);
    expect(store.get().settings.open).toBe(false);
  });

  it("点行身也进入聚焦页，并收起设置窗口；点按钮不会", async () => {
    loaded(archivedSummary("a", { title: "甲" }));
    stubApi(() => ({ body: { changed: ["a"], skipped: [] } }));
    await mount();
    const row = rows()[0]!;

    act(() => unarchiveButton("甲")!.click());
    act(() => exportButton("甲")!.click());
    expect(location.hash).toBe("");
    expect(store.get().settings.open).toBe(true);

    act(() => row.click());
    expect(location.hash).toBe("#/s/a");
    expect(store.get().settings.open).toBe(false);
  });

  it("“取消归档”按钮：按会话 id 请求；有归档在途时每一行的按钮都禁用", async () => {
    loaded(archivedSummary("a", { title: "甲", createdAt: at(1) }), archivedSummary("b", { title: "乙", createdAt: at(2) }));
    const calls = stubApi(() => ({ body: { changed: ["a"], skipped: [] } }));
    await mount();

    await act(async () => {
      unarchiveButton("甲")!.click();
    });
    await settle();
    expect(calls).toEqual([{ method: "POST", path: "/api/sessions/unarchive", body: { ids: ["a"] } }]);

    act(() => archiveUi.set({ busy: 1 }));
    expect(unarchiveButton("甲")!.disabled).toBe(true);
    expect(unarchiveButton("乙")!.disabled).toBe(true);
    act(() => archiveUi.set({ busy: 0 }));
    expect(unarchiveButton("乙")!.disabled).toBe(false);
  });

  it("每行有导出入口，名字里带着会话标题；点开是导出菜单，有下级的多一项“含下级会话”", async () => {
    const parent = archivedSummary("r", { title: "上级", createdAt: at(1), childIds: ["c"] });
    const child = archivedSummary("c", { title: "下级", createdAt: at(2), parentSessionId: "r" });
    loaded(parent, child);
    await mount();

    act(() => exportButton("下级")!.click());
    const labels = (): string[] => [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent ?? "");
    expect(labels()).toEqual(["导出 Markdown", "导出 Markdown（含工具输出）"]);
    act(() => exportButton("下级")!.click());
    expect(document.querySelector('[role="menu"]')).toBeNull();

    act(() => exportButton("上级")!.click());
    expect(labels()).toEqual(["导出 Markdown", "导出 Markdown（含 1 个下级会话）", "导出 Markdown（含工具输出）"]);
  });

  it("一次最多画 200 行，其余在“显示更多”后面，点一下再露出 200 行", async () => {
    const base = archivedSummary("base");
    const many = Array.from({ length: 205 }, (_, index) => ({ ...base, id: `s${String(index).padStart(3, "0")}`, title: `会话 ${index}`, createdAt: at(index) }));
    loaded(...many);
    await mount();

    expect(rows()).toHaveLength(200);
    const more = host.querySelector<HTMLButtonElement>(".alist-more button")!;
    expect(more.textContent).toBe("显示更多（还有 5 个）");
    act(() => more.click());
    expect(rows()).toHaveLength(205);
    expect(host.querySelector(".alist-more")).toBeNull();
  });

  it("英文界面：同一套结构，文案跟着语言", async () => {
    setLang("en");
    loaded(archivedSummary("a", { title: "Alpha", archivedBy: "retention" }));
    await mount();
    expect(host.querySelector('[role="list"]')?.getAttribute("aria-label")).toBe("Archived");
    expect(rows()[0]!.querySelector(".chip")?.textContent).toBe("Auto-archived");
    expect(rows()[0]!.querySelector("time")?.textContent).toMatch(/^Archived /);
    expect(host.querySelector('button[aria-label="Unarchive “Alpha”"]')).not.toBeNull();

    act(() => store.set({ archived: {}, archivedCount: 0 }));
    expect(host.querySelector(".alist-state")?.textContent).toBe("No archived sessions yet");
  });
});
