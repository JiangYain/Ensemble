import { lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { codexPluginDir, cursorPluginDir, INSTALL_MARKER, installedCodexSelector, PLUGIN_PAYLOAD, readMarker, syncPlugin, type InstallDeps } from "../cli/install";
import { RELEASE_PACKAGE, UpdateFault } from "./updates";

/** The root may be a running bridge's cwd on Windows. Swap payload entries on the same volume and keep the old ones until host registration succeeds. */
export async function updateManagedHost(deps: InstallDeps, target: "codex" | "cursor"): Promise<void> {
  const dest = target === "codex" ? codexPluginDir(deps.userHome) : cursorPluginDir(deps.userHome);
  if (!(await lstat(dest).catch(() => undefined))?.isDirectory() || !(await readMarker(dest))) throw new UpdateFault("missing");
  const selector = target === "codex" ? await installedCodexSelector(deps.userHome) : undefined;
  if (target === "codex" && !selector) throw new UpdateFault("codex");
  const work = await mkdtemp(join(dirname(dest), ".ensemble-update-"));
  const next = join(work, "new"), previous = join(work, "previous");
  const moved: { name: string; saved: boolean; replaced: boolean }[] = [];
  let keepBackup = false;
  try {
    await syncPlugin(deps, next, false, `npm:${RELEASE_PACKAGE}@${deps.version}`);
    await mkdir(previous);
    for (const name of [...PLUGIN_PAYLOAD, INSTALL_MARKER]) {
      if (!(await lstat(join(next, name)).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; }))) continue;
      const entry = { name, saved: false, replaced: false };
      moved.push(entry);
      try {
        await rename(join(dest, name), join(previous, name));
        entry.saved = true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      await rename(join(next, name), join(dest, name));
      entry.replaced = true;
    }
    if (selector) {
      const result = await deps.runCodex(["plugin", "add", selector]);
      if (!result || result.code !== 0 || result.error || result.timedOut) throw new UpdateFault("codex");
    }
  } catch (error) {
    for (const { name, saved, replaced } of moved.reverse()) {
      try {
        if (replaced) await rename(join(dest, name), join(next, name));
        if (saved) await rename(join(previous, name), join(dest, name));
      } catch { keepBackup = true; }
    }
    if (keepBackup) throw new UpdateFault("rollback", previous);
    throw error;
  } finally {
    if (!keepBackup) await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
