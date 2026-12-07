import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navigate, openArchived, parseRoute, routeHash, startRouting, store } from "./app";

const until = async (check: () => boolean, ms = 1500): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

describe("路由：已归档不再是一个视图", () => {
  it("没有 archived 这种路由：旧链接 #/archived 与它的各种写法，读出来都只是概览", () => {
    for (const hash of ["#/archived", "#/archived/", "#/archived?x=1", "#/archived#top", "#/archived/anything", "#/archivedx", "#/Archived"]) {
      expect(parseRoute(hash)).toEqual({ kind: "overview" });
    }
  });

  it("不影响别的路由：会话 id 恰好叫 archived 还是会话，名叫 archived 的 Main Agent 还是空间", () => {
    expect(parseRoute("#/s/archived")).toEqual({ kind: "session", id: "archived" });
    expect(parseRoute("#/m/archived")).toEqual({ kind: "overview", scope: { kind: "origin", key: "archived" } });
    expect(parseRoute("#/active")).toEqual({ kind: "overview", scope: { kind: "active" } });
    expect(parseRoute("#/all")).toEqual({ kind: "overview", scope: { kind: "all" } });
  });

  it("routeHash 与 parseRoute 互逆，概览写成 #/", () => {
    expect(routeHash({ kind: "overview" })).toBe("#/");
    expect(parseRoute(routeHash({ kind: "overview" }))).toEqual({ kind: "overview" });
    expect(parseRoute(routeHash({ kind: "session", id: "x y" }))).toEqual({ kind: "session", id: "x y" });
  });
});

describe("旧链接 #/archived 与“回到已归档的列表”", () => {
  let stop: (() => void) | undefined;
  const previous = store.get();

  beforeEach(() => {
    // 进入聚焦页会读详情；这里只看路由与设置，读取一直在途就行，不去碰网络。
    vi.stubGlobal("fetch", () => new Promise<Response>(() => undefined));
    location.hash = "";
    store.set({ route: { kind: "overview" }, detail: undefined, lastWorkspace: undefined, settings: { open: false, section: undefined } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    stop?.();
    stop = undefined;
    location.hash = "";
    store.set(previous);
  });

  it("页面是用旧链接打开的：地址换成 #/，不多留一条历史记录；概览之上直接打开设置的“历史”", () => {
    history.replaceState(null, "", "#/archived");
    const before = history.length;
    stop = startRouting();
    expect(location.hash).toBe("#/");
    expect(history.length).toBe(before);
    expect(store.get().route).toEqual({ kind: "overview" });
    expect(store.get().settings).toEqual({ open: true, section: "history" });
  });

  it("页面开着时地址被改成旧链接（粘贴、别处的书签）：同样落到概览并打开“历史”，不停在空白", async () => {
    stop = startRouting();
    expect(store.get().settings.open).toBe(false);
    location.hash = "#/archived";
    await until(() => store.get().settings.open);
    expect(location.hash).toBe("#/");
    expect(store.get().settings).toEqual({ open: true, section: "history" });
    expect(store.get().route).toEqual({ kind: "overview" });
  });

  it("正看着一个会话时点了旧链接：离开聚焦页，回到概览并打开“历史”", async () => {
    stop = startRouting();
    location.hash = "#/s/abc";
    await until(() => store.get().route.kind === "session");
    location.hash = "#/archived";
    await until(() => store.get().route.kind === "overview");
    expect(store.get().detail).toBeUndefined();
    expect(store.get().settings).toEqual({ open: true, section: "history" });
  });

  it("普通的概览链接不会打开设置", async () => {
    stop = startRouting();
    location.hash = "#/all";
    await until(() => store.get().route.kind === "overview" && store.get().lastWorkspace?.kind === "all");
    expect(store.get().settings.open).toBe(false);
  });

  it("openArchived：从聚焦页回到概览（上次看的空间），并打开设置的“历史”；窗口在概览落定之后才开，不先盖在聚焦页上；已经在概览上也一样", async () => {
    stop = startRouting();
    location.hash = "#/s/abc";
    await until(() => store.get().route.kind === "session");

    // 记下每一次状态变化里“页面在哪、设置窗口开没开”。
    const seen: string[] = [];
    const unsubscribe = store.subscribe(() => seen.push(`${store.get().route.kind}|${store.get().settings.open ? "open" : "closed"}`));
    openArchived();
    // 已经发起了返回，但路由还没落定：窗口还没开。
    expect(store.get().settings.open).toBe(false);
    await until(() => store.get().route.kind === "overview");
    unsubscribe();
    expect(location.hash).not.toContain("#/s/");
    expect(store.get().settings).toEqual({ open: true, section: "history" });
    expect(seen).not.toContain("session|open");
    expect(seen.at(-1)).toBe("overview|open");

    store.set({ settings: { open: false, section: "history" } });
    navigate({ kind: "overview" });
    openArchived();
    expect(store.get().settings).toEqual({ open: true, section: "history" });
  });
});
