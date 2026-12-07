import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorMessage, isoNow } from "@shared/format";
import type { Capabilities, HarnessInfo } from "@shared/types";
import { agyCatalog, agyModels } from "./agy-catalog";
import { AGY_LOGIN, agyAuthRequired, connectAgy, findAgy, initializeAgy, openAgySession, type AgyOptions } from "./agy-protocol";
import { HarnessStartError } from "./common";

const capabilities: Capabilities = {
  steer: { support: "yes", mode: "immediate", verification: "live" },
  followUp: { support: "yes", mode: "after_run", verification: "live" },
  cancel: { support: "yes", verification: "live" },
  resume: { support: "unknown" },
  reasoning: { support: "partial", verification: "declared" },
  plan: { support: "partial", verification: "declared" },
  usage: { support: "partial", verification: "live" },
  fileEvents: { support: "partial", verification: "declared" },
};

export async function probeAgy(options: AgyOptions): Promise<HarnessInfo> {
  const info: HarnessInfo = {
    id: "agy", displayName: "Antigravity CLI", runtime: "native", status: "unavailable", models: [], checkedAt: isoNow(),
    capabilities: { ...capabilities }, access: { full: { level: "none", mechanism: "Official agy acp with --dangerously-skip-permissions" }, read_only: null },
  };
  const bin = findAgy(options);
  if (!bin) return { ...info, setup: { code: "agy_missing", message: "Install the official Antigravity CLI, or set ENSEMBLE_AGY_BIN to the agy executable." } };
  const env = options.env ?? process.env;
  let cwd: string | undefined;
  let connection: ReturnType<typeof connectAgy> | undefined;
  let sessionId: string | undefined;
  let canClose = false;
  try {
    const parent = options.runtimeDir ?? tmpdir();
    await mkdir(parent, { recursive: true });
    cwd = await mkdtemp(join(parent, "agy-probe-"));
    connection = connectAgy(bin, cwd, env, {});
    const { rpc } = connection;
    const init = await initializeAgy(rpc);
    if (init.version) info.version = init.version;
    info.capabilities.resume = { support: init.resumeMethod ? "yes" : "no", verification: init.resumeMethod === "session/resume" ? "live" : "declared" };
    canClose = init.canClose;
    const opened = await openAgySession(rpc, init, cwd, env);
    sessionId = opened.id;
    info.models = await agyModels(rpc, opened.id, agyCatalog(opened.reply));
    info.defaultModel = info.models.find((item) => item.isDefault)?.id;
    info.status = "ready";
    return info;
  } catch (error) {
    if (agyAuthRequired(error)) return { ...info, status: "needs_setup", setup: {
      code: "agy_auth_required", message: "Sign in with the official Antigravity CLI and refresh the executor.", command: AGY_LOGIN,
    } };
    return { ...info, setup: { code: error instanceof HarnessStartError ? error.code : "agy_probe_failed", message: errorMessage(error) } };
  } finally {
    if (connection && sessionId && canClose) await connection.rpc.request("session/close", { sessionId }, 2_000).catch(() => {});
    await connection?.proc.kill();
    if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}
