import { describe, expect, it } from "vitest";
import { resolveModelChoices } from "@shared/models";
import { replay, toSummary } from "@shared/projection";
import { EventLog, TEST_CAPABILITIES } from "@shared/testing";
import type { HarnessInfo, ModelInfo, SessionMeta, SessionSummary } from "@shared/types";
import { modelText, renderHarness, renderSessionDetail } from "./format";
import { FAST_MARK, fastData, fastLines, harnessFast, type FastView } from "./format-fast";
import { compactSession } from "./session-view";

/**
 * Fast 在 MCP 输出里的文字（format-fast.ts）：`harnesses` 里每个执行端的 Fast 一块、结构化结果里的 `fast`，以及模型旁边的 Fast 标记。
 * 都是纯函数；事实只来自目录（执行端自己报告的 `supportsFast` / `fastDescription`）与用户给这个执行端定的策略，
 * 会话是否真的在 Fast 里只看摘要里执行端回报的 `fast`。这些文字在工具里怎么被用上、跟真服务一起的样子见 bridge.fast.test.ts。
 */

const FAST_TEXT = "Fastest inference, about 1.5x faster, uses 2x credits.";

const MODELS: ModelInfo[] = [
  { id: "gpt-5.6-luna", label: "luna", isDefault: true, efforts: ["low", "high"], defaultEffort: "low", supportsFast: true, fastDescription: FAST_TEXT },
  { id: "gpt-5.6-sol", label: "sol", supportsFast: true, fastDescription: FAST_TEXT },
  { id: "gpt-5.6-mini", label: "mini", supportsFast: false },
];

const info = (patch: Partial<HarnessInfo> = {}): HarnessInfo => ({
  id: "codex",
  displayName: "Codex",
  runtime: "native",
  status: "ready",
  models: MODELS,
  defaultModel: "gpt-5.6-luna",
  capabilities: TEST_CAPABILITIES,
  access: {
    read_only: { level: "enforced", mechanism: "sandbox" },
    full: { level: "none", mechanism: "no sandbox" },
  },
  checkedAt: "2026-01-01T00:00:00.000Z",
  ...patch,
});

const viewOf = (harness: HarnessInfo): FastView | undefined => harnessFast(harness, resolveModelChoices(harness));

const view = (patch: Partial<FastView> = {}): FastView => ({
  policy: "off",
  catalogHasFast: true,
  models: [
    { id: "gpt-5.6-luna", description: FAST_TEXT },
    { id: "gpt-5.6-sol", description: FAST_TEXT },
  ],
  ...patch,
});

const linesOf = (text: string): string[] => text.split("\n");
const fastBlock = (text: string): string[] => linesOf(text).filter((line) => line.startsWith("    fast:") || line.includes("— harness description:"));

function summaryOf(meta: Partial<SessionMeta> = {}): SessionSummary {
  const log = new EventLog();
  log.created(meta);
  const state = replay(log.events);
  if (!state) throw new Error("replay failed");
  return toSummary(state);
}

describe("harnessFast：这个执行端要不要说 Fast", () => {
  it("就绪、目录里有支持 Fast 的模型：策略缺省是 off，列出开放的支持模型与执行端的原话", () => {
    expect(viewOf(info())).toStrictEqual({
      policy: "off",
      catalogHasFast: true,
      models: [
        { id: "gpt-5.6-luna", description: FAST_TEXT },
        { id: "gpt-5.6-sol", description: FAST_TEXT },
      ],
    });
  });

  it("策略原样带出：on 与 disabled", () => {
    expect(viewOf(info({ fastMode: "on" }))?.policy).toBe("on");
    expect(viewOf(info({ fastMode: "disabled" }))?.policy).toBe("disabled");
  });

  it("执行端没有就绪时一个字也不说", () => {
    expect(viewOf(info({ status: "needs_setup", fastMode: "on" }))).toBeUndefined();
    expect(viewOf(info({ status: "unavailable" }))).toBeUndefined();
    expect(viewOf(info({ status: "checking" }))).toBeUndefined();
  });

  it("设置读不出来（blocked）时策略无从得知：不说，免得把“不知道”写成“默认标准”", () => {
    expect(viewOf(info({ modelSettingsIssue: "invalid_entry", fastMode: "on" }))).toBeUndefined();
    expect(viewOf(info({ modelSettingsIssue: "unreadable_file" }))).toBeUndefined();
  });

  it("目录里没有任何 Fast 模型、用户也没设过策略：什么也不说，输出与没有 Fast 之前一字不差", () => {
    const plain = info({ id: "pi", models: [{ id: "m1", label: "m1" }], defaultModel: undefined });
    expect(viewOf(plain)).toBeUndefined();
    // 显式存的 off 与没存是一回事。
    expect(viewOf({ ...plain, fastMode: "off" })).toBeUndefined();
    expect(renderHarness({ ...plain, fastMode: "off" })).toBe(renderHarness(plain));
    expect(renderHarness(plain)).not.toContain("fast");
  });

  it("目录里没有 Fast 模型、用户却给这个执行端设过 on / disabled：策略照说，开放的支持模型是空的", () => {
    const plain = { models: [{ id: "m1", label: "m1" }], defaultModel: undefined };
    expect(viewOf(info({ ...plain, fastMode: "on" }))).toStrictEqual({ policy: "on", catalogHasFast: false, models: [] });
    expect(viewOf(info({ ...plain, fastMode: "disabled" }))).toStrictEqual({ policy: "disabled", catalogHasFast: false, models: [] });
  });

  it("只列开放给主 Agent 的支持模型；完整目录里还有、却没开放的，只留一个布尔，不带名字", () => {
    const closed = viewOf(info({ allowedModels: ["gpt-5.6-sol", "gpt-5.6-mini"] }));
    expect(closed).toStrictEqual({ policy: "off", catalogHasFast: true, models: [{ id: "gpt-5.6-sol", description: FAST_TEXT }] });
    expect(JSON.stringify(closed)).not.toContain("luna");
  });

  it("开放的模型里一个也不支持 Fast：策略照说，开放的支持模型是空的，目录里有 Fast 这件事保留", () => {
    expect(viewOf(info({ allowedModels: ["gpt-5.6-mini"], fastMode: "on" }))).toStrictEqual({ policy: "on", catalogHasFast: true, models: [] });
    expect(viewOf(info({ allowedModels: [], fastMode: "disabled" }))).toStrictEqual({ policy: "disabled", catalogHasFast: true, models: [] });
  });

  it("目录标了支持、却没给描述的模型：照列，没有 description 这个键，也不替它编一句", () => {
    const bare = viewOf(info({ models: [{ id: "bare", label: "bare", supportsFast: true }], defaultModel: undefined }));
    expect(bare).toStrictEqual({ policy: "off", catalogHasFast: true, models: [{ id: "bare" }] });
  });
});

describe("fastLines：harnesses 里的 Fast 一块", () => {
  it("off（缺省）：标准速度；要 Fast 就按次传 fast: true，点名开放的支持模型，原话另起一行", () => {
    expect(fastLines(view())).toEqual([
      "    fast: standard speed by default — pass `fast: true` to use Fast on gpt-5.6-luna, gpt-5.6-sol, which the harness marks as supporting it",
      `      gpt-5.6-luna, gpt-5.6-sol — harness description: "${FAST_TEXT}"`,
    ]);
  });

  it("on：对支持的模型默认就是 Fast，要标准速度传 fast: false", () => {
    expect(fastLines(view({ policy: "on" }))).toEqual([
      "    fast: on by default (the user's setting) — the default for gpt-5.6-luna, gpt-5.6-sol, which the harness marks as supporting Fast; pass `fast: false` for standard speed",
      `      gpt-5.6-luna, gpt-5.6-sol — harness description: "${FAST_TEXT}"`,
    ]);
  });

  it("disabled：一行，说明 fast: true 会被拒绝；用不了，所以不引用执行端的原话", () => {
    expect(fastLines(view({ policy: "disabled" }))).toEqual([
      "    fast: disabled by the user in Ensemble's settings — `fast: true` is refused for this harness (the harness marks gpt-5.6-luna, gpt-5.6-sol as supporting Fast)",
    ]);
    expect(fastLines(view({ policy: "disabled", models: [] }))).toEqual([
      "    fast: disabled by the user in Ensemble's settings — `fast: true` is refused for this harness",
    ]);
  });

  describe("没有开放的支持模型（空名单）", () => {
    it("目录里有 Fast、只是没有开放：说这个事实，不点名，也不叫主 Agent 去传 fast: true", () => {
      expect(fastLines(view({ models: [] }))).toEqual([
        "    fast: standard speed by default — the harness marks some of its models as supporting Fast, but none of the models open to you is one of them",
      ]);
      expect(fastLines(view({ policy: "on", models: [] }))).toEqual([
        "    fast: on by default (the user's setting) — the harness marks some of its models as supporting Fast, but none of the models open to you is one of them, so sessions run at standard speed",
      ]);
    });

    it("目录里根本没有 Fast（用户只是设过策略）：是另一件事，分开说", () => {
      expect(fastLines(view({ catalogHasFast: false, models: [] }))).toEqual(["    fast: standard speed by default — none of the models open to you is marked as supporting Fast"]);
      expect(fastLines(view({ policy: "on", catalogHasFast: false, models: [] }))).toEqual([
        "    fast: on by default (the user's setting) — none of the models open to you is marked as supporting Fast, so sessions run at standard speed",
      ]);
    });

    it("任何策略下都没有“传 fast: true”的提示", () => {
      for (const policy of ["off", "on", "disabled"] as const) {
        for (const catalogHasFast of [true, false]) {
          const text = fastLines(view({ policy, catalogHasFast, models: [] })).join("\n");
          expect(text, `${policy} / catalogHasFast ${String(catalogHasFast)}`).not.toContain("pass `fast: true`");
        }
      }
    });
  });

  it("描述相同的模型合成一组，不同的各占一行，按第一次出现的先后；没有描述的模型不出现在描述里", () => {
    const lines = fastLines(
      view({
        models: [
          { id: "a", description: "Quick." },
          { id: "b", description: "Slow but sure." },
          { id: "c", description: "Quick." },
          { id: "d" },
        ],
      }),
    );
    expect(lines[0]).toContain("on a, b, c, d,");
    expect(lines.slice(1)).toEqual(['      a, c — harness description: "Quick."', '      b — harness description: "Slow but sure."']);
  });

  it("文字里的原话折叠空白、超过 400 个字符就截断；结构化结果里仍是原文", () => {
    const spaced = "Faster\n   inference,\tmore credits.";
    const long = "x".repeat(500);
    const models = [
      { id: "a", description: spaced },
      { id: "b", description: long },
    ];
    const lines = fastLines(view({ models }));
    expect(lines[1]).toBe('      a — harness description: "Faster inference, more credits."');
    expect(lines[2]).toBe(`      b — harness description: "${"x".repeat(399)}…"`);
    expect(fastData(view({ models })).models).toEqual(models);
  });

  it("点名的模型最多 8 个，余下的数出来", () => {
    const many = Array.from({ length: 10 }, (_, index) => ({ id: `fm${index}` }));
    const [head] = fastLines(view({ models: many }));
    expect(head).toContain("fm0, fm1, fm2, fm3, fm4, fm5, fm6, fm7, … (+2)");
    expect(head).not.toContain("fm8");
  });
});

describe("fastData：结构化结果里的 Fast", () => {
  it("策略、完整目录里有没有支持的模型（只是个布尔）、开放的支持模型；描述原样、不裁剪", () => {
    expect(fastData(view({ policy: "on" }))).toStrictEqual({
      policy: "on",
      catalogHasFast: true,
      models: [
        { id: "gpt-5.6-luna", description: FAST_TEXT },
        { id: "gpt-5.6-sol", description: FAST_TEXT },
      ],
    });
  });

  it("没有描述的模型没有 description 键；没有开放的支持模型时 models 是空数组", () => {
    expect(fastData(view({ models: [{ id: "bare" }] }))).toStrictEqual({ policy: "off", catalogHasFast: true, models: [{ id: "bare" }] });
    expect(fastData(view({ models: [] }))).toStrictEqual({ policy: "off", catalogHasFast: true, models: [] });
  });

  it("没有开放的支持模型时，不泄露没开放的模型", () => {
    const data = fastData(harnessFast(info({ allowedModels: ["gpt-5.6-mini"] }), resolveModelChoices(info({ allowedModels: ["gpt-5.6-mini"] })))!);
    expect(JSON.stringify(data)).not.toMatch(/luna|sol/);
    expect(data).toStrictEqual({ policy: "off", catalogHasFast: true, models: [] });
  });
});

describe("renderHarness 里的 Fast 块", () => {
  it("写在 models / efforts 之后、can 之前", () => {
    const lines = linesOf(renderHarness(info()));
    const at = (prefix: string): number => lines.findIndex((line) => line.startsWith(prefix));
    expect(at("    models:")).toBeGreaterThan(-1);
    expect(at("    efforts:")).toBeGreaterThan(at("    models:"));
    expect(at("    fast:")).toBeGreaterThan(at("    efforts:"));
    expect(at("    can:")).toBeGreaterThan(at("    fast:"));
    // 描述的那一行紧跟在 fast 行之后。
    expect(lines[at("    fast:") + 1]).toContain("— harness description:");
  });

  it("三种策略各自的一行：缺省 off、on、disabled", () => {
    expect(fastBlock(renderHarness(info()))[0]).toContain("standard speed by default");
    expect(fastBlock(renderHarness(info({ fastMode: "on" })))[0]).toContain("on by default (the user's setting)");
    expect(fastBlock(renderHarness(info({ fastMode: "disabled" })))).toEqual([
      "    fast: disabled by the user in Ensemble's settings — `fast: true` is refused for this harness (the harness marks gpt-5.6-luna, gpt-5.6-sol as supporting Fast)",
    ]);
  });

  it("没有开放的支持模型：用户设的策略照样写，不泄露没开放的模型，也不引用它们的原话", () => {
    for (const fastMode of [undefined, "on", "disabled"] as const) {
      const text = renderHarness(info({ allowedModels: ["gpt-5.6-mini"], ...(fastMode ? { fastMode } : {}) }));
      const label = String(fastMode);
      expect(fastBlock(text), label).toHaveLength(1);
      expect(text, label).not.toContain("gpt-5.6-luna");
      expect(text, label).not.toContain("gpt-5.6-sol");
      expect(text, label).not.toContain(FAST_TEXT);
      expect(text, label).not.toContain("pass `fast: true`");
    }
    expect(fastBlock(renderHarness(info({ allowedModels: ["gpt-5.6-mini"], fastMode: "on" })))[0]).toContain("none of the models open to you is one of them, so sessions run at standard speed");
  });

  it("名单是空的（没有任何开放模型）：用户设的 on / disabled 不会被悄悄吞掉", () => {
    const on = renderHarness(info({ allowedModels: [], fastMode: "on" }));
    expect(on).toContain("models: none allowed");
    expect(fastBlock(on)).toEqual(["    fast: on by default (the user's setting) — the harness marks some of its models as supporting Fast, but none of the models open to you is one of them, so sessions run at standard speed"]);
    expect(fastBlock(renderHarness(info({ allowedModels: [], fastMode: "disabled" })))[0]).toContain("disabled by the user");
  });

  it("没有就绪、或设置读不出来的执行端：没有 Fast 块", () => {
    expect(fastBlock(renderHarness(info({ status: "needs_setup", fastMode: "on" })))).toEqual([]);
    const blocked = renderHarness(info({ modelSettingsIssue: "invalid_entry", fastMode: "on" }));
    expect(blocked).toContain("models: settings unavailable");
    expect(fastBlock(blocked)).toEqual([]);
  });
});

describe("模型旁边的 Fast 标记", () => {
  it("标记就是 Fast", () => {
    expect(FAST_MARK).toBe("Fast");
  });

  it("只在 fast 是 true 时写，紧跟在实际用的模型之后，排在“(requested …)”与强度之前", () => {
    expect(modelText({ requested: "fast-alias", resolved: "gpt-5.6-luna" }, "low", true)).toBe("gpt-5.6-luna · Fast (requested fast-alias), effort low");
    expect(modelText({ requested: "gpt-5.6-luna" }, undefined, true)).toBe("gpt-5.6-luna · Fast");
    expect(modelText(undefined, undefined, true)).toBe("harness default · Fast");
  });

  it("false、没有回报（undefined）与不传，都和以前一字不差", () => {
    const model = { requested: "fast-alias", resolved: "gpt-5.6-luna" };
    const plain = "gpt-5.6-luna (requested fast-alias), effort low";
    expect(modelText(model, "low")).toBe(plain);
    expect(modelText(model, "low", false)).toBe(plain);
    expect(modelText(model, "low", undefined)).toBe(plain);
    expect(modelText(undefined, undefined, false)).toBe("harness default");
  });

  describe("会话详情（status 的 detail、wait、read 用的 renderSessionDetail）", () => {
    const modelLine = (summary: SessionSummary): string | undefined => linesOf(renderSessionDetail(summary)).find((line) => line.startsWith("    model:"));

    it("执行端回报以 Fast 运行：模型旁标 Fast", () => {
      expect(modelLine(summaryOf({ fast: true }))).toBe("    model: test-model · Fast");
    });

    it("回报标准档位、还没有回报、只是请求过 Fast（requestedFast 是派发时的目标，不是结果）：都不标", () => {
      for (const meta of [{ fast: false }, {}, { requestedFast: true }, { requestedFast: true, fast: false }] satisfies Partial<SessionMeta>[]) {
        expect(modelLine(summaryOf(meta)), JSON.stringify(meta)).toBe("    model: test-model");
      }
    });

    it("以执行端的回报为准：请求了标准、回报是 Fast，照标", () => {
      expect(modelLine(summaryOf({ requestedFast: false, fast: true }))).toBe("    model: test-model · Fast");
    });
  });

  describe("结构化结果里的会话（compactSession）", () => {
    it("只在实际是 Fast 时多一个 fast: true，紧跟在 model 后面", () => {
      const compact = compactSession(summaryOf({ fast: true }));
      expect(compact["fast"]).toBe(true);
      const keys = Object.keys(compact);
      expect(keys.indexOf("fast")).toBe(keys.indexOf("model") + 1);
    });

    it("false、没回报、只是请求过：没有 fast 这个键（也不写 fast: false）", () => {
      for (const meta of [{ fast: false }, {}, { requestedFast: true }] satisfies Partial<SessionMeta>[]) {
        expect(compactSession(summaryOf(meta)), JSON.stringify(meta)).not.toHaveProperty("fast");
      }
    });
  });
});
