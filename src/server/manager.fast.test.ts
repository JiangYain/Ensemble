import { afterEach, describe, expect, it } from "vitest";
import { toSummary } from "@shared/projection";
import type { FastMode, HarnessId, ModelInfo, ModelSettingsView } from "@shared/types";
import { EnsembleError } from "./errors";
import { DEFAULT_MANAGER_CONFIG, delegatorFor, makeTrackedEnv, ManualExecutor, shutdownTrackedEnvs, stateOf, until } from "./testing";

/**
 * 委派入口的 Fast：目标模型与实际会用的是同一个、每个 Codex 委派都明确存下解析后的 `requestedFast`（true / false）、
 * 明确要 Fast 却不行时拒绝并说清原因，以及判重把速度算进委派的一部分。
 * 规则本身在 shared/models.fast.test.ts；这里钉的是接上 manager、会话记录与执行端之后的行为。
 */

afterEach(shutdownTrackedEnvs);

// m-fast（执行端默认）与 m-also：目录明说支持 Fast；m-std：明说不支持；m-silent：目录没给标记（无从确认）。
const models: ModelInfo[] = [
  { id: "m-fast", label: "Fast", supportsFast: true },
  { id: "m-std", label: "Standard", supportsFast: false },
  { id: "m-silent", label: "Silent" },
  { id: "m-also", label: "Also fast", supportsFast: true },
];

interface Options {
  harness?: HarnessId;
  /** 打开判重（测试环境默认关闭）。 */
  dedupe?: boolean;
  catalog?: ModelInfo[];
  defaultModel?: string | null;
}

/** 设置可以在测试中途改，模拟用户在配置页里的修改。 */
function setup(initial: ModelSettingsView = {}, { harness = "codex", dedupe = false, catalog = models, defaultModel = "m-fast" }: Options = {}) {
  let current = initial;
  const executor = new ManualExecutor(harness, { models: catalog, ...(defaultModel === null ? {} : { defaultModel }) });
  const env = makeTrackedEnv([executor], dedupe ? { duplicateWindowMs: DEFAULT_MANAGER_CONFIG.duplicateWindowMs } : {}, undefined, { modelSettings: () => current });
  return { env, executor, change: (next: ModelSettingsView) => void (current = next), delegate: delegatorFor(harness) };
}

async function rejection(promise: Promise<unknown>): Promise<EnsembleError> {
  const error = await promise.then(
    () => undefined,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(EnsembleError);
  return error as EnsembleError;
}

describe("每个 Codex 委派都明确存下解析后的 requestedFast（true / false，不是缺省）", () => {
  const cases: Array<{ mode: FastMode | undefined; asked: boolean | undefined; want: boolean }> = [
    { mode: undefined, asked: undefined, want: false },
    { mode: undefined, asked: true, want: true },
    { mode: undefined, asked: false, want: false },
    { mode: "off", asked: undefined, want: false },
    { mode: "off", asked: true, want: true },
    { mode: "on", asked: undefined, want: true },
    { mode: "on", asked: true, want: true },
    { mode: "on", asked: false, want: false },
    { mode: "disabled", asked: undefined, want: false },
    { mode: "disabled", asked: false, want: false },
  ];

  it.each(cases)("fastMode=$mode，fast=$asked → requestedFast=$want", async ({ mode, asked, want }) => {
    const { env, delegate } = setup(mode === undefined ? {} : { fastMode: mode });
    const { sessionId } = await delegate(env, asked === undefined ? {} : { fast: asked });
    const { meta } = stateOf(env, sessionId);
    expect(meta.requestedFast).toBe(want);
    // 实际档位只有执行端回报了才有；这里只是请求，不能登记成实际 fast。
    expect(meta).not.toHaveProperty("fast");
    // 会话建立的事件里存的是同一份。
    expect(env.hub.events(sessionId).find((event) => event.kind === "session.created")?.data).toMatchObject({ meta: { requestedFast: want } });
  });

  it("模型不支持 Fast（明说不支持、没给标记、目录里没有）：策略 on 只是不自动开，requestedFast 仍明确存成 false", async () => {
    const { env, delegate } = setup({ fastMode: "on" });
    for (const model of ["m-std", "m-silent", "m-unknown"]) {
      const { sessionId } = await delegate(env, { model });
      expect(stateOf(env, sessionId).meta.requestedFast, model).toBe(false);
    }
  });

  it("只是请求的速度不会冒充实际：meta.fast 与摘要里的 fast 都要等执行端回报", async () => {
    const { env, delegate } = setup({ fastMode: "on" });
    const { sessionId } = await delegate(env);
    expect(stateOf(env, sessionId).meta.requestedFast).toBe(true);
    expect(stateOf(env, sessionId).meta.fast).toBeUndefined();
    expect(toSummary(stateOf(env, sessionId))).not.toHaveProperty("fast");
  });

  it("交给执行端的 meta 带着同一个 requestedFast", async () => {
    const { env, executor, delegate } = setup({ fastMode: "on" });
    const first = await delegate(env);
    const second = await delegate(env, { fast: false, task: "second" });
    await until(() => executor.sessions.length === 2);
    const requestedFor = (id: string) => executor.sessions.find((session) => session.input.meta.id === id)?.input.meta.requestedFast;
    expect(requestedFor(first.sessionId)).toBe(true);
    expect(requestedFor(second.sessionId)).toBe(false);
  });
});

describe("要用 Fast 就固定模型", () => {
  it("没点名模型时固定到做过支持判断的那个（默认规则选出的）；标准速度不加固定，和以前一样交给执行端的默认", async () => {
    const { env, delegate } = setup({ fastMode: "on" });
    const fast = await delegate(env);
    expect(stateOf(env, fast.sessionId).meta).toMatchObject({ requestedFast: true, model: { requested: "m-fast" } });
    const standard = await delegate(env, { fast: false });
    expect(stateOf(env, standard.sessionId).meta.requestedFast).toBe(false);
    expect(stateOf(env, standard.sessionId).meta.model).toBeUndefined();
  });

  it("排队期间执行端的默认换了：已固定的模型与 Fast 都不变", async () => {
    const { env, executor, delegate } = setup({ fastMode: "on" });
    await delegate(env);
    executor.info = { ...executor.info, defaultModel: "m-std" };
    await env.registry.info("codex", { force: true });
    await until(() => executor.sessions.length === 1);
    expect(executor.sessions[0]?.input.meta).toMatchObject({ requestedFast: true, model: { requested: "m-fast" } });
  });
});

describe("目标模型与实际会用的是同一个（不把支持绑到错的默认上）", () => {
  it("用户指定了默认模型：Fast 按它判断，不按执行端自己的默认", async () => {
    const { env, delegate } = setup({ userDefaultModel: "m-std", fastMode: "on" });
    const auto = await delegate(env);
    expect(stateOf(env, auto.sessionId).meta).toMatchObject({ requestedFast: false, model: { requested: "m-std" } });
    const error = await rejection(delegate(env, { fast: true }));
    expect(error.details).toMatchObject({ why: "model", model: "m-std" });
  });

  it("执行端自己的默认没被开放：退到第一个被开放的，Fast 按它判断", async () => {
    // 开放 m-also 与 m-std：默认 m-fast 没开放，目录里靠前的 m-std 才是实际会用的。
    const { env, delegate } = setup({ allowedModels: ["m-also", "m-std"], fastMode: "on" });
    const auto = await delegate(env);
    expect(stateOf(env, auto.sessionId).meta).toMatchObject({ requestedFast: false, model: { requested: "m-std" } });
    const error = await rejection(delegate(env, { fast: true }));
    expect(error.details).toMatchObject({ why: "model", model: "m-std", fastModels: ["m-also"] });
  });

  it("点名的模型优先：默认不支持，也可以点名一个支持的", async () => {
    const { env, delegate } = setup({ userDefaultModel: "m-std", fastMode: "on" });
    const named = await delegate(env, { model: "m-also" });
    expect(stateOf(env, named.sessionId).meta).toMatchObject({ requestedFast: true, model: { requested: "m-also" } });
  });
});

describe("非 Codex 执行端：没有 requestedFast，也不受 Fast 策略影响", () => {
  it("没写或显式 false：照常委派，meta 里没有 requestedFast（不是 false）", async () => {
    const { env, delegate } = setup({ fastMode: "on" }, { harness: "pi" });
    for (const overrides of [{}, { fast: false }]) {
      const { sessionId } = await delegate(env, overrides);
      const { meta } = stateOf(env, sessionId);
      expect(meta, JSON.stringify(overrides)).not.toHaveProperty("requestedFast");
      expect(meta).not.toHaveProperty("fast");
    }
  });

  it("显式 true：fast_unsupported（why: harness），说明只有 Codex 有 Fast，不留下会话", async () => {
    const { env, executor, delegate } = setup({ fastMode: "on" }, { harness: "pi" });
    const error = await rejection(delegate(env, { model: "m-fast", fast: true }));
    expect(error.code).toBe("fast_unsupported");
    expect(error.status).toBe(422);
    expect(error.message).toContain('Harness "pi" has no Fast mode: only Codex does.');
    expect(error.details).toEqual({ harness: "pi", why: "harness", fastModels: [] });
    expect(env.hub.allSummaries()).toHaveLength(0);
    expect(executor.sessions).toHaveLength(0);
  });
});

describe("明确要 Fast 却不行：拒绝并说明，不留下半成品会话", () => {
  it("被用户禁用：fast_disabled，写明这是用户在执行端设置里定的、不传 fast 就能照常委派", async () => {
    const { env, executor, delegate } = setup({ fastMode: "disabled" });
    const error = await rejection(delegate(env, { fast: true }));
    expect(error.code).toBe("fast_disabled");
    expect(error.status).toBe(422);
    expect(error.message).toContain(`Fast mode is disabled for harness "codex" in Ensemble's executor settings`);
    expect(error.message).toContain("Omit fast (or pass fast: false)");
    expect(error.message).toContain("Only the user can enable it");
    expect(error.details).toEqual({ harness: "codex" });
    expect(env.hub.allSummaries()).toHaveLength(0);
    expect(executor.sessions).toHaveLength(0);
    // 同一份设置下不要 Fast，照常委派。
    expect(await delegate(env)).toHaveProperty("sessionId");
    expect(await delegate(env, { fast: false, task: "again" })).toHaveProperty("sessionId");
  });

  it("模型明说不支持：fast_unsupported（why: model），列出能改选的模型", async () => {
    const { env, delegate } = setup();
    const error = await rejection(delegate(env, { model: "m-std", fast: true }));
    expect(error.code).toBe("fast_unsupported");
    expect(error.status).toBe(422);
    expect(error.message).toContain('Model "m-std" does not support Fast mode on harness "codex".');
    expect(error.message).toContain("Models that support it: m-fast, m-also.");
    expect(error.message).toContain("Omit fast (or pass fast: false)");
    expect(error.details).toEqual({ harness: "codex", why: "model", model: "m-std", fastModels: ["m-fast", "m-also"] });
    expect(env.hub.allSummaries()).toHaveLength(0);
  });

  it("无从确认：fast_unsupported（why: unverified），与“明说不支持”说法不同；目录里没有的名字同样无从确认", async () => {
    const { env, delegate } = setup();
    const silent = await rejection(delegate(env, { model: "m-silent", fast: true }));
    expect(silent.code).toBe("fast_unsupported");
    expect(silent.details).toMatchObject({ why: "unverified", model: "m-silent" });
    expect(silent.message).toContain('Ensemble cannot confirm that model "m-silent" supports Fast mode');
    expect(silent.message).toContain("does not report it for that model");

    const alias = await rejection(delegate(env, { model: "some-alias", fast: true }));
    expect(alias.details).toMatchObject({ why: "unverified", model: "some-alias" });

    const unsupported = await rejection(delegate(env, { model: "m-std", fast: true }));
    expect(unsupported.message).not.toContain("cannot confirm");
    expect(env.hub.allSummaries()).toHaveLength(0);
  });

  it("连目标模型都确定不了（目录读不到、没有默认）：说明无法判断默认会用哪个、请点名；details 里没有 model", async () => {
    const { env, delegate } = setup({}, { catalog: [], defaultModel: null });
    const error = await rejection(delegate(env, { fast: true }));
    expect(error.code).toBe("fast_unsupported");
    expect(error.message).toContain('Ensemble cannot tell which model harness "codex" would use by default');
    expect(error.message).toContain("Name a model that supports it");
    expect(error.details).toEqual({ harness: "codex", why: "unverified", fastModels: [] });
  });

  it("判断在模型把关之后：模型没开放先报 model_not_allowed", async () => {
    const { env, delegate } = setup({ allowedModels: ["m-fast"] });
    const error = await rejection(delegate(env, { model: "m-std", fast: true }));
    expect(error.code).toBe("model_not_allowed");
    expect(env.hub.allSummaries()).toHaveLength(0);
  });
});

describe("判重：速度也是委派的一部分", () => {
  it("同样的速度：是重复，回到已有的会话", async () => {
    const { env, delegate } = setup({}, { dedupe: true });
    const first = await delegate(env, { fast: true });
    expect(await delegate(env, { fast: true })).toMatchObject({ sessionId: first.sessionId, duplicate: {} });
    expect(env.hub.allSummaries()).toHaveLength(1);
  });

  it("不同的速度：不是重复；显式 false 与没写是同一个委派（都解析成标准速度）", async () => {
    const { env, delegate } = setup({}, { dedupe: true });
    const standard = await delegate(env);
    const fast = await delegate(env, { fast: true });
    expect(fast.sessionId).not.toBe(standard.sessionId);
    expect(fast).not.toHaveProperty("duplicate");
    expect(await delegate(env, { fast: false })).toMatchObject({ sessionId: standard.sessionId, duplicate: {} });
    expect(env.hub.allSummaries()).toHaveLength(2);
  });

  it("策略自动开与显式 true 是同一个委派；显式 false 是另一个", async () => {
    const { env, delegate } = setup({ fastMode: "on" }, { dedupe: true });
    const auto = await delegate(env);
    expect(await delegate(env, { fast: true })).toMatchObject({ sessionId: auto.sessionId, duplicate: {} });
    const standard = await delegate(env, { fast: false });
    expect(standard.sessionId).not.toBe(auto.sessionId);
    expect(standard).not.toHaveProperty("duplicate");
  });

  it("模型不支持而策略 on：解析成标准，与显式 false 是同一个委派", async () => {
    const { env, delegate } = setup({ fastMode: "on" }, { dedupe: true });
    const first = await delegate(env, { model: "m-std" });
    expect(stateOf(env, first.sessionId).meta.requestedFast).toBe(false);
    expect(await delegate(env, { model: "m-std", fast: false })).toMatchObject({ sessionId: first.sessionId, duplicate: {} });
  });

  it("策略在两次之间变了：同样的调用现在解析成 Fast，不再是重复", async () => {
    const { env, delegate, change } = setup({}, { dedupe: true });
    const before = await delegate(env);
    change({ fastMode: "on" });
    const after = await delegate(env);
    expect(after.sessionId).not.toBe(before.sessionId);
    expect(stateOf(env, before.sessionId).meta.requestedFast).toBe(false);
    expect(stateOf(env, after.sessionId).meta.requestedFast).toBe(true);
  });

  it("老记录（没有 requestedFast）等同标准速度：标准的相同委派命中它，要 Fast 的不命中", async () => {
    const { env, delegate } = setup({}, { dedupe: true });
    const old = await delegate(env);
    delete stateOf(env, old.sessionId).meta.requestedFast;
    expect(await delegate(env)).toMatchObject({ sessionId: old.sessionId, duplicate: {} });
    const fast = await delegate(env, { fast: true });
    expect(fast.sessionId).not.toBe(old.sessionId);
    expect(fast).not.toHaveProperty("duplicate");
  });

  it("非 Codex：两边都没有速度，显式 false 与没写照旧判成重复", async () => {
    const { env, delegate } = setup({ fastMode: "on" }, { dedupe: true, harness: "pi" });
    const first = await delegate(env);
    expect(await delegate(env, { fast: false })).toMatchObject({ sessionId: first.sessionId, duplicate: {} });
    expect(env.hub.allSummaries()).toHaveLength(1);
  });
});
