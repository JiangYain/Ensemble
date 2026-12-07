import { clip, collapseWhitespace } from "@shared/format";
import { ACTIVE_PHASES, type ContextRefReceipt, type HandoffErrorFact, type HandoffFilesFact, type HandoffNoResult, type HandoffResultFact } from "@shared/handoff";
import type { RunStatus } from "@shared/types";

/**
 * `delegate` 回执里“这次从别的会话交接了什么”：一行总述，加每个被引用的会话一行。
 * 与 format.ts 一样：写给主模型看的英文、一行一件事、只陈述事实（取到了什么、取自第几次运行、被截断没有、取样时会话是否还没结束），不加评价与建议；纯函数。
 * 单独成文件：format.ts 是各个工具共用的大文件，别的改动也在动它。
 */

const NO_RESULT_TEXT: Record<HandoffNoResult, string> = {
  no_runs: "the session has no runs",
  no_text: "its runs wrote no assistant text",
  no_final: "all its messages were progress notes, none marked final",
};

/** 被跳过的最新一次运行取样时还没有结束：它不是“没有”，而是“还没有”。 */
const RUN_UNFINISHED: ReadonlySet<RunStatus> = new Set<RunStatus>(["queued", "starting", "running"]);

function resultPhrase(fact: HandoffResultFact, runCount: number): string {
  if (!fact.found) return `result: none (${NO_RESULT_TEXT[fact.reason]})`;
  const what = fact.label === "final" ? "final answer" : "last message, not marked final";
  const size = fact.sentChars < fact.chars ? `first ${fact.sentChars} of ${fact.chars} chars (truncated)` : `${fact.chars} chars`;
  // 取的那次运行本身没结束：文字是它截至当时写下的部分。
  const partial = fact.inProgress ? " (not finished: partial)" : "";
  const skipped = fact.latest ? `; run ${fact.latest.runIndex} (${fact.latest.status}) had none${RUN_UNFINISHED.has(fact.latest.status) ? " yet" : ""}` : "";
  const earlier = fact.earlierFinal ? `; run ${fact.earlierFinal.runIndex} had a final answer, not copied` : "";
  return `result: ${what}, ${size}, run ${fact.runIndex} of ${runCount}${partial}${skipped}${earlier}`;
}

function filesPhrase(fact: HandoffFilesFact): string {
  if (fact.total === 0) return "files: none reported";
  return fact.sent < fact.total ? `files: ${fact.sent} of ${fact.total} paths listed` : `files: ${fact.total} ${fact.total === 1 ? "path" : "paths"}`;
}

function errorPhrase(fact: HandoffErrorFact): string {
  if (!fact.found) return "error: none recorded";
  const where = fact.runIndex !== undefined ? ` in run ${fact.runIndex}` : " (session-level)";
  return `error: ${fact.code}${where}${fact.truncated ? ", message truncated" : ""}`;
}

/** 没有引用时返回空数组（调用方可以直接展开）。 */
export function renderContextRefs(refs: readonly ContextRefReceipt[]): string[] {
  if (refs.length === 0) return [];
  const many = refs.length > 1;
  return [
    `    context from ${many ? `${refs.length} sessions` : "a session"}, copied verbatim from ${many ? "their" : "its"} own record into the new session's prompt:`,
    ...refs.map((ref) => {
      const parts = [
        ref.result ? resultPhrase(ref.result, ref.runCount) : undefined,
        ref.files ? filesPhrase(ref.files) : undefined,
        ref.error ? errorPhrase(ref.error) : undefined,
      ].filter((part): part is string => part !== undefined);
      // 取样时会话还在进行：整行都只是“截至当时已经记录的”，不是它的最终产出。
      const when = ACTIVE_PHASES.has(ref.phase) ? `${ref.phase} when read, not finished: partial output` : `${ref.phase} when read`;
      return `      ${ref.sessionId} “${clip(collapseWhitespace(ref.title), 60)}” (${ref.harness}; ${when}): ${parts.join("; ")}`;
    }),
  ];
}
