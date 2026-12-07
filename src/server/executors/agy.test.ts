import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { testMeta, USER } from "@shared/testing";
import { silentLogger } from "../logger";
import { delegatorFor, itemsOf, makeTrackedEnv, shutdownTrackedEnvs, stateOf, until } from "../testing";
import { AgyExecutor } from "./agy";

const bin = fileURLToPath(new URL("../../../test/fixtures/fake-agy.mjs", import.meta.url));
const delegate = delegatorFor("agy");
afterEach(shutdownTrackedEnvs);

describe("native Antigravity ACP", () => {
  it("probes model-specific thinking levels, access and authentication", async () => {
    const info = await new AgyExecutor({ bin }).probe();
    expect(info.status).toBe("ready");
    expect(info.models.map((m) => [m.id, m.efforts])).toEqual([["gemini-test-a", ["low", "high"]], ["gemini-test-b", ["high"]]]);
    expect(info.access.read_only).toBeNull();
    expect(await new AgyExecutor({ bin, env: { ...process.env, FAKE_AGY_AUTH: "1" } }).probe()).toMatchObject({
      status: "needs_setup", setup: { code: "agy_auth_required" },
    });
    expect(await new AgyExecutor({ bin: bin + ".missing" }).probe()).toMatchObject({ status: "unavailable", setup: { code: "agy_missing" } });
  });

  it("keeps output and usage in the same run when the first prompt returns before the steering prompt", async () => {
    const env = makeTrackedEnv([new AgyExecutor({ bin })]);
    const { sessionId } = await delegate(env, { task: "[hold]", model: "gemini-test-a", effort: "low" });
    const state = () => stateOf(env, sessionId);
    await until(() => state().runs[0]?.status === "running");
    const steer = await env.manager.send(sessionId, { mode: "steer", text: "Change course", author: USER });
    await until(() => state().runs[0]?.status === "completed");
    expect(state().runs).toHaveLength(1);
    expect(state().meta).toMatchObject({ nativeRef: { kind: "agy-session", id: "native-agy-test" }, model: { resolved: "gemini-test-a" }, effort: "low" });
    expect(state().usageByRun[state().runs[0]!.id]).toMatchObject({ totalTokens: 14, outputTokens: 4, reasoningTokens: 2 });
    expect(state().messages.find((m) => m.id === steer.messageId)?.delivery.stage).toBe("applied");
    expect(itemsOf(env, sessionId, "assistant").at(-1)?.text).toBe("acknowledged");
  });

  it("cancels via ACP, continues the same session, and records an actual prompt failure", async () => {
    const env = makeTrackedEnv([new AgyExecutor({ bin })]);
    const { sessionId } = await delegate(env, { task: "[hold]" });
    const state = () => stateOf(env, sessionId);
    await until(() => state().runs[0]?.status === "running");
    await env.manager.cancel(sessionId, USER);
    await until(() => state().runs[0]?.status === "cancelled");
    await env.manager.send(sessionId, { text: "continue", author: USER });
    await until(() => state().runs[1]?.status === "completed");
    const failed = await env.manager.send(sessionId, { text: "[fail]", author: USER });
    await until(() => state().runs[2]?.status === "failed");
    expect(state().messages.find((m) => m.id === failed.messageId)?.delivery.history.map((r) => r.stage)).not.toContain("applied");
  });

  it("resumes the persisted native id and refuses incompatible choices before sending a prompt", async () => {
    const executor = new AgyExecutor({ bin });
    const input = { meta: testMeta({ harness: "agy", cwd: tmpdir(), model: undefined }), signal: new AbortController().signal,
      log: silentLogger, emit() {}, fatal() {},
    };
    const session = await executor.open({ ...input, resume: { kind: "agy-session", id: "native-agy-test" } });
    try { expect(session.nativeRef?.id).toBe("native-agy-test"); } finally { await session.close(); }
    await expect(executor.open({ ...input, resume: { kind: "agy-session", id: "missing" } })).rejects.toMatchObject({ code: "resume_failed" });
    await expect(executor.open({ ...input, meta: { ...input.meta, access: "read_only" } })).rejects.toMatchObject({ code: "access_unsupported" });
    await expect(executor.open({ ...input, meta: { ...input.meta, model: { requested: "claude-reserved-for-editors" } } })).rejects.toMatchObject({ code: "model_not_found" });
    await expect(executor.open({ ...input, meta: { ...input.meta, model: { requested: "gemini-test-b" }, effort: "low" } })).rejects.toMatchObject({ code: "invalid_request" });
  });
});
