import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { testOrigin } from "@shared/testing";
import type { HarnessInfo, ModelInfo } from "@shared/types";
import { EnsembleError } from "./errors";
import { silentLogger } from "./logger";
import { resolveDelegationFields, type DelegationFields } from "./profiles";
import { SettingsStore } from "./settings";
import { makeTrackedEnv, ManualExecutor, shutdownTrackedEnvs } from "./testing";

/**
 * 角色里的 Fast：接上真实的设置文件（角色的 `fast`、执行端的 `fastMode` 都从 settings.json 读）与执行端注册表之后的行为。
 * 字段覆盖的规则在 shared/profiles.fast.test.ts，这里钉的是：fast 怎么透传、回执里 sources.fast / skipped 怎么写，
 * 以及“只替角色自己写死的 fast 把关，显式传的交给 manager”这条界线。
 */

afterEach(shutdownTrackedEnvs);

// m-fast（执行端默认）与 m-also：目录明说支持 Fast；m-std：明说不支持；m-silent：目录没给标记（无从确认）。
const models: ModelInfo[] = [
  { id: "m-fast", label: "Fast", isDefault: true, supportsFast: true },
  { id: "m-also", label: "Also fast", supportsFast: true },
  { id: "m-std", label: "Standard", supportsFast: false },
  { id: "m-silent", label: "Silent" },
];

interface Setup {
  /** settings.json 里的整份内容（对象会被序列化）；不给就是没有文件。 */
  file?: unknown;
  codex?: Partial<HarnessInfo>;
}

async function setup({ file, codex }: Setup = {}) {
  const dir = await mkdtemp(join(tmpdir(), "ensemble-profile-fast-"));
  const path = join(dir, "settings.json");
  if (file !== undefined) await writeFile(path, JSON.stringify(file));
  const settings = await SettingsStore.open(path, silentLogger);
  const env = makeTrackedEnv([new ManualExecutor("codex", { models, ...codex }), new ManualExecutor("pi", { models })], {}, undefined, settings);
  return {
    env,
    resolve: (request: DelegationFields) => resolveDelegationFields({ settings, registry: env.registry }, request),
  };
}

const withProfiles = (profiles: Record<string, unknown>, harnesses: Record<string, unknown> = {}) => ({ version: 1, harnesses, profiles });
const DISABLED = { codex: { fastMode: "disabled" } };

async function rejection(promise: Promise<unknown>): Promise<EnsembleError> {
  const error = await promise.then(
    () => undefined,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(EnsembleError);
  return error as EnsembleError;
}

const QUICK = { harness: "codex", model: "m-fast", fast: true };

describe("不带 profile：fast 原样带过去", () => {
  it("true、false 都原样交给 manager（false 是明确要标准速度，不是没给）；没给就没有这一项", async () => {
    const { resolve } = await setup();
    expect(await resolve({ harness: "codex", fast: true })).toEqual({ harness: "codex", fast: true });
    expect(await resolve({ harness: "codex", fast: false })).toHaveProperty("fast", false);
    expect(await resolve({ harness: "codex" })).toEqual({ harness: "codex" });
    expect(await resolve({ harness: "codex" })).not.toHaveProperty("fast");
  });

  it("不核对它此刻能不能用（那是 manager 的事）：被禁用的执行端、非 Codex 也原样放行", async () => {
    const { resolve } = await setup({ file: withProfiles({}, DISABLED) });
    expect(await resolve({ harness: "codex", fast: true })).toEqual({ harness: "codex", fast: true });
    expect(await resolve({ harness: "pi", fast: true })).toEqual({ harness: "pi", fast: true });
  });
});

describe("带 profile：fast 的解析与回执", () => {
  it("Codex 角色没写 fast、调用也没传：结果里没有 fast，回执里 sources.fast 是 default（跟随策略）", async () => {
    const { resolve } = await setup({ file: withProfiles({ verify: { harness: "codex", model: "m-fast" } }) });
    const result = await resolve({ profile: "verify" });
    expect(result).not.toHaveProperty("fast");
    expect(result.profile).toEqual({
      name: "verify",
      sources: { harness: "profile", model: "profile", effort: "default", access: "default", fast: "default" },
    });
  });

  it("非 Codex 的角色：回执里没有 sources.fast（不适用，与老服务的回执一样）", async () => {
    const { resolve } = await setup({ file: withProfiles({ scout: { harness: "pi" } }) });
    const result = await resolve({ profile: "scout" });
    expect(result.profile).toEqual({ name: "scout", sources: { harness: "profile", model: "default", effort: "default", access: "default" } });
    expect(result.profile?.sources).not.toHaveProperty("fast");
  });

  it("角色固定了 fast：true、false 都带到结果里，来由是 profile，没有被跳过的", async () => {
    const { resolve } = await setup({ file: withProfiles({ quick: QUICK, slow: { ...QUICK, fast: false } }) });
    const quick = await resolve({ profile: "quick" });
    expect(quick).toMatchObject({ harness: "codex", model: "m-fast", fast: true });
    expect(quick.profile?.sources.fast).toBe("profile");
    expect(quick.profile).not.toHaveProperty("skipped");
    const slow = await resolve({ profile: "slow" });
    expect(slow).toHaveProperty("fast", false);
    expect(slow.profile?.sources.fast).toBe("profile");
    expect(slow.profile).not.toHaveProperty("skipped");
  });

  it.each([
    { fixed: true, asked: true },
    { fixed: true, asked: false },
    { fixed: false, asked: true },
    { fixed: false, asked: false },
  ])("角色 fast=$fixed、调用显式传 fast=$asked：回执一律记 overridden，值是角色原来的布尔（含值相同）", async ({ fixed, asked }) => {
    const { resolve } = await setup({ file: withProfiles({ quick: { ...QUICK, fast: fixed } }) });
    const result = await resolve({ profile: "quick", fast: asked });
    expect(result).toHaveProperty("fast", asked);
    expect(result.profile).toEqual({
      name: "quick",
      sources: { harness: "profile", model: "profile", effort: "default", access: "default", fast: "explicit" },
      skipped: [{ field: "fast", value: fixed, why: "overridden" }],
    });
  });

  it("显式换了执行端：fast 不继承，回执记 other_harness；显式再传 fast 则记 overridden", async () => {
    const { resolve } = await setup({ file: withProfiles({ quick: QUICK }) });
    const moved = await resolve({ profile: "quick", harness: "pi" });
    expect(moved.harness).toBe("pi");
    expect(moved).not.toHaveProperty("fast");
    expect(moved.profile?.skipped).toEqual([
      { field: "harness", value: "codex", why: "overridden" },
      { field: "model", value: "m-fast", why: "other_harness" },
      { field: "fast", value: true, why: "other_harness" },
    ]);
    expect(moved.profile?.sources).not.toHaveProperty("fast");

    const asked = await resolve({ profile: "quick", harness: "pi", fast: false });
    expect(asked).toHaveProperty("fast", false);
    expect(asked.profile?.skipped).toContainEqual({ field: "fast", value: true, why: "overridden" });
  });

  it("显式换了模型：按执行端此刻的目录判断，新模型已知支持才继承，否则记 other_model 并跟随策略", async () => {
    const { resolve } = await setup({ file: withProfiles({ quick: QUICK }) });
    const supported = await resolve({ profile: "quick", model: "m-also" });
    expect(supported).toMatchObject({ harness: "codex", model: "m-also", fast: true });
    expect(supported.profile?.sources.fast).toBe("profile");
    expect(supported.profile?.skipped).toEqual([{ field: "model", value: "m-fast", why: "overridden" }]);

    for (const model of ["m-std", "m-silent"]) {
      const other = await resolve({ profile: "quick", model });
      expect(other, model).toMatchObject({ harness: "codex", model });
      expect(other, model).not.toHaveProperty("fast");
      expect(other.profile?.sources.fast, model).toBe("default");
      expect(other.profile?.skipped, model).toEqual([
        { field: "model", value: "m-fast", why: "overridden" },
        { field: "fast", value: true, why: "other_model" },
      ]);
    }
  });
});

describe("角色固定的 fast 此刻用不了：拒绝，点名角色与原因", () => {
  const expectUnusable = async (promise: Promise<unknown>, reason: string, fragment: string): Promise<EnsembleError> => {
    const error = await rejection(promise);
    expect(error.code).toBe("profile_unusable");
    expect(error.status).toBe(422);
    expect(error.message).toContain('Role "quick" cannot be used right now');
    expect(error.message).toContain(fragment);
    expect(error.message).toContain("Ensemble Settings, under Roles");
    // 出路里点明 fast 也能显式传来覆盖角色。
    expect(error.message).toContain("access or fast explicitly");
    expect(error.details).toEqual({ profile: "quick", reason });
    return error;
  };

  it("执行端被用户禁用了 Fast", async () => {
    const { resolve } = await setup({ file: withProfiles({ quick: QUICK }, DISABLED) });
    await expectUnusable(resolve({ profile: "quick" }), "fast_disabled", `Fast mode is disabled for harness "codex" in the user's settings`);
  });

  it("模型明说不支持，与无从确认分开说", async () => {
    const std = await setup({ file: withProfiles({ quick: { ...QUICK, model: "m-std" } }) });
    const unsupported = await expectUnusable(std.resolve({ profile: "quick" }), "fast_unsupported", `model "m-std" of harness "codex" does not support Fast mode`);

    const silent = await setup({ file: withProfiles({ quick: { ...QUICK, model: "m-silent" } }) });
    const unverified = await expectUnusable(silent.resolve({ profile: "quick" }), "fast_unsupported", `Ensemble cannot confirm that model "m-silent" of harness "codex" supports Fast mode`);
    expect(unsupported.message).not.toBe(unverified.message);
  });

  it("角色没点名模型：按现有的默认规则找目标，用户指定的默认不支持就是不支持（不按执行端的默认判断）", async () => {
    const { resolve } = await setup({ file: withProfiles({ quick: { harness: "codex", fast: true } }, { codex: { userDefaultModel: "m-std" } }) });
    await expectUnusable(resolve({ profile: "quick" }), "fast_unsupported", `model "m-std" of harness "codex" does not support Fast mode`);
  });

  it("角色指向的执行端没有 Fast（只有 Codex 有）", async () => {
    const { resolve } = await setup({ file: withProfiles({ quick: { harness: "pi", fast: true } }) });
    await expectUnusable(resolve({ profile: "quick" }), "fast_unsupported", 'harness "pi" has no Fast mode (only Codex does)');
  });

  it("标准速度不会不能用：角色没写或写了 false，禁用 / 模型不支持都不拦", async () => {
    const { resolve } = await setup({
      file: withProfiles(
        { plain: { harness: "codex", model: "m-std" }, slow: { harness: "codex", model: "m-std", fast: false } },
        DISABLED,
      ),
    });
    expect(await resolve({ profile: "plain" })).toMatchObject({ harness: "codex", model: "m-std" });
    expect(await resolve({ profile: "slow" })).toHaveProperty("fast", false);
  });

  it("显式 fast: false 救得了角色：角色里的 true 被覆盖，并如实记下", async () => {
    const { resolve } = await setup({ file: withProfiles({ quick: QUICK }, DISABLED) });
    const result = await resolve({ profile: "quick", fast: false });
    expect(result).toHaveProperty("fast", false);
    expect(result.profile?.skipped).toEqual([{ field: "fast", value: true, why: "overridden" }]);
  });

  it("显式换到支持 Fast 的模型救得了角色（fast 随之继承）；换到不支持的也不再被拦（fast 没带过去）", async () => {
    const { resolve } = await setup({ file: withProfiles({ quick: { ...QUICK, model: "m-std" } }) });
    expect(await resolve({ profile: "quick", model: "m-fast" })).toMatchObject({ model: "m-fast", fast: true });
    const other = await resolve({ profile: "quick", model: "m-silent" });
    expect(other).toMatchObject({ model: "m-silent" });
    expect(other).not.toHaveProperty("fast");
  });
});

describe("显式传的 fast 不是角色的错：这里放行，manager 以同一套标准错误拒绝", () => {
  const delegateWith = (env: Awaited<ReturnType<typeof setup>>["env"], result: Awaited<ReturnType<Awaited<ReturnType<typeof setup>>["resolve"]>>) =>
    env.manager.delegate({
      harness: result.harness,
      task: "x",
      cwd: env.cwd,
      origin: testOrigin(),
      ...(result.model === undefined ? {} : { model: result.model }),
      ...(result.fast === undefined ? {} : { fast: result.fast }),
    });

  it("角色固定的 true 被调用方显式再传 true，而执行端被禁用：解析放行（回执记 explicit），manager 以 fast_disabled 拒绝", async () => {
    const { resolve, env } = await setup({ file: withProfiles({ quick: QUICK }, DISABLED) });
    const result = await resolve({ profile: "quick", fast: true });
    expect(result).toHaveProperty("fast", true);
    expect(result.profile?.sources.fast).toBe("explicit");
    const error = await rejection(delegateWith(env, result));
    expect(error.code).toBe("fast_disabled");
    expect(error.status).toBe(422);
    expect(env.hub.allSummaries()).toHaveLength(0);
  });

  it("显式传了模型不支持的 fast: true：解析放行，manager 以 fast_unsupported 拒绝（why: model）", async () => {
    const { resolve, env } = await setup({ file: withProfiles({ scout: { harness: "codex" } }) });
    const result = await resolve({ profile: "scout", model: "m-std", fast: true });
    expect(result).toMatchObject({ model: "m-std", fast: true });
    const error = await rejection(delegateWith(env, result));
    expect(error.code).toBe("fast_unsupported");
    expect(error.details).toMatchObject({ harness: "codex", why: "model", model: "m-std" });
  });
});
