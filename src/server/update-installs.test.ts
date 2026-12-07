import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codexMarketplaceFile, codexPluginDir, cursorPluginDir, INSTALL_MARKER, marketplaceEntry } from "../cli/install";
import { runCapture, type CaptureResult } from "./executors/process";
import { localUpdates, updateCheckout } from "./update-installs";

let sandbox: string;
const success = (stdout = ""): CaptureResult => ({ code: 0, stdout, stderr: "", timedOut: false });
beforeEach(async () => { sandbox = await mkdtemp(join(tmpdir(), "ensemble-updates-test-")); });
afterEach(async () => { await rm(sandbox, { recursive: true, force: true }); });

async function payload(root: string, version: string): Promise<void> {
  await mkdir(join(root, "dist", "web"), { recursive: true });
  await mkdir(join(root, ".cursor-plugin"), { recursive: true });
  await Promise.all([
    writeFile(join(root, "plugin.json"), JSON.stringify({ name: "ensemble", version })),
    writeFile(join(root, "package.json"), JSON.stringify({ name: "ensemble-plugin", version })),
    writeFile(join(root, "mcp.json"), "{}"),
    writeFile(join(root, ".mcp.json"), "{}"),
    writeFile(join(root, ".cursor-plugin/plugin.json"), JSON.stringify({ name: "ensemble", version })),
    ...["LICENSE", "NOTICE", "dist/THIRD-PARTY-NOTICES.txt"].map((file) => writeFile(join(root, file), "fixture licence")),
    writeFile(join(root, "dist", "ensemble.mjs"), version),
    writeFile(join(root, "dist", "web", "index.html"), version),
  ]);
}

async function managed(root: string, version: string): Promise<void> {
  await payload(root, version);
  await writeFile(join(root, INSTALL_MARKER), JSON.stringify({ name: "ensemble", version }));
}

function ports(home: string) {
  const prefix = join(sandbox, "global-prefix");
  const global = join(prefix, process.platform === "win32" ? "node_modules" : "lib/node_modules");
  const runNpm = vi.fn(async (args: readonly string[]) => {
    if (args[0] === "prefix") return success(prefix);
    expect(args).toContain("--ignore-scripts");
    expect(args).toContain("--registry=https://registry.npmjs.org");
    expect(args.at(-1)).toBe("ensemble-plugin@1.2.0");
    if (args.includes("--global")) expect(args[args.indexOf("--prefix") + 1]).toBe(prefix);
    const root = args.includes("--global") ? join(global, "ensemble-plugin") : join(args[args.indexOf("--prefix") + 1]!, "node_modules", "ensemble-plugin");
    await payload(root, "1.2.0");
    return success();
  });
  const runCodex = vi.fn(async (_args: readonly string[]): Promise<CaptureResult | undefined> => success());
  return {
    global, runNpm, runCodex,
    updates: localUpdates({ version: "1.0.0", userHome: home, pluginRoot: cursorPluginDir(home), runtimeDir: sandbox, env: {}, commands: { runNpm, runCodex } }),
  };
}

describe("更新已有安装", () => {
  it("只写选中的受管理副本，保留用户文件；单独更新 npm 全局包", async () => {
    const home = join(sandbox, "user");
    const cursor = cursorPluginDir(home), codex = codexPluginDir(home);
    const { updates, global, runCodex } = ports(home);
    await Promise.all([managed(cursor, "1.0.0"), managed(codex, "1.1.0"), payload(join(global, "ensemble-plugin"), "1.1.0")]);
    await writeFile(join(cursor, "personal.txt"), "mine");
    expect((await updates.list()).activeTarget).toBe("cursor");
    await updates.install("cursor", { version: "1.2.0" });
    expect(await readFile(join(cursor, "dist/web/index.html"), "utf8")).toBe("1.2.0");
    expect(await readFile(join(cursor, "personal.txt"), "utf8")).toBe("mine");
    expect(await readFile(join(codex, "dist/ensemble.mjs"), "utf8")).toBe("1.1.0");
    expect(runCodex).not.toHaveBeenCalled();
    await updates.install("global", { version: "1.2.0" });
    expect((await updates.list()).copies.find((c) => c.target === "global")?.version).toBe("1.2.0");
  });

  it("Codex 缓存刷新失败时回滚所有已换的文件；在同一副本上可以重试", async () => {
    const home = join(sandbox, "user"), dest = codexPluginDir(home);
    await managed(dest, "1.1.0");
    const market = codexMarketplaceFile(home);
    await mkdir(dirname(market), { recursive: true });
    await writeFile(market, JSON.stringify({ name: "my-market", plugins: [marketplaceEntry(home, dest)] }));
    const { updates, runCodex } = ports(home);
    runCodex.mockResolvedValueOnce({ ...success(), code: 1 });
    await expect(updates.install("codex", { version: "1.2.0" })).rejects.toMatchObject({ reason: "codex" });
    expect(JSON.parse(await readFile(join(dest, INSTALL_MARKER), "utf8")).version).toBe("1.1.0");
    expect(await readFile(join(dest, "dist/web/index.html"), "utf8")).toBe("1.1.0");
    await updates.install("codex", { version: "1.2.0" });
    expect(runCodex).toHaveBeenLastCalledWith(["plugin", "add", "ensemble@my-market"]);
    expect((await updates.list()).copies).toEqual([{ target: "codex", version: "1.2.0" }]);
  });

  it("缺少安装标记时不会接管目录", async () => {
    const home = join(sandbox, "user"), dest = cursorPluginDir(home);
    await payload(dest, "1.0.0");
    const { updates } = ports(home);
    expect((await updates.list()).copies).toEqual([]);
    await expect(updates.install("cursor", { version: "1.2.0" })).rejects.toMatchObject({ reason: "missing" });
    expect(await readFile(join(dest, "dist/ensemble.mjs"), "utf8")).toBe("1.0.0");
  });

  it("源码只快进到同版本发布提交，工作树有改动时原样保留", async () => {
    const root = join(sandbox, "checkout");
    await mkdir(root);
    const git = async (...args: string[]): Promise<string> => {
      const result = await runCapture("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgSign=false", ...args], { cwd: root, timeoutMs: 10_000 });
      expect(result.code, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    await git("init", "-b", "main");
    await git("remote", "add", "origin", "https://github.com/JiangYain/Ensemble.git");
    const manifest = join(root, "package.json");
    const setVersion = (version: string) => Promise.all([
      writeFile(manifest, JSON.stringify({ name: "ensemble-plugin", version })),
      writeFile(join(root, "plugin.json"), JSON.stringify({ name: "ensemble", version })),
    ]);
    await setVersion("1.0.0"); await git("add", "package.json", "plugin.json"); await git("commit", "-m", "base");
    await git("switch", "-c", "published"); await setVersion("1.2.0"); await git("commit", "-am", "release");
    const gitHead = await git("rev-parse", "HEAD");
    await git("switch", "main");
    const draft = join(root, "local-work.txt");
    await writeFile(draft, "in progress");
    const release = { version: "1.2.0", gitHead };
    await expect(updateCheckout(root, release, {})).rejects.toMatchObject({ reason: "source_dirty" });
    expect(await readFile(draft, "utf8")).toBe("in progress");
    await rm(draft);
    await expect(updateCheckout(root, { ...release, version: "1.3.0" }, {})).rejects.toMatchObject({ reason: "source_revision" });
    await updateCheckout(root, release, {});
    expect(await git("rev-parse", "HEAD")).toBe(gitHead);
  });
});
