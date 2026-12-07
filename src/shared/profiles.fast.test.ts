import { describe, expect, it } from "vitest";
import {
  checkProfile,
  checkRequest,
  describeIssue,
  echoOf,
  issueField,
  reportProfiles,
  resolveDelegation,
  specOf,
  type ProfileCheck,
  type ProfileEcho,
  type ProfileIssue,
  type ProfileSpec,
} from "./profiles";
import { TEST_CAPABILITIES } from "./testing";
import type { HarnessId, HarnessInfo, ModelInfo } from "./types";

/**
 * 角色里的 Fast（速度档）：与 profiles.test.ts 同一套承诺，只钉 fast 这一项——
 *  - 显式 fast 与角色的关系、被跳过的记录（值是角色原来的布尔，含 false）；
 *  - `sources.fast` 的来由：新服务在 Codex 上一定给出（没写＝跟随策略，记 default），不适用的执行端没有这个键；
 *  - “此刻能不能用”与委派入口走同一份 decideFast，固定的 true 遇到禁用 / 不支持要给出可辨的原因。
 */

const enforced = { level: "enforced", mechanism: "sandbox" } as const;

// m-fast（执行端默认）与 m-also：目录明说支持 Fast；m-std：明说不支持；m-silent：目录没给标记（无从确认）。
const MODELS: ModelInfo[] = [
  { id: "m-fast", label: "Fast", isDefault: true, supportsFast: true },
  { id: "m-also", label: "Also fast", supportsFast: true },
  { id: "m-std", label: "Standard", supportsFast: false },
  { id: "m-silent", label: "Silent" },
];

function harness(id: HarnessId = "codex", patch: Partial<HarnessInfo> = {}): HarnessInfo {
  return {
    id,
    displayName: id,
    runtime: "native",
    status: "ready",
    models: MODELS,
    capabilities: TEST_CAPABILITIES,
    access: { read_only: enforced, full: enforced },
    checkedAt: "2026-01-01T00:00:00.000Z",
    ...patch,
  };
}

const codex = harness();
const role = (fast?: boolean, extra: Partial<ProfileSpec> = {}): ProfileSpec => ({
  harness: "codex",
  model: "m-fast",
  ...(fast === undefined ? {} : { fast }),
  ...extra,
});

describe("specOf：fast 原样留着", () => {
  it("true、false 都保留（false 是明确要标准速度，不是没写）；没写就没有这个键", () => {
    expect(specOf({ name: "a", harness: "codex", fast: true })).toEqual({ harness: "codex", fast: true });
    expect(specOf({ name: "a", harness: "codex", fast: false })).toEqual({ harness: "codex", fast: false });
    expect(specOf({ name: "a", harness: "codex" })).not.toHaveProperty("fast");
  });
});

describe("角色 + 显式参数：fast 的取值与被跳过的记录", () => {
  it("只给角色：fast 取角色的，来由是 profile，没有被跳过的（false 也一样）", () => {
    for (const fast of [true, false]) {
      const plan = resolveDelegation(role(fast), {}, codex)!;
      expect(plan.fast, String(fast)).toBe(fast);
      expect(plan.sources.fast).toBe("profile");
      expect(plan.skipped).toEqual([]);
    }
  });

  describe("显式传了 fast：一律记 overridden，值就是角色原来的布尔（含值相同、含 false）", () => {
    it.each([
      { fixed: true, asked: false },
      { fixed: false, asked: true },
      { fixed: true, asked: true },
      { fixed: false, asked: false },
    ])("角色 fast=$fixed，调用显式传 fast=$asked", ({ fixed, asked }) => {
      const plan = resolveDelegation(role(fixed), { fast: asked }, codex)!;
      expect(plan.fast).toBe(asked);
      expect(plan.sources.fast).toBe("explicit");
      expect(plan.skipped).toEqual([{ field: "fast", value: fixed, why: "overridden" }]);
    });

    it("同时换了执行端：仍记 overridden，不记 other_harness", () => {
      const plan = resolveDelegation(role(true), { harness: "pi", fast: false }, harness("pi"))!;
      expect(plan.fast).toBe(false);
      expect(plan.sources.fast).toBe("explicit");
      expect(plan.skipped).toEqual([
        { field: "harness", value: "codex", why: "overridden" },
        { field: "model", value: "m-fast", why: "other_harness" },
        { field: "fast", value: true, why: "overridden" },
      ]);
    });

    it("同时换了模型（不论新模型支不支持）：仍记 overridden，不记 other_model", () => {
      for (const model of ["m-also", "m-std", "m-silent"]) {
        const plan = resolveDelegation(role(true), { model, fast: true }, codex)!;
        expect(plan.skipped, model).toEqual([
          { field: "model", value: "m-fast", why: "overridden" },
          { field: "fast", value: true, why: "overridden" },
        ]);
      }
    });

    it("角色没固定 fast：显式传的不产生 skipped，来由仍是 explicit", () => {
      for (const asked of [true, false]) {
        const plan = resolveDelegation(role(), { fast: asked }, codex)!;
        expect(plan.fast).toBe(asked);
        expect(plan.sources.fast).toBe("explicit");
        expect(plan.skipped).toEqual([]);
      }
    });
  });

  describe("没有显式 fast：才看是换了执行端还是换了模型", () => {
    it("同一个执行端、模型没换（或显式写了同一个模型）：继承，有没有 info 都一样", () => {
      for (const explicit of [{}, { model: "m-fast" }]) {
        for (const info of [codex, undefined]) {
          const plan = resolveDelegation(role(true), explicit, info)!;
          expect(plan.fast).toBe(true);
          expect(plan.sources.fast).toBe("profile");
          expect(plan.skipped).toEqual([]);
        }
      }
    });

    it("显式换了执行端：不继承，记 other_harness（值是角色原来的布尔）；目标不是 Codex 时 sources 没有 fast", () => {
      const plan = resolveDelegation(role(true), { harness: "pi" }, harness("pi"))!;
      expect(plan.fast).toBeUndefined();
      expect(plan.sources).not.toHaveProperty("fast");
      expect(plan.skipped).toEqual([
        { field: "harness", value: "codex", why: "overridden" },
        { field: "model", value: "m-fast", why: "other_harness" },
        { field: "fast", value: true, why: "other_harness" },
      ]);
      // false 同样如实记下：它是用户明确选的标准速度。
      expect(resolveDelegation(role(false), { harness: "pi" })!.skipped).toContainEqual({ field: "fast", value: false, why: "other_harness" });
    });

    it("显式换了模型：新模型已知支持 Fast 才继承（角色的 true / false 都是）", () => {
      for (const fixed of [true, false]) {
        const plan = resolveDelegation(role(fixed), { model: "m-also" }, codex)!;
        expect(plan.fast, String(fixed)).toBe(fixed);
        expect(plan.sources.fast).toBe("profile");
        expect(plan.skipped).toEqual([{ field: "model", value: "m-fast", why: "overridden" }]);
      }
    });

    it("显式换了模型：新模型不支持、不明、目录里没有、或没有 info 作依据：不继承，记 other_model，之后跟随策略", () => {
      const cases: Array<[string, HarnessInfo | undefined]> = [
        ["m-std", codex], // 目录明说不支持
        ["m-silent", codex], // 无从确认
        ["m-nowhere", codex], // 目录里没有
        ["m-also", undefined], // 没有 info：无从知道
        ["m-also", harness("pi")], // info 不是这个执行端的：不能当依据
      ];
      for (const [model, info] of cases) {
        const plan = resolveDelegation(role(true), { model }, info)!;
        expect(plan.fast, model).toBeUndefined();
        expect(plan.sources.fast, model).toBe("default");
        expect(plan.skipped, model).toEqual([
          { field: "model", value: "m-fast", why: "overridden" },
          { field: "fast", value: true, why: "other_model" },
        ]);
      }
      expect(resolveDelegation(role(false), { model: "m-std" }, codex)!.skipped).toContainEqual({ field: "fast", value: false, why: "other_model" });
    });

    it("被跳过的顺序固定：执行端、模型、强度、访问权限，最后才是 fast", () => {
      const plan = resolveDelegation(role(true, { effort: "high", access: "read_only" }), { model: "m-std", access: "full" }, codex)!;
      expect(plan.skipped.map((item) => `${item.field}:${item.why}`)).toEqual(["model:overridden", "effort:other_model", "access:overridden", "fast:other_model"]);
    });
  });
});

describe("sources.fast：策略来源（新服务在 Codex 上一定给出）", () => {
  it("Codex：角色没写、调用也没传＝跟随 Fast 策略，来由是 default；plan.fast 仍是 undefined，不是 false", () => {
    const plan = resolveDelegation({ harness: "codex", model: "m-fast" }, {}, codex)!;
    expect(plan.fast).toBeUndefined();
    expect(plan.sources).toEqual({ harness: "profile", model: "profile", effort: "default", access: "default", fast: "default" });
    expect(plan.skipped).toEqual([]);
    expect(echoOf("verify", plan)).toEqual({ name: "verify", sources: plan.sources });
    expect(echoOf("verify", plan).sources.fast).toBe("default");
  });

  it("三种来由：角色 profile / 显式 explicit / 跟随策略 default", () => {
    expect(resolveDelegation(role(true), {}, codex)!.sources.fast).toBe("profile");
    expect(resolveDelegation(role(false), {}, codex)!.sources.fast).toBe("profile");
    expect(resolveDelegation(role(), { fast: true }, codex)!.sources.fast).toBe("explicit");
    expect(resolveDelegation(role(), { fast: false }, codex)!.sources.fast).toBe("explicit");
    expect(resolveDelegation(role(), {}, codex)!.sources.fast).toBe("default");
  });

  it("不带角色、只给 Codex：同样是 default（plan 与带角色时一致）", () => {
    expect(resolveDelegation(undefined, { harness: "codex" })!.sources).toEqual({
      harness: "explicit",
      model: "default",
      effort: "default",
      access: "default",
      fast: "default",
    });
  });

  it("不适用的执行端（非 Codex）：sources 没有 fast 这个键，与老服务的回执一样", () => {
    const plan = resolveDelegation({ harness: "pi" }, {}, harness("pi"))!;
    expect(plan.sources).toEqual({ harness: "profile", model: "default", effort: "default", access: "default" });
    expect(plan.sources).not.toHaveProperty("fast");
    expect(echoOf("scout", plan).sources).not.toHaveProperty("fast");
  });

  it("非 Codex 上显式传了 fast（比如 false）：如实记 explicit，放不放行由 manager 决定", () => {
    expect(resolveDelegation({ harness: "pi" }, { fast: false })!.sources.fast).toBe("explicit");
  });

  it("老服务的回执没有 sources.fast：类型上允许缺这个键，读的一方按“没有”处理", () => {
    const old: ProfileEcho = { name: "x", sources: { harness: "profile", model: "profile", effort: "profile", access: "profile" } };
    expect(old.sources.fast).toBeUndefined();
  });
});

describe("此刻能不能用：fast（与委派入口同一套判断）", () => {
  const request = { harness: "codex", access: "full" } as const;
  const effectiveOf = (check: ProfileCheck) => {
    if (!check.usable) throw new Error(`not usable: ${check.issue.reason}`);
    return check.effective;
  };

  it("支持 Fast 的模型 + fast: true：能用，effective.fast 是 true", () => {
    expect(checkRequest(codex, { ...request, model: "m-fast", fast: true })).toEqual({
      usable: true,
      effective: { harness: "codex", access: "full", enforcement: "enforced", model: "m-fast", fast: true },
    });
  });

  it("标准速度（没写 / false / 策略 off）：effective 里没有 fast 这一项", () => {
    for (const fast of [undefined, false]) {
      const check = checkRequest(codex, { ...request, model: "m-fast", ...(fast === undefined ? {} : { fast }) });
      expect(effectiveOf(check), String(fast)).not.toHaveProperty("fast");
    }
  });

  it("策略 on：没写 fast 的按 Fast 跑；显式 false 仍是标准；模型不支持时 on 只是不自动开", () => {
    const on = harness("codex", { fastMode: "on" });
    expect(effectiveOf(checkRequest(on, { ...request, model: "m-fast" })).fast).toBe(true);
    expect(effectiveOf(checkRequest(on, { ...request, model: "m-fast", fast: false }))).not.toHaveProperty("fast");
    expect(effectiveOf(checkRequest(on, { ...request, model: "m-std" }))).not.toHaveProperty("fast");
  });

  it("固定 true 遇到被禁用：fast_disabled，带着执行端与模型", () => {
    expect(checkRequest(harness("codex", { fastMode: "disabled" }), { ...request, model: "m-fast", fast: true })).toEqual({
      usable: false,
      issue: { reason: "fast_disabled", harness: "codex", model: "m-fast" },
    });
  });

  it("固定 true 遇到模型不支持 / 无从确认：fast_unsupported，why 把两者分开", () => {
    expect(checkRequest(codex, { ...request, model: "m-std", fast: true })).toEqual({
      usable: false,
      issue: { reason: "fast_unsupported", harness: "codex", model: "m-std", why: "model" },
    });
    expect(checkRequest(codex, { ...request, model: "m-silent", fast: true })).toEqual({
      usable: false,
      issue: { reason: "fast_unsupported", harness: "codex", model: "m-silent", why: "unverified" },
    });
  });

  it("目标模型确定不了（目录读不到、没有默认）：unverified，不带 model", () => {
    expect(checkRequest(harness("codex", { models: [] }), { ...request, fast: true })).toEqual({
      usable: false,
      issue: { reason: "fast_unsupported", harness: "codex", why: "unverified" },
    });
  });

  it("非 Codex：fast_unsupported，why 是 harness，不带 model（与模型无关）", () => {
    expect(checkRequest(harness("pi"), { harness: "pi", access: "full", model: "m-fast", fast: true })).toEqual({
      usable: false,
      issue: { reason: "fast_unsupported", harness: "pi", why: "harness" },
    });
  });

  it("目标模型按现有的默认规则：不点名模型时，用户指定的默认不支持就是不支持，不按执行端的默认判断", () => {
    expect(checkRequest(harness("codex", { userDefaultModel: "m-std" }), { ...request, fast: true })).toEqual({
      usable: false,
      issue: { reason: "fast_unsupported", harness: "codex", model: "m-std", why: "model" },
    });
    // 没点名、也没指定默认：执行端的默认（m-fast）支持。
    expect(effectiveOf(checkRequest(codex, { ...request, fast: true }))).toMatchObject({ model: "m-fast", fast: true });
  });

  it("判断的顺序：执行端 → 访问级别 → 模型与强度 → Fast", () => {
    const asked = { ...request, model: "m-std", fast: true };
    expect(checkRequest(harness("codex", { status: "needs_setup", fastMode: "disabled" }), asked)).toMatchObject({ issue: { reason: "harness_not_ready" } });
    expect(checkRequest(harness("codex", { access: { read_only: null, full: null } }), asked)).toMatchObject({ issue: { reason: "access_unsupported" } });
    expect(checkRequest(harness("codex", { allowedModels: ["m-fast"] }), asked)).toMatchObject({ issue: { reason: "model_not_open" } });
  });

  it("显式 false（或没写）不会因为禁用 / 不支持而不能用", () => {
    const disabled = harness("codex", { fastMode: "disabled" });
    expect(checkRequest(disabled, { ...request, model: "m-std", fast: false }).usable).toBe(true);
    expect(checkRequest(disabled, { ...request, model: "m-std" }).usable).toBe(true);
    expect(checkRequest(harness("pi", { fastMode: "disabled" }), { harness: "pi", access: "full", fast: false }).usable).toBe(true);
  });

  it("角色：固定的 fast 一起检查；false 是明确要标准，不会因禁用 / 不支持而不能用", () => {
    expect(checkProfile({ name: "x", harness: "codex", model: "m-std", fast: true }, codex)).toMatchObject({
      usable: false,
      issue: { reason: "fast_unsupported", why: "model" },
    });
    expect(checkProfile({ name: "x", harness: "codex", model: "m-fast", fast: true }, harness("codex", { fastMode: "disabled" }))).toMatchObject({
      usable: false,
      issue: { reason: "fast_disabled" },
    });
    expect(checkProfile({ name: "x", harness: "codex", model: "m-std", fast: false }, harness("codex", { fastMode: "disabled" })).usable).toBe(true);
    expect(effectiveOf(checkProfile({ name: "x", harness: "codex", model: "m-fast", fast: true }, codex))).toMatchObject({ fast: true });
  });

  it("报告：每个角色各自评估，能用的带 effective.fast，不能用的带原因", () => {
    const report = reportProfiles(
      {
        entries: [
          { name: "quick", harness: "codex", model: "m-fast", fast: true },
          { name: "slow", harness: "codex", model: "m-std", fast: true },
        ],
      },
      [codex],
    );
    expect(report.entries[0]?.check).toMatchObject({ usable: true, effective: { fast: true } });
    expect(report.entries[1]?.check).toEqual({
      usable: false,
      issue: { reason: "fast_unsupported", harness: "codex", model: "m-std", why: "model" },
    });
  });
});

describe("fast 的不能用原因", () => {
  const cases: Array<[ProfileIssue, string]> = [
    [{ reason: "fast_disabled", harness: "codex", model: "m-fast" }, `Fast mode is disabled for harness "codex" in the user's settings`],
    [{ reason: "fast_unsupported", harness: "pi", why: "harness" }, `harness "pi" has no Fast mode (only Codex does)`],
    [{ reason: "fast_unsupported", harness: "codex", model: "m-std", why: "model" }, `model "m-std" of harness "codex" does not support Fast mode`],
    [
      { reason: "fast_unsupported", harness: "codex", model: "m-silent", why: "unverified" },
      `Ensemble cannot confirm that model "m-silent" of harness "codex" supports Fast mode`,
    ],
    [
      { reason: "fast_unsupported", harness: "codex", why: "unverified" },
      `Ensemble cannot tell which model harness "codex" would use by default, so it cannot confirm that Fast mode is available`,
    ],
    // 没有 why（老调用方构造的）：中性的说法，不替它猜原因。
    [{ reason: "fast_unsupported", harness: "codex", model: "m-std" }, `Fast mode is not available for model "m-std" of harness "codex"`],
    [{ reason: "fast_unsupported", harness: "codex" }, `Fast mode is not available for harness "codex"`],
  ];

  it("都出在 fast 这个字段上（决定它是不是“角色里写死的东西”出了问题）", () => {
    for (const [issue] of cases) expect(issueField(issue), issue.reason).toBe("fast");
  });

  it("措辞只陈述事实、不带句号；“明说不支持”与“无从确认”说法不同", () => {
    for (const [issue, text] of cases) {
      expect(describeIssue(issue)).toBe(text);
      expect(describeIssue(issue).endsWith(".")).toBe(false);
    }
    const model = describeIssue({ reason: "fast_unsupported", harness: "codex", model: "m-x", why: "model" });
    const unverified = describeIssue({ reason: "fast_unsupported", harness: "codex", model: "m-x", why: "unverified" });
    expect(model).not.toBe(unverified);
  });
});
