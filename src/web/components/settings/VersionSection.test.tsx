import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VersionStatus } from "@shared/updates";
import bowtie from "../../../../assets/ensemble-bowtie.svg";
import { api, ApiError } from "../../lib/api";
import { store } from "../../lib/app";
import { VersionSection } from "./VersionSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const available: VersionStatus = {
  running: "1.0.0", activeTarget: "checkout", relation: "available", latest: "1.1.0",
  checkedAt: "2026-12-01T04:00:00.000Z", checkFailed: false, job: null,
  copies: [{ target: "checkout", version: "1.0.0", relation: "available" }, { target: "cursor", version: "1.0.0", relation: "available" }],
};

describe("设置中的版本页", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const before = store.get();
  beforeEach(() => {
    store.set({ lang: "zh", version: "1.0.0" });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    store.set({ lang: before.lang, version: before.version });
  });

  it("打开仅查询，手动检查绕过缓存，手动更新只提交指定的副本和所见的版本", async () => {
    const read = vi.spyOn(api, "version").mockResolvedValue(available);
    const install = vi.spyOn(api, "updateVersion").mockResolvedValue({
      ...available, copies: [available.copies[0]!, { target: "cursor", version: "1.1.0", relation: "current" }],
      job: { target: "cursor", version: "1.1.0", phase: "installed" },
    });
    await act(async () => root.render(<VersionSection />));
    expect(host.querySelector("img")?.getAttribute("src")).toBe(bowtie);
    expect(host.textContent).toContain("源码开发版");
    expect(host.querySelector(".version-brand")?.textContent).toContain("v1.0.0");
    expect(host.querySelector(".version-number")?.textContent).toBe("v1.1.0");
    expect(install).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLButtonElement>(".version-release button")!.click());
    expect(read).toHaveBeenLastCalledWith(true, expect.any(AbortSignal));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="将Cursor 插件更新至 v1.1.0"]')!.click());
    expect(install).toHaveBeenCalledWith("cursor", "1.1.0", expect.any(AbortSignal));
    expect(host.querySelector(".version-job")?.textContent).toContain("Cursor 插件已更新至 v1.1.0");
    expect(host.querySelector(".version-brand")?.textContent).toContain("v1.0.0");
  });

  it("检查失败时保留当前版本与上次发布版本，隐藏安装操作", async () => {
    vi.spyOn(api, "version").mockResolvedValue({ ...available, checkFailed: true, relation: "unknown" });
    await act(async () => root.render(<VersionSection />));
    expect(host.textContent).toContain("上次获取的 npm 版本");
    expect(host.textContent).toContain("暂时无法从 npm 确认最新版本");
    expect(host.querySelector(".version-installs button")).toBeNull();
  });

  it("旧服务仍显示快照里实际报告的运行版本", async () => {
    vi.spyOn(api, "version").mockRejectedValue(new ApiError("not_found", "Unknown API route", 404));
    await act(async () => root.render(<VersionSection />));
    expect(host.querySelector(".version-brand")?.textContent).toContain("v1.0.0");
    expect(host.textContent).toContain("当前运行的服务还不支持版本管理");
  });
});
