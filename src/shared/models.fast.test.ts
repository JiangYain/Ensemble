import { describe, expect, it } from "vitest";
import { decideFast, decideModel, harnessHasFast, modelSupportsFast, type FastDecision } from "./models";
import type { FastMode, ModelInfo } from "./types";

/**
 * Fast（更快的速度档）的共用规则：服务端的委派入口、角色的“此刻能不能用”与网页都用这同一份判断。钉死的承诺：
 *  - 只有 Codex、且目标模型的目录标了 `supportsFast: true` 才有 Fast；“目录明说不支持”（why: model）与“无从确认”（why: unverified）分开说；
 *  - 策略 off（缺省）/ on / disabled 与显式 true / false 的组合；显式 true 遇到不行的一律拒绝，不降级；
 *  - 目标模型就是委派入口（decideModel）选出的那个：没点名时沿用同一份默认规则，不另写一份“默认是谁”。
 */

type Info = Parameters<typeof decideFast>[0];

// fast-a / fast-d：目录明说支持；std-b：目录明说不支持；silent-c：目录没给标记（无从确认）。执行端自己的默认是 fast-a。
const MODELS: ModelInfo[] = [
  { id: "fast-a", label: "Fast A", supportsFast: true },
  { id: "std-b", label: "Standard B", supportsFast: false },
  { id: "silent-c", label: "Silent C" },
  { id: "fast-d", label: "Fast D", supportsFast: true },
];

const info = (patch: Partial<Info> = {}): Info => ({ id: "codex", models: MODELS, defaultModel: "fast-a", ...patch });

/** 与委派入口同一个顺序：先 decideModel（它拒绝就走不到 Fast），再 decideFast。 */
function speed(base: Info, model: string | undefined, fast: boolean | undefined): FastDecision {
  const decision = decideModel(base, model);
  if (!decision.ok) throw new Error(`model refused: ${decision.reason}`);
  return decideFast(base, decision, fast);
}

/** 只看结果里的 fast：undefined 是“这个执行端没有这一项”，与 false（标准速度）不同；被拒绝时给一个不会撞上的标记。 */
const fastOf = (decision: FastDecision): boolean | undefined | "refused" => (decision.ok ? decision.fast : "refused");

describe("哪些执行端、哪些模型有 Fast", () => {
  it("只有 Codex 有 Fast 档", () => {
    expect(harnessHasFast("codex")).toBe(true);
    for (const id of ["pi", "cursor", "claude", "opencode", "dsh", "agy", "fixture"]) expect(harnessHasFast(id), id).toBe(false);
  });

  it("modelSupportsFast 只认 Codex 上目录明说支持的模型：不支持、没给标记、目录里没有，都不算", () => {
    const codex = info();
    expect(modelSupportsFast(codex, "fast-a")).toBe(true);
    expect(modelSupportsFast(codex, "std-b")).toBe(false);
    expect(modelSupportsFast(codex, "silent-c")).toBe(false);
    expect(modelSupportsFast(codex, "nobody")).toBe(false);
    // 别的执行端哪怕目录给模型标了 supportsFast，也不算。
    expect(modelSupportsFast(info({ id: "pi" }), "fast-a")).toBe(false);
  });
});

describe("策略 × 显式请求：目标模型支持 Fast", () => {
  const cases: Array<{ mode: FastMode | undefined; asked: boolean | undefined; fast: boolean }> = [
    { mode: undefined, asked: undefined, fast: false },
    { mode: undefined, asked: true, fast: true },
    { mode: undefined, asked: false, fast: false },
    { mode: "off", asked: undefined, fast: false },
    { mode: "off", asked: true, fast: true },
    { mode: "off", asked: false, fast: false },
    { mode: "on", asked: undefined, fast: true },
    { mode: "on", asked: true, fast: true },
    { mode: "on", asked: false, fast: false },
    { mode: "disabled", asked: undefined, fast: false },
    { mode: "disabled", asked: false, fast: false },
  ];

  it.each(cases)("fastMode=$mode，显式 fast=$asked → 解析出 $fast（Codex 一定是布尔）", ({ mode, asked, fast }) => {
    const base = info(mode === undefined ? {} : { fastMode: mode });
    expect(speed(base, undefined, asked)).toEqual({ ok: true, fast, target: "fast-a" });
  });

  it("disabled + 显式 true：拒绝，原因是被用户禁用（哪怕模型本来支持）", () => {
    expect(speed(info({ fastMode: "disabled" }), undefined, true)).toEqual({ ok: false, reason: "fast_disabled", target: "fast-a" });
  });

  it("显式 false 总是标准速度：覆盖策略 on，也不会因为 disabled / 模型不支持被拒", () => {
    expect(fastOf(speed(info({ fastMode: "on" }), "fast-a", false))).toBe(false);
    expect(fastOf(speed(info({ fastMode: "disabled" }), "std-b", false))).toBe(false);
  });

  it("不认识的策略值按 off 处理：不自动开，显式 true 照样可用", () => {
    const odd = info({ fastMode: "turbo" as FastMode });
    expect(fastOf(speed(odd, undefined, undefined))).toBe(false);
    expect(fastOf(speed(odd, undefined, true))).toBe(true);
  });
});

describe("目标模型不支持或不明", () => {
  it("目录明说不支持：显式 true 被拒，原因是 model；策略 on 只是不自动开，不报错", () => {
    const on = info({ fastMode: "on" });
    expect(speed(on, "std-b", undefined)).toEqual({ ok: true, fast: false, target: "std-b" });
    expect(speed(on, "std-b", false)).toEqual({ ok: true, fast: false, target: "std-b" });
    expect(speed(on, "std-b", true)).toEqual({ ok: false, reason: "fast_unsupported", why: "model", target: "std-b", fastModels: ["fast-a", "fast-d"] });
  });

  it("目录没给标记、或目录里没有这个名字：显式 true 被拒，原因是 unverified（与“明说不支持”分开）；策略 on 不自动开", () => {
    const on = info({ fastMode: "on" });
    for (const named of ["silent-c", "some-alias"]) {
      expect(speed(on, named, undefined), named).toEqual({ ok: true, fast: false, target: named });
      expect(speed(on, named, true), named).toEqual({ ok: false, reason: "fast_unsupported", why: "unverified", target: named, fastModels: ["fast-a", "fast-d"] });
    }
  });

  it("连目标模型都确定不了（目录读不到、也没有默认）：unverified，目标是 undefined，没有可改选的", () => {
    const blind = info({ models: [], defaultModel: undefined });
    expect(speed(blind, undefined, true)).toEqual({ ok: false, reason: "fast_unsupported", why: "unverified", target: undefined, fastModels: [] });
    expect(speed({ ...blind, fastMode: "on" }, undefined, undefined)).toEqual({ ok: true, fast: false, target: undefined });
  });

  it("改选的去处只列用户开放、且支持 Fast 的模型", () => {
    const limited = info({ allowedModels: ["std-b", "silent-c", "fast-d"] });
    expect(speed(limited, "std-b", true)).toMatchObject({ ok: false, fastModels: ["fast-d"] });
    const none = info({ allowedModels: ["std-b", "silent-c"] });
    expect(speed(none, "std-b", true)).toMatchObject({ ok: false, fastModels: [] });
  });
});

describe("不是 Codex", () => {
  it("显式 true 一律拒绝，原因是 harness（哪怕目录给模型标了 supportsFast）；没有可改选的模型", () => {
    expect(speed(info({ id: "pi" }), "fast-a", true)).toEqual({ ok: false, reason: "fast_unsupported", why: "harness", target: "fast-a", fastModels: [] });
  });

  it("没写或显式 false：放行，结果里没有 fast（不是 false）；策略 on 对它没有作用", () => {
    const pi = info({ id: "pi", fastMode: "on" });
    expect(fastOf(speed(pi, "fast-a", undefined))).toBeUndefined();
    expect(fastOf(speed(pi, "fast-a", false))).toBeUndefined();
  });
});

describe("拒绝的先后：执行端 → 用户禁用 → 模型", () => {
  it("非 Codex 先说没有 Fast，不会说成“被禁用”", () => {
    expect(speed(info({ id: "pi", fastMode: "disabled" }), "fast-a", true)).toMatchObject({ reason: "fast_unsupported", why: "harness" });
  });

  it("Codex 被用户禁用：先说被禁用，哪怕模型本来也不支持", () => {
    const disabled = info({ fastMode: "disabled" });
    expect(speed(disabled, "fast-a", true)).toEqual({ ok: false, reason: "fast_disabled", target: "fast-a" });
    expect(speed(disabled, "std-b", true)).toEqual({ ok: false, reason: "fast_disabled", target: "std-b" });
  });
});

describe("目标模型与委派入口选的是同一个（不另写一份“默认是谁”）", () => {
  it("不点名：用户指定的默认优先，不管执行端自己的默认支不支持", () => {
    // 执行端默认的 fast-a 支持，但实际会用的是用户指定的 std-b。
    const pickedStd = info({ userDefaultModel: "std-b", fastMode: "on" });
    expect(speed(pickedStd, undefined, undefined)).toEqual({ ok: true, fast: false, target: "std-b" });
    expect(speed(pickedStd, undefined, true)).toMatchObject({ ok: false, why: "model", target: "std-b" });
    // 反过来：执行端默认的 std-b 不支持，用户指定的 fast-d 支持。
    const pickedFast = info({ defaultModel: "std-b", userDefaultModel: "fast-d", fastMode: "on" });
    expect(speed(pickedFast, undefined, undefined)).toEqual({ ok: true, fast: true, target: "fast-d" });
  });

  it("用户指定的默认已失效：退回执行端自己的默认", () => {
    const stale = info({ userDefaultModel: "retired", defaultModel: "fast-d", fastMode: "on" });
    expect(speed(stale, undefined, undefined)).toEqual({ ok: true, fast: true, target: "fast-d" });
  });

  it("执行端的默认没被开放：退到第一个被开放的模型，支持与否按它判断（不是按执行端的默认）", () => {
    // 默认 fast-a 没开放；开放的 std-b、fast-d 里，目录里靠前的 std-b 才是实际会用的。
    const moved = info({ allowedModels: ["std-b", "fast-d"], fastMode: "on" });
    expect(speed(moved, undefined, undefined)).toEqual({ ok: true, fast: false, target: "std-b" });
    expect(speed(moved, undefined, true)).toEqual({ ok: false, reason: "fast_unsupported", why: "model", target: "std-b", fastModels: ["fast-d"] });
  });

  it("点名的模型优先于默认", () => {
    const base = info({ defaultModel: "std-b", fastMode: "on" });
    expect(speed(base, undefined, undefined)).toEqual({ ok: true, fast: false, target: "std-b" });
    expect(speed(base, "fast-d", undefined)).toEqual({ ok: true, fast: true, target: "fast-d" });
  });

  it("档位记录把实际模型固定下来时，目标还是那一个", () => {
    const pinned = info({ allowedEfforts: { "fast-a": ["low"] }, fastMode: "on" });
    expect(speed(pinned, undefined, undefined)).toEqual({ ok: true, fast: true, target: "fast-a" });
  });
});
