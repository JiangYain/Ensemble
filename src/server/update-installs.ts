import { existsSync } from "node:fs";
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import semver from "semver";
import type { InstalledCopy, UpdateTarget } from "@shared/updates";
import { codexPluginDir, cursorPluginDir, defaultDeps, locatePluginRoot, readMarker, verifySource, type InstallDeps } from "../cli/install";
import { runCapture, type CaptureResult } from "./executors/process";
import { updateManagedHost } from "./update-managed";
import { exactVersion, npmLatest, RELEASE_PACKAGE, RELEASE_REGISTRY, UpdateFault, type PublishedRelease, type UpdatePorts } from "./updates";

const REPOSITORY = "https://github.com/JiangYain/Ensemble.git";
const OFFICIAL_REMOTE = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)JiangYain\/Ensemble(?:\.git)?\/?$/i;
const NPM_FLAGS = ["--ignore-scripts", "--no-fund", "--no-audit", `--registry=${RELEASE_REGISTRY}`];

async function versionAt(root: string, kind: "plugin" | "package"): Promise<string | undefined> {
  try {
    const manifest = JSON.parse(await readFile(join(root, kind + ".json"), "utf8"));
    const expected = kind === "plugin" ? "ensemble" : RELEASE_PACKAGE;
    return manifest?.name === expected && exactVersion(manifest.version) ? manifest.version : undefined;
  } catch { return undefined; }
}

const ordinaryDirectory = async (path: string): Promise<boolean> => (await lstat(path).catch(() => undefined))?.isDirectory() === true;
const samePath = (a: string, b: string): boolean => relative(a, b) === "";

function requireNpm(result: CaptureResult | undefined): void {
  if (!result) throw new UpdateFault("npm");
  if (result.code === 0 && !result.error && !result.timedOut) return;
  throw new UpdateFault(/\b(EACCES|EPERM)\b/.test(result.stderr) ? "permissions" : "install");
}

/** Fetch only the commit identified by the published package; keep local changes and other branches under Git's control. */
export async function updateCheckout(root: string, release: PublishedRelease, env: NodeJS.ProcessEnv): Promise<void> {
  const head = release.gitHead;
  if (!head || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(head)) throw new UpdateFault("source_revision");
  const git = async (args: string[], reason: "source_branch" | "source_dirty" | "source_revision" | "source_diverged") => {
    const result = await runCapture("git", args, { cwd: root, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, timeoutMs: 90_000 });
    if (result.code !== 0 || result.error || result.timedOut) throw new UpdateFault(reason);
    return result.stdout.trim();
  };
  const cleanMain = async () => {
    if (await git(["symbolic-ref", "-q", "HEAD"], "source_branch") !== "refs/heads/main") throw new UpdateFault("source_branch");
    if (await git(["status", "--porcelain", "--untracked-files=normal"], "source_dirty")) throw new UpdateFault("source_dirty");
  };
  await cleanMain();
  if (!OFFICIAL_REMOTE.test(await git(["remote", "get-url", "origin"], "source_branch"))) throw new UpdateFault("source_branch");
  const object = await runCapture("git", ["cat-file", "-e", head + "^{commit}"], { cwd: root, env, timeoutMs: 10_000 });
  if (object.code !== 0) await git(["fetch", "--no-tags", "--no-recurse-submodules", REPOSITORY, head], "source_revision");
  for (const [file, name] of [["package.json", RELEASE_PACKAGE], ["plugin.json", "ensemble"]]) {
    const manifest = JSON.parse(await git(["show", head + ":" + file], "source_revision"));
    if (manifest?.name !== name || manifest.version !== release.version) throw new UpdateFault("source_revision");
  }
  await git(["merge-base", "--is-ancestor", "HEAD", head], "source_diverged");
  await cleanMain();
  await git(["merge", "--ff-only", "--no-edit", "--no-autostash", "--no-overwrite-ignore", head], "source_diverged");
}

export interface LocalUpdateOptions {
  version: string;
  runtimeDir: string;
  env: NodeJS.ProcessEnv;
  pluginRoot?: string;
  userHome?: string;
  commands?: Pick<InstallDeps, "runNpm" | "runCodex">;
}

export function localUpdates(options: LocalUpdateOptions): UpdatePorts {
  const root = options.pluginRoot ?? locatePluginRoot();
  const userHome = options.userHome ?? homedir();
  const checkout = root && existsSync(join(root, ".git")) && existsSync(join(root, "src", "cli", "main.ts")) ? root : undefined;
  const deps = { ...defaultDeps({ ...options, pluginRoot: root ?? "", userHome }), ...options.commands };
  let npmLocation: Promise<{ prefix: string; dir: string } | undefined> | undefined;
  const globalLocation = () => npmLocation ??= deps.runNpm(["prefix", "--global"]).then((result) => {
    const prefix = result?.stdout.trim();
    if (result?.code !== 0 || !prefix || !isAbsolute(prefix)) return undefined;
    const modules = process.platform === "win32" ? "node_modules" : "lib/node_modules";
    return { prefix, dir: join(prefix, modules, RELEASE_PACKAGE) };
  });
  const hostDirs = { codex: codexPluginDir(userHome), cursor: cursorPluginDir(userHome) };
  const codexCache = join(options.env.CODEX_HOME || join(userHome, ".codex"), "plugins", "cache");
  const cachedPath = root ? relative(codexCache, root).split(sep) : [];
  const inCodexCache = cachedPath.length === 3 && cachedPath[0] !== ".." && cachedPath[1] === "ensemble";

  const list: UpdatePorts["list"] = async () => {
    const copies: InstalledCopy[] = [];
    let activeTarget: UpdateTarget | null = null;
    const add = (target: UpdateTarget, path: string, version?: string) => {
      if (!version) return;
      copies.push({ target, version });
      if ((root && samePath(root, path)) || (target === "codex" && inCodexCache)) activeTarget = target;
    };
    if (checkout) add("checkout", checkout, await versionAt(checkout, "package"));
    for (const target of ["codex", "cursor"] as const) {
      const dir = hostDirs[target];
      if (await ordinaryDirectory(dir) && await readMarker(dir)) add(target, dir, await versionAt(dir, "plugin"));
    }
    const global = await globalLocation();
    if (global && await ordinaryDirectory(global.dir)) add("global", global.dir, await versionAt(global.dir, "package"));
    return { copies, activeTarget };
  };

  const install: UpdatePorts["install"] = async (target, release) => {
    if (!exactVersion(release.version)) throw new UpdateFault("release_changed");
    const spec = `${RELEASE_PACKAGE}@${release.version}`;
    const needsUpdate = (version?: string) => {
      if (!version) throw new UpdateFault("missing");
      if (!semver.lt(version, release.version)) throw new UpdateFault("release_changed");
    };
    if (target === "checkout") {
      if (!checkout) throw new UpdateFault("missing");
      needsUpdate(await versionAt(checkout, "package"));
      return updateCheckout(checkout, release, options.env);
    }
    if (target === "global") {
      const global = await globalLocation();
      if (!global || !(await ordinaryDirectory(global.dir))) throw new UpdateFault("missing");
      needsUpdate(await versionAt(global.dir, "package"));
      requireNpm(await deps.runNpm(["install", "--global", "--prefix", global.prefix, ...NPM_FLAGS, spec]));
      return;
    }
    const dest = hostDirs[target];
    if (!(await ordinaryDirectory(dest)) || !(await readMarker(dest))) throw new UpdateFault("missing");
    const fromVersion = await versionAt(dest, "plugin");
    needsUpdate(fromVersion);
    const stage = await mkdtemp(join(tmpdir(), "ensemble-release-"));
    try {
      requireNpm(await deps.runNpm(["install", "--global=false", "--prefix", stage, "--no-save", "--no-package-lock", ...NPM_FLAGS, spec]));
      const pluginRoot = join(stage, "node_modules", RELEASE_PACKAGE);
      const next = { ...deps, version: release.version, pluginRoot };
      const required = ["LICENSE", "NOTICE", "dist/THIRD-PARTY-NOTICES.txt"];
      if (target === "cursor") required.push(".cursor-plugin/plugin.json", ".mcp.json");
      if (verifySource(next) || required.some((file) => !existsSync(join(pluginRoot, file))) ||
          await versionAt(pluginRoot, "plugin") !== release.version || await versionAt(pluginRoot, "package") !== release.version) {
        throw new UpdateFault("install");
      }
      if (await versionAt(dest, "plugin") !== fromVersion) throw new UpdateFault("release_changed");
      await updateManagedHost(next, target);
    } finally {
      await rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  };
  return { list, install, latest: npmLatest };
}
