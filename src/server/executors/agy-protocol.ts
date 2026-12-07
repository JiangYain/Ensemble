import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ENV } from "@shared/constants";
import { version } from "../../../package.json";
import { AcpRpc, AcpRpcError, type RpcId } from "./acp-rpc";
import { asRecord, HarnessStartError, str, type Json } from "./common";
import { findExecutableOnPath, spawnJsonl } from "./process";

export interface AgyOptions {
  env?: NodeJS.ProcessEnv;
  bin?: string;
  runtimeDir?: string;
}

export function findAgy(options: AgyOptions): string | undefined {
  const env = options.env ?? process.env;
  const explicit = options.bin ?? env[ENV.agyBin];
  if (explicit) return existsSync(explicit) ? resolve(explicit) : undefined;
  const win = process.platform === "win32";
  const file = win ? "agy.exe" : "agy";
  const onPath = findExecutableOnPath([file], env);
  if (onPath) return onPath;
  const home = env["HOME"] || env["USERPROFILE"] || homedir();
  const installed = win
    ? env["LOCALAPPDATA"] && join(env["LOCALAPPDATA"], "agy", "bin", file)
    : join(home, ".local", "bin", file);
  return installed && existsSync(installed) ? installed : undefined;
}

export function connectAgy(bin: string, cwd: string, env: NodeJS.ProcessEnv, options: {
  full?: boolean;
  onNotification?: (method: string, params: Json) => void;
  permissionSession?: () => string | undefined;
}) {
  const args = ["acp", ...(options.full ? ["--dangerously-skip-permissions"] : [])];
  const js = /\.[cm]?js$/i.test(bin);
  const proc = spawnJsonl(js ? process.execPath : bin, js ? [bin, ...args] : args, { cwd, env });
  const rpc = new AcpRpc(proc, {
    onNotification: (method, params) => options.onNotification?.(method, params),
    onServerRequest(id: RpcId, method: string, params: Json) {
      if (method !== "session/request_permission") {
        rpc.respondError(id, -32601, "This ACP client does not implement that method.");
        return;
      }
      // Full Access applies only to this native session. Never change a user's persistent approval rules.
      const session = options.permissionSession?.();
      const offered = options.full && session && params["sessionId"] === session && Array.isArray(params["options"])
        ? params["options"].map(asRecord).find((option) => option?.["kind"] === "allow_once") : undefined;
      const optionId = str(offered?.["optionId"]);
      rpc.respond(id, { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } });
    },
  }, "Antigravity CLI");
  return { proc, rpc };
}

export async function initializeAgy(rpc: AcpRpc) {
  const reply = asRecord(await rpc.request("initialize", {
    protocolVersion: 1, clientInfo: { name: "ensemble", title: "Ensemble", version }, clientCapabilities: {},
  }, 30_000));
  if (reply?.["protocolVersion"] !== 1) throw new HarnessStartError("agy_unsupported", "Antigravity CLI did not negotiate ACP version 1.");
  const caps = asRecord(reply["agentCapabilities"]);
  const sessions = asRecord(caps?.["sessionCapabilities"]);
  const auth = Array.isArray(reply["authMethods"]) ? reply["authMethods"].map((method) => asRecord(method)?.["id"]) : [];
  return {
    version: str(asRecord(reply["agentInfo"])?.["version"]),
    resumeMethod: sessions?.["resume"] ? "session/resume" : caps?.["loadSession"] || sessions?.["load"] ? "session/load" : undefined,
    canClose: !!sessions?.["close"], auth,
  };
}

export function agyAuthRequired(error: unknown): boolean {
  return error instanceof AcpRpcError && error.code === -32000 && /authenticat|sign.?in|log.?in|credentials/i.test(error.reason);
}

export const AGY_LOGIN = "agy acp --login";

export async function openAgySession(rpc: AcpRpc, init: Awaited<ReturnType<typeof initializeAgy>>, cwd: string, env: NodeJS.ProcessEnv, resume?: string) {
  if (resume && !init.resumeMethod) throw new HarnessStartError("resume_failed", "This Antigravity CLI did not advertise native session recovery.");
  const method = resume ? init.resumeMethod! : "session/new";
  const open = () => rpc.request(method, { cwd, mcpServers: [], ...(resume ? { sessionId: resume } : {}) }, 60_000);
  let result: unknown;
  try {
    result = await open();
  } catch (error) {
    if (!agyAuthRequired(error) || !env["GEMINI_API_KEY"] || !init.auth.includes("gemini-api-key")) throw error;
    // The official process reads its own environment. No credential is sent in an ACP payload.
    await rpc.request("authenticate", { methodId: "gemini-api-key" });
    result = await open();
  }
  const reply = asRecord(result);
  const id = str(reply?.["sessionId"]) ?? resume;
  if (!reply || !id || (resume && id !== resume)) throw new HarnessStartError(resume ? "resume_failed" : "start_failed", "Antigravity CLI did not open the requested native session.");
  return { id, reply };
}
