import { afterEach, describe, expect, it } from "vitest";
import { replay, toSummary } from "@shared/projection";
import { EventLog, testMeta, USER } from "@shared/testing";
import { silentLogger } from "../logger";
import { shutdownTrackedEnvs, stateOf } from "../testing";
import { completed, delegate, diagnostics, setup } from "./codex.fixtures";

afterEach(shutdownTrackedEnvs);

describe("Codex service tiers on the wire", () => {
  it.each([
    { fast: undefined, tier: "default" },
    { fast: false, tier: "default" },
    { fast: true, tier: "priority" },
  ])("requests $tier on the thread and every turn when fast=$fast", async ({ fast, tier }) => {
    const { env, requests } = setup({ FAKE_CODEX_CONFIG_TIER: "priority" });
    const { sessionId } = await delegate(env, fast === undefined ? {} : { fast });
    await completed(env, sessionId);
    await env.manager.send(sessionId, { text: "Continue", author: USER });
    await completed(env, sessionId, 1);
    expect(requests("thread/start").map((params) => params.serviceTier)).toEqual([tier]);
    expect(requests("turn/start").map((params) => params.serviceTier)).toEqual([tier, tier]);
    expect(toSummary(stateOf(env, sessionId)).fast).toBe(tier === "priority");
  });

  it.each([
    { fast: false, requested: "default", reported: "priority" },
    { fast: true, requested: "priority", reported: "default" },
  ])("records the reported tier and warns when $requested becomes $reported", async ({ fast, requested, reported }) => {
    const { env, requests } = setup({ FAKE_CODEX_REPORTED_TIER: reported });
    const { sessionId } = await delegate(env, { fast });
    await completed(env, sessionId);
    expect(requests("thread/start")[0]?.serviceTier).toBe(requested);
    expect(requests("turn/start")[0]?.serviceTier).toBe("default");
    expect(stateOf(env, sessionId).meta).toMatchObject({ requestedFast: fast, fast: reported === "priority" });
    expect(diagnostics(env, sessionId)).toContainEqual(expect.objectContaining({
      level: "warn", code: "codex.service_tier_mismatch", message: expect.stringContaining(`requested "${requested}"`),
    }));
  });

  it.each(["priority", "unreported"])("resumes with the saved choice and projects only the fresh confirmation (%s)", async (reported) => {
    const { env, executor, requests } = setup({ FAKE_CODEX_REPORTED_TIER: reported });
    const meta = testMeta({ harness: "codex", cwd: env.cwd, model: { requested: "fake-default" }, requestedFast: true, fast: true });
    const log = new EventLog(meta.id);
    log.created(meta);
    const session = await executor.open({
      meta, resume: { kind: "codex-thread", id: "thr-fake-7" }, log: silentLogger,
      signal: new AbortController().signal, emit: (event) => log.push(event), fatal: () => undefined,
    });
    try {
      expect(requests("thread/resume")[0]?.serviceTier).toBe("priority");
      const summary = toSummary(replay(log.events)!);
      if (reported === "priority") expect(summary.fast).toBe(true);
      else expect(summary).not.toHaveProperty("fast");
    } finally {
      await session.close();
    }
  });

  it("never promotes a legacy thread's previous observation to a preference on resume", async () => {
    const { env, executor, requests } = setup({ FAKE_CODEX_CONFIG_TIER: "priority" });
    const session = await executor.open({
      meta: testMeta({ harness: "codex", cwd: env.cwd, fast: true }),
      resume: { kind: "codex-thread", id: "thr-fake-1" },
      log: silentLogger, emit: () => undefined, fatal: () => undefined, signal: new AbortController().signal,
    });
    try {
      expect(requests("thread/resume")[0]?.serviceTier).toBe("default");
    } finally {
      await session.close();
    }
  });
});
