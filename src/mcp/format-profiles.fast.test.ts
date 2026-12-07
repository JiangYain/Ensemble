import { describe, expect, it } from "vitest";
import type { FieldSources, ProfileCheck, ProfileEcho, ProfileEffective, ProfileIssue, ProfileReportEntry, ProfilesReport, SkippedField } from "@shared/profiles";
import { profilesData, renderProfiles, renderRoleEcho } from "./format-profiles";

/**
 * 角色在 MCP 输出里的 Fast：`delegate` 回执里的 “fast setting …”、没用上的角色 fast 的说明、`harnesses` 角色清单里绑定的 Fast，
 * 以及结构化结果里的 `fast`。重点是新旧两种回执：
 * - 老服务的回执没有 `sources.fast`（新服务也只在 Codex 上给），那样的回执与没有 Fast 之前一字不差；
 * - 新服务在 Codex 上一定给：角色与调用都没写 fast 是 `default`（跟随用户给这个执行端定的 Fast 策略），写了才是 `profile` / `explicit`。
 * 其余文字规则在 format-profiles.test.ts，它们在工具里怎么被用上见 bridge.profiles.test.ts 与 bridge.fast.test.ts。
 */

/** 老服务给的回执来由：四项，没有 fast。 */
const OLD: FieldSources = { harness: "profile", model: "profile", effort: "profile", access: "profile" };
const withFast = (fast: NonNullable<FieldSources["fast"]>, patch: Partial<FieldSources> = {}): FieldSources => ({ ...OLD, ...patch, fast });

const effective = (patch: Partial<ProfileEffective> = {}): ProfileEffective => ({ harness: "codex", access: "full", enforcement: "enforced", ...patch });
const usable = (patch: Partial<ProfileEffective> = {}): ProfileCheck => ({ usable: true, effective: effective(patch) });
const refused = (issue: ProfileIssue): ProfileCheck => ({ usable: false, issue });
const report = (...entries: ProfileReportEntry[]): ProfilesReport => ({ entries });

/** 一个角色块里除表头之外的行。 */
const lines = (text: string | undefined): string[] => (text ?? "").split("\n").slice(1);

describe("renderRoleEcho：回执里的 Fast 来由", () => {
  it("老服务的回执（没有 sources.fast）：与没有 Fast 之前一字不差，一个字也不提 fast", () => {
    const echo: ProfileEcho = { name: "verify", sources: OLD };
    expect(renderRoleEcho(echo)).toEqual(['    role "verify": harness, model, effort, access from the role.']);
    expect(renderRoleEcho({ name: "x", sources: { ...OLD, model: "explicit", effort: "default" } })).toEqual([
      '    role "x": harness, access from the role; model from your call; effort by default.',
    ]);
    for (const line of renderRoleEcho(echo)) expect(line).not.toMatch(/fast/i);
  });

  it("新服务在 Codex 上一定给：角色与调用都没写 fast，是 default，写成 “fast setting by default”（不写成会被读成“默认就是 Fast”的 “fast by default”）", () => {
    expect(renderRoleEcho({ name: "verify", sources: withFast("default") })).toEqual(['    role "verify": harness, model, effort, access from the role; fast setting by default.']);
    expect(renderRoleEcho({ name: "verify", sources: withFast("default") })[0]).not.toContain("fast by default");
  });

  it("fast 取自角色、取自你的调用，各归各的组；组的顺序仍是：角色、你的调用、默认", () => {
    expect(renderRoleEcho({ name: "x", sources: withFast("profile") })).toEqual(['    role "x": harness, model, effort, access, fast setting from the role.']);
    expect(renderRoleEcho({ name: "x", sources: withFast("explicit") })).toEqual(['    role "x": harness, model, effort, access from the role; fast setting from your call.']);
    expect(renderRoleEcho({ name: "x", sources: { harness: "explicit", model: "default", effort: "default", access: "profile", fast: "explicit" } })).toEqual([
      '    role "x": access from the role; harness, fast setting from your call; model, effort by default.',
    ]);
    expect(renderRoleEcho({ name: "x", sources: { harness: "profile", model: "default", effort: "default", access: "default", fast: "default" } })).toEqual([
      '    role "x": harness from the role; model, effort, access, fast setting by default.',
    ]);
  });
});

describe("renderRoleEcho：角色里写了、这次没有用上的 fast", () => {
  const skippedLine = (skipped: SkippedField[], sources: FieldSources = withFast("explicit")): string | undefined => renderRoleEcho({ name: "x", sources, skipped })[1];

  it("你显式给了 fast：说这一项是你自己给的，值写成 on / off，不写成 true / false", () => {
    expect(skippedLine([{ field: "fast", value: true, why: "overridden" }])).toBe("    not applied from the role: fast on (you explicitly supplied fast).");
    expect(skippedLine([{ field: "fast", value: false, why: "overridden" }])).toBe("    not applied from the role: fast off (you explicitly supplied fast).");
  });

  it("显式的值与角色里的一样时也记为 overridden：说法不断言两个值不同（不说 another）", () => {
    // 角色写了 fast: true，调用又显式传了 fast: true：服务照样记 overridden；这里只能说“你自己给的”。
    const line = skippedLine([{ field: "fast", value: true, why: "overridden" }]) ?? "";
    expect(line).not.toContain("another");
    expect(line).not.toMatch(/true|false/);
  });

  it("换了执行端、换了模型而没有带过来的 fast：说它属于角色的执行端 / 模型", () => {
    expect(skippedLine([{ field: "fast", value: true, why: "other_harness" }], withFast("default", { harness: "explicit" }))).toBe(
      "    not applied from the role: fast on (it belongs to the role's harness, not the one you passed).",
    );
    expect(skippedLine([{ field: "fast", value: false, why: "other_model" }], withFast("default", { model: "explicit" }))).toBe(
      "    not applied from the role: fast off (it belongs to the role's model, not the one you passed).",
    );
  });

  it("与别的字段排在同一行，按给出的先后，分号隔开，句末有句号", () => {
    const skipped: SkippedField[] = [
      { field: "effort", value: "high", why: "overridden" },
      { field: "fast", value: true, why: "overridden" },
      { field: "access", value: "read_only", why: "overridden" },
    ];
    expect(skippedLine(skipped, withFast("explicit", { effort: "explicit", access: "explicit" }))).toBe(
      '    not applied from the role: effort "high" (you passed another effort); fast on (you explicitly supplied fast); access "read_only" (you passed another access level).',
    );
  });
});

describe("renderProfiles：harnesses 角色清单里绑定的 Fast", () => {
  it("绑了 Fast：写 fast on，排在访问权限之后", () => {
    const text = renderProfiles(report({ name: "quick", harness: "codex", fast: true, check: usable({ model: "m-fast", fast: true }) }));
    expect(lines(text)).toEqual(["• quick — codex · model m-fast (default) · access full (default) · fast on — usable now"]);
  });

  it("绑了标准速度（false）：写 fast off (standard)——“绑了标准”与“没绑”是两回事，不能因为 false 是假值就省掉", () => {
    const text = renderProfiles(report({ name: "calm", harness: "codex", fast: false, check: usable({ model: "m-fast" }) }));
    expect(lines(text)).toEqual(["• calm — codex · model m-fast (default) · access full (default) · fast off (standard) — usable now"]);
  });

  it("没绑：标准是底色，不重复；只有用户把这个执行端的策略设成 on、此刻实际会落成 Fast 时，才写一笔 fast on (default)", () => {
    const standard = renderProfiles(report({ name: "plain", harness: "codex", check: usable({ model: "m-fast" }) }));
    expect(lines(standard)).toEqual(["• plain — codex · model m-fast (default) · access full (default) — usable now"]);
    const followsPolicy = renderProfiles(report({ name: "plain", harness: "codex", check: usable({ model: "m-fast", fast: true }) }));
    expect(lines(followsPolicy)).toEqual(["• plain — codex · model m-fast (default) · access full (default) · fast on (default) — usable now"]);
  });

  it("绑定的取值优先于“此刻会落成什么”：绑了 off，策略是 on 也不会写成 (default)", () => {
    const text = renderProfiles(report({ name: "calm", harness: "codex", fast: false, check: usable({ model: "m-fast", fast: true }) }));
    expect(lines(text)).toEqual(["• calm — codex · model m-fast (default) · access full (default) · fast off (standard) — usable now"]);
  });

  it("不绑 Fast 的角色在没有 Fast 的执行端上：与没有 Fast 之前一字不差", () => {
    const text = renderProfiles(report({ name: "scout", harness: "pi", model: "m", check: usable({ harness: "pi", model: "m" }) }));
    expect(lines(text)).toEqual(["• scout — pi · model m · access full (default) — usable now"]);
    expect(text).not.toMatch(/fast/i);
  });

  it("绑了 Fast 却用不了：照写绑定的值，再写 NOT usable now 与原因（措辞来自 describeIssue）", () => {
    const disabled = renderProfiles(
      report({ name: "quick", harness: "codex", fast: true, check: refused({ reason: "fast_disabled", harness: "codex", model: "m-fast" }) }),
    );
    expect(lines(disabled)).toEqual([
      '• quick — codex · model not fixed · access full (default) · fast on — NOT usable now: Fast mode is disabled for harness "codex" in the user\'s settings',
    ]);
  });

  it("各种 Fast 不能用的原因都有一句话", () => {
    const cases: Array<[ProfileIssue, string]> = [
      [{ reason: "fast_disabled", harness: "codex" }, 'Fast mode is disabled for harness "codex" in the user\'s settings'],
      [{ reason: "fast_unsupported", harness: "pi", why: "harness" }, 'harness "pi" has no Fast mode (only Codex does)'],
      [{ reason: "fast_unsupported", harness: "codex", model: "m-std", why: "model" }, 'model "m-std" of harness "codex" does not support Fast mode'],
      [{ reason: "fast_unsupported", harness: "codex", model: "m-x", why: "unverified" }, 'Ensemble cannot confirm that model "m-x" of harness "codex" supports Fast mode'],
      [
        { reason: "fast_unsupported", harness: "codex", why: "unverified" },
        'Ensemble cannot tell which model harness "codex" would use by default, so it cannot confirm that Fast mode is available',
      ],
      [{ reason: "fast_unsupported", harness: "codex" }, 'Fast mode is not available for harness "codex"'],
    ];
    for (const [issue, why] of cases) {
      const text = renderProfiles(report({ name: "r", harness: "codex", check: refused(issue) }));
      expect(lines(text), why).toEqual([`• r — codex · model not fixed · access full (default) — NOT usable now: ${why}`]);
    }
  });
});

describe("profilesData：结构化结果里角色的 Fast", () => {
  it("绑定的 fast 原样给出，false（显式标准）也要有；没绑定就没有这个键", () => {
    const data = profilesData(
      report(
        { name: "quick", harness: "codex", fast: true, check: usable({ fast: true }) },
        { name: "calm", harness: "codex", fast: false, check: usable() },
        { name: "plain", harness: "codex", check: usable() },
      ),
    );
    const profiles = (data?.["profiles"] ?? []) as Array<Record<string, unknown>>;
    expect(profiles.map((entry) => entry["name"])).toEqual(["quick", "calm", "plain"]);
    expect(profiles[0]).toHaveProperty("fast", true);
    expect(profiles[1]).toHaveProperty("fast", false);
    expect(profiles[2]).not.toHaveProperty("fast");
  });

  it("能用时 effective 里的 fast: true 原样带出（此刻会以 Fast 运行时才有）；标准速度没有这个键", () => {
    const data = profilesData(
      report(
        { name: "quick", harness: "codex", fast: true, check: usable({ model: "m-fast", fast: true }) },
        { name: "calm", harness: "codex", fast: false, check: usable({ model: "m-fast" }) },
      ),
    );
    const profiles = (data?.["profiles"] ?? []) as Array<{ effective?: Record<string, unknown> }>;
    expect(profiles[0]?.effective).toStrictEqual({ harness: "codex", access: "full", enforcement: "enforced", model: "m-fast", fast: true });
    expect(profiles[1]?.effective).not.toHaveProperty("fast");
  });

  it("不能用时给原因代码与原文：fast_disabled / fast_unsupported", () => {
    const data = profilesData(
      report(
        { name: "quick", harness: "codex", fast: true, check: refused({ reason: "fast_disabled", harness: "codex" }) },
        { name: "std", harness: "codex", model: "m-std", fast: true, check: refused({ reason: "fast_unsupported", harness: "codex", model: "m-std", why: "model" }) },
      ),
    );
    expect(data).toStrictEqual({
      profiles: [
        { name: "quick", usable: false, harness: "codex", fast: true, reason: "fast_disabled", why: 'Fast mode is disabled for harness "codex" in the user\'s settings' },
        {
          name: "std",
          usable: false,
          harness: "codex",
          model: "m-std",
          fast: true,
          reason: "fast_unsupported",
          why: 'model "m-std" of harness "codex" does not support Fast mode',
        },
      ],
    });
  });
});
