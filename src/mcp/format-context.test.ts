import type { ContextRefReceipt } from "@shared/handoff";
import { describe, expect, it } from "vitest";
import { renderContextRefs } from "./format-context";

/**
 * `delegate` 回执里“这次交接了什么”的文字：写给主模型看的英文，一行一件事，只陈述事实（取到了什么、取自第几次运行、被截断没有），
 * 不加评价与建议。每个分支各有一条，字符串逐字断言——这些字每次引用都会进主模型的上下文，措辞变了要有人注意到。
 */

const AT = "2026-03-04T05:06:07.000Z";

function receipt(over: Partial<ContextRefReceipt> = {}): ContextRefReceipt {
  return { sessionId: "ses_up", include: ["result"], at: AT, title: "Fix the parser", harness: "codex", phase: "done", runCount: 1, ...over };
}

const HEADER_ONE = "    context from a session, copied verbatim from its own record into the new session's prompt:";
const HEADER_MANY = (n: number): string => `    context from ${n} sessions, copied verbatim from their own record into the new session's prompt:`;

describe("renderContextRefs", () => {
  it("没有引用就什么都不输出（调用方可以直接展开）", () => {
    expect(renderContextRefs([])).toEqual([]);
  });

  it("三样都取：一行总述，一行一个会话；写明取自第几次运行、跳过了哪一次、几个路径、哪次运行的什么错误", () => {
    const lines = renderContextRefs([
      receipt({
        include: ["result", "files", "error"],
        runCount: 2,
        result: { found: true, label: "final", runIndex: 1, chars: 29, sentChars: 29, latest: { runIndex: 2, status: "failed" } },
        files: { total: 2, sent: 2 },
        error: { found: true, code: "executor_exit", runIndex: 2 },
      }),
    ]);

    expect(lines).toEqual([
      HEADER_ONE,
      "      ses_up “Fix the parser” (codex; done when read): result: final answer, 29 chars, run 1 of 2; run 2 (failed) had none; files: 2 paths; error: executor_exit in run 2",
    ]);
  });

  it("只写请求了的部分", () => {
    const lines = renderContextRefs([receipt({ result: { found: true, label: "final", runIndex: 1, chars: 5, sentChars: 5 } })]);

    expect(lines[1]).toBe("      ses_up “Fix the parser” (codex; done when read): result: final answer, 5 chars, run 1 of 1");
  });

  it("没有标 final 的文字、被截断的文字：照实说“最后一条消息，没有标成最终回答”与交出去了多少", () => {
    const lines = renderContextRefs([receipt({ result: { found: true, label: "unlabeled", runIndex: 1, chars: 50_000, sentChars: 40_000 } })]);

    expect(lines[1]).toContain("result: last message, not marked final, first 40000 of 50000 chars (truncated), run 1 of 1");
  });

  it.each([
    ["no_runs", "result: none (the session has no runs)"],
    ["no_text", "result: none (its runs wrote no assistant text)"],
    ["no_final", "result: none (all its messages were progress notes, none marked final)"],
  ] as const)("取不到结果（%s）：写明原因，不留空", (reason, phrase) => {
    const lines = renderContextRefs([receipt({ result: { found: false, reason } })]);

    expect(lines[1]).toBe(`      ses_up “Fix the parser” (codex; done when read): ${phrase}`);
  });

  it("文件清单：没有、一个、被截断（列了几个、一共多少）", () => {
    const filesLine = (files: { total: number; sent: number }): string | undefined => renderContextRefs([receipt({ include: ["files"], files })])[1];

    expect(filesLine({ total: 0, sent: 0 })).toContain("): files: none reported");
    expect(filesLine({ total: 1, sent: 1 })).toContain("): files: 1 path");
    expect(filesLine({ total: 1, sent: 1 })).not.toContain("1 paths");
    expect(filesLine({ total: 203, sent: 200 })).toContain("): files: 200 of 203 paths listed");
  });

  it("错误：没有、某次运行的、会话级的、消息被截断的", () => {
    const errorLine = (error: NonNullable<ContextRefReceipt["error"]>): string | undefined => renderContextRefs([receipt({ include: ["error"], error })])[1];

    expect(errorLine({ found: false })).toContain("): error: none recorded");
    expect(errorLine({ found: true, code: "boom", runIndex: 1 })).toContain("): error: boom in run 1");
    expect(errorLine({ found: true, code: "spawn_failed" })).toContain("): error: spawn_failed (session-level)");
    expect(errorLine({ found: true, code: "boom", runIndex: 1, truncated: true })).toContain("): error: boom in run 1, message truncated");
  });

  it("多个会话：总述写个数，一个会话一行，顺序与回执一致", () => {
    const lines = renderContextRefs([
      receipt({ sessionId: "ses_a", title: "Upstream A", result: { found: true, label: "final", runIndex: 1, chars: 3, sentChars: 3 } }),
      receipt({ sessionId: "ses_b", title: "Upstream B", harness: "claude", phase: "failed", result: { found: false, reason: "no_text" } }),
    ]);

    expect(lines).toEqual([
      HEADER_MANY(2),
      "      ses_a “Upstream A” (codex; done when read): result: final answer, 3 chars, run 1 of 1",
      "      ses_b “Upstream B” (claude; failed when read): result: none (its runs wrote no assistant text)",
    ]);
  });

  it("标题里的换行与连续空白压成一个空格，太长的截断（回执一行就是一行）", () => {
    const lines = renderContextRefs([receipt({ title: "Line one\n  Line two", result: { found: false, reason: "no_runs" } }), receipt({ sessionId: "ses_b", title: "T".repeat(70), result: { found: false, reason: "no_runs" } })]);

    expect(lines[1]).toContain("“Line one Line two”");
    expect(lines[2]).toContain(`“${"T".repeat(59)}…”`);
  });
});

describe("renderContextRefs：取样时上游还没结束", () => {
  it.each(["starting", "queued", "running"] as const)("%s：括号里写明“not finished: partial output”，整行（结果、文件、错误）都只是当时已记录的", (phase) => {
    const lines = renderContextRefs([
      receipt({
        phase,
        include: ["result", "files", "error"],
        result: { found: true, label: "unlabeled", runIndex: 1, chars: 32, sentChars: 32, inProgress: true },
        files: { total: 1, sent: 1 },
        error: { found: false },
      }),
    ]);

    expect(lines).toEqual([
      HEADER_ONE,
      `      ses_up “Fix the parser” (codex; ${phase} when read, not finished: partial output): result: last message, not marked final, 32 chars, run 1 of 1 (not finished: partial); files: 1 path; error: none recorded`,
    ]);
  });

  it("什么都还没写（排队中、没有任何运行文字）：阶段照写，结果是“none”，不假装有内容", () => {
    const lines = renderContextRefs([receipt({ phase: "queued", runCount: 0, result: { found: false, reason: "no_runs" } })]);

    expect(lines[1]).toBe("      ses_up “Fix the parser” (codex; queued when read, not finished: partial output): result: none (the session has no runs)");
  });

  it.each([
    ["queued", "running", "run 2 (queued) had none yet"],
    ["starting", "running", "run 2 (starting) had none yet"],
    ["running", "running", "run 2 (running) had none yet"],
    ["failed", "done", "run 2 (failed) had none"],
    ["cancelled", "done", "run 2 (cancelled) had none"],
    ["completed", "done", "run 2 (completed) had none"],
  ] as const)("被跳过的最新一次运行是 %s：没结束的写“had none yet”（还没有），已结束的写“had none”", (status, phase, phrase) => {
    const lines = renderContextRefs([
      receipt({ phase, runCount: 2, result: { found: true, label: "final", runIndex: 1, chars: 29, sentChars: 29, latest: { runIndex: 2, status } } }),
    ]);

    expect(lines[1]).toContain(`run 1 of 2; ${phrase}`);
    // 句子到此为止：已结束的写法后面没有 “yet”，没结束的有。
    expect(lines[1]?.endsWith(phrase)).toBe(true);
  });

  it("多轮：最新一次运行没结束、已经写了一部分，同时更早的一次运行有最终回答没有交——两件事都写明", () => {
    const lines = renderContextRefs([
      receipt({
        phase: "running",
        runCount: 2,
        result: { found: true, label: "unlabeled", runIndex: 2, chars: 40, sentChars: 40, inProgress: true, earlierFinal: { runIndex: 1 } },
      }),
    ]);

    expect(lines[1]).toBe(
      "      ses_up “Fix the parser” (codex; running when read, not finished: partial output): " +
        "result: last message, not marked final, 40 chars, run 2 of 2 (not finished: partial); run 1 had a final answer, not copied",
    );
  });

  it("截断与未结束可以同时出现：先写交了多少，再写这是部分", () => {
    const lines = renderContextRefs([receipt({ phase: "running", result: { found: true, label: "unlabeled", runIndex: 1, chars: 50_000, sentChars: 40_000, inProgress: true } })]);

    expect(lines[1]).toContain("result: last message, not marked final, first 40000 of 50000 chars (truncated), run 1 of 1 (not finished: partial)");
  });

  it.each(["ready", "done", "failed", "cancelled", "stopped", "lost"] as const)("%s：不是进行中的阶段，回执一个字都不带“not finished”", (phase) => {
    const lines = renderContextRefs([receipt({ phase, result: { found: true, label: "final", runIndex: 1, chars: 5, sentChars: 5 } })]);

    expect(lines[1]).toBe(`      ses_up “Fix the parser” (codex; ${phase} when read): result: final answer, 5 chars, run 1 of 1`);
    expect(lines.join("\n")).not.toContain("not finished");
  });

  it("多个会话：只有进行中的那一行带标记，已结束的照旧", () => {
    const lines = renderContextRefs([
      receipt({ sessionId: "ses_a", title: "Upstream A", result: { found: true, label: "final", runIndex: 1, chars: 3, sentChars: 3 } }),
      receipt({ sessionId: "ses_b", title: "Upstream B", phase: "running", result: { found: true, label: "unlabeled", runIndex: 1, chars: 4, sentChars: 4, inProgress: true } }),
    ]);

    expect(lines).toEqual([
      HEADER_MANY(2),
      "      ses_a “Upstream A” (codex; done when read): result: final answer, 3 chars, run 1 of 1",
      "      ses_b “Upstream B” (codex; running when read, not finished: partial output): result: last message, not marked final, 4 chars, run 1 of 1 (not finished: partial)",
    ]);
  });
});
