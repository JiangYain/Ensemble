import { describe, expect, it } from "vitest";
import { REPORT_LABELS } from "./report-labels";
import { build, family, finish, render, say, startTask, taskMeta } from "./report.fixtures";
import type { Built } from "./report.fixtures";
import type { ReportOptions } from "./report";
import type { SessionMeta } from "./types";

/**
 * 报告里的 Fast 标记：只在执行端实际回报以 Fast 运行（`SessionSummary.fast === true`）时，才在概览的“模型”一格、紧跟模型之后写一个 Fast。
 * 请求过（requestedFast）、默认开着、执行端回报的是标准档位（false）或还没回报（没有这个字段），都不写——报告只写记录里确有的事实。
 */

function session(meta: Partial<SessionMeta> = {}, id = "ses_fast"): Built {
  return build(
    id,
    (log) => {
      startTask(log, "Make the build faster");
      say(log, "run_1", "Done.", "a_final");
      finish(log, "run_1");
    },
    { title: "Speed pass", ...taskMeta("Make the build faster"), ...meta },
  );
}

/** 概览表里“模型”那一行（语言不同，行首的字段名不同）。 */
function modelRow(markdown: string, lang: ReportOptions["lang"] = "en"): string {
  const label = REPORT_LABELS[lang].fModel;
  const row = markdown.split("\n").find((line) => line.startsWith(`| ${label} |`));
  if (!row) throw new Error(`no "${label}" row in the overview`);
  return row;
}

describe("the Fast mark in the report overview", () => {
  it("follows the model when the harness reported a Fast run", () => {
    const markdown = render([session({ fast: true })]);
    expect(modelRow(markdown)).toBe("| Model | `test-model` · Fast |");
  });

  it("is written in the Chinese report too, with the same wording", () => {
    const markdown = render([session({ fast: true })], { lang: "zh" });
    expect(modelRow(markdown, "zh")).toBe("| 模型 | `test-model` · Fast |");
    expect(REPORT_LABELS.zh.fastMark).toBe("Fast");
    expect(REPORT_LABELS.en.fastMark).toBe("Fast");
  });

  it("sits right after the model, before the requested name and the provider", () => {
    const markdown = render([session({ fast: true, model: { requested: "alias", resolved: "gpt-5.5", provider: "OpenAI" } })]);
    expect(modelRow(markdown)).toBe("| Model | `gpt-5.5` · Fast (requested: `alias`) — OpenAI |");
  });

  it("is still shown when no model name was recorded, so the field never reads as standard speed", () => {
    const markdown = render([session({ fast: true, model: {} })]);
    expect(modelRow(markdown)).toBe("| Model | not specified · Fast |");
  });

  it("is never written for a standard-speed report, a missing report, or a mere request", () => {
    // 执行端回报了标准档位（false）、还没回报（没有字段）、只是请求过 Fast（requestedFast 是派发时的目标，不是结果）。
    for (const meta of [{ fast: false }, {}, { requestedFast: true }, { requestedFast: true, fast: false }] satisfies Partial<SessionMeta>[]) {
      const markdown = render([session(meta)]);
      expect(modelRow(markdown), JSON.stringify(meta)).toBe("| Model | `test-model` |");
      expect(markdown, JSON.stringify(meta)).not.toContain("Fast");
    }
  });

  it("follows the harness's own report over the requested target", () => {
    // 要了 Fast、执行端回报标准：以回报为准，不标；要了标准、执行端回报 Fast：以回报为准，标。
    expect(modelRow(render([session({ requestedFast: true, fast: false })]))).not.toContain("Fast");
    expect(modelRow(render([session({ requestedFast: false, fast: true })]))).toContain("· Fast");
  });

  it("marks only the sessions that really ran in Fast in a task-tree report", () => {
    const sessions = family().map((built) =>
      built.summary.id === "ses_b" ? { ...built, summary: { ...built.summary, fast: true } } : built,
    );
    const markdown = render(sessions, { scope: "tree" }, "ses_root");
    // 整份报告里只有一个会话标了 Fast：每个会话各自一张概览表，三个别的会话的模型一格没有标记。
    expect(markdown.split("\n").filter((line) => line.startsWith("| Model |") && line.includes("· Fast"))).toHaveLength(1);
    expect(markdown.split("\n").filter((line) => line.startsWith("| Model |"))).toHaveLength(4);
  });
});
