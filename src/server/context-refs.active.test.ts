import type { EnsembleEvent } from "@shared/events";
import { handedOverText, type SessionContextItem } from "@shared/handoff";
import { changed, fail, finish, queueRun, say, startRun, stream } from "@shared/handoff.fixtures";
import type { SessionSummary } from "@shared/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANSWER, AT, FakeHub, HEAD, PARTIAL, SOURCE_TAIL, UP, answered, fake, prepare, ref, streaming, waiting } from "./context-refs.fixtures";

/**
 * 会话引用的展开（四）：上游还在进行（starting / queued / running）。
 * 以前这样的引用会被 `context_session_active` 拒绝；现在允许，交出去的是截至取样那一刻**已经记录**的部分，不是定稿：
 * 注入文本里写明“仍在进行”和当时的阶段，回执（取样事实）里标明，取到的内容与别的引用一样冻结在派发那一刻。
 * 取哪一段（尤其多轮时）的规则在 shared/handoff.test.ts；整条路径（真中枢、管理器、HTTP）在 manager.context-refs.test.ts 与 service.context-refs.test.ts。
 * 已结束的上游的块格式在 context-refs.test.ts，取不到、拒绝与额度在 context-refs.reject.test.ts。
 */

const where = (id: string): string => `Ensemble session ${id} (page #/s/${id}, or the read tool)`;

/** 来源行之后那一行：写明取样时会话没有结束，下面只是已经记录的部分。 */
const inProgress = (phase: string): string =>
  `In progress: this session had not finished when it was sampled (phase "${phase}"). `
  + "What follows is what it had recorded up to that moment, not necessarily its final result; it may have recorded more since, and none of that is included.";

// 取样时刻是注入文本的一部分：把日期定住，整段文字才能逐字断言。
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(AT) });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("prepareSessionContext：引用还在进行的上游", () => {
  it("运行中、只写了半截：交出去的就是这半截，来源行之后写明仍在进行，结果段写明这次运行没结束、可能停在半句话上；回执里带 inProgress", async () => {
    const upstream = streaming(UP, { title: "Fix the parser" });

    const prepared = await prepare(new FakeHub(upstream), [ref(UP)]);

    const block = [
      "### Session ses_up: Fix the parser",
      `Source: session ses_up (codex), sampled ${AT}, phase "running", 1 run. ${SOURCE_TAIL}`,
      inProgress("running"),
      "",
      "#### Last message so far (run 1 of 1, in progress when sampled)",
      "Run 1 had not finished when this was sampled, so this is only what it had written up to that moment; it may stop mid-sentence.",
      "The executor had not marked any message of this run as a final answer yet, so this is simply the last message it had written; it may not be a conclusion.",
      "```text",
      PARTIAL,
      "```",
    ].join("\n");
    expect(prepared.prompt).toBe(`Review the fix${HEAD}${block}`);

    expect(prepared.receipts).toEqual([
      {
        sessionId: UP,
        include: ["result"],
        at: AT,
        title: "Fix the parser",
        harness: "codex",
        phase: "running",
        runCount: 1,
        result: { found: true, label: "unlabeled", runIndex: 1, chars: PARTIAL.length, sentChars: PARTIAL.length, inProgress: true },
      },
    ]);
    // 记录里的那一项：取样事实与块的区间；正文只在提示里。
    const item = prepared.context[0] as SessionContextItem;
    expect(item.sample).toMatchObject({ phase: "running", result: { inProgress: true } });
    expect(handedOverText(prepared.prompt, item)).toBe(block);
  });

  it.each(["starting", "queued", "running"] as const)("阶段是 %s：不再拒绝，来源行与“仍在进行”那一行都写着这个阶段，回执里是它", async (phase) => {
    const prepared = await prepare(new FakeHub(streaming(UP, { phase })), [ref(UP)]);

    expect(prepared.prompt).toContain(`phase "${phase}", 1 run.`);
    expect(prepared.prompt).toContain(inProgress(phase));
    expect(prepared.receipts[0]?.phase).toBe(phase);
  });

  it("热会话里已写下的最后一条文字取最新的：同一条的增量拼在一起，原文不裁剪", async () => {
    const upstream = streaming(UP, {}, "First half, ");
    stream(upstream.log, "run_1", "item_0", "second half\n  and the rest");

    const prepared = await prepare(new FakeHub(upstream), [ref(UP)]);

    expect(prepared.prompt).toContain("```text\nFirst half, second half\n  and the rest\n```");
  });

  it("运行中、执行端已把这段标成 final（Codex 知道阶段时就这样）：标题写 Final answer so far，不再多一句“没有标记”", async () => {
    const upstream = fake(UP, { phase: "running", hot: true }, (log) => {
      startRun(log, "run_1", 1);
      stream(log, "run_1", "m", "Conclusion so f", "final");
    });

    const prepared = await prepare(new FakeHub(upstream), [ref(UP)]);

    expect(prepared.prompt).toContain(
      "#### Final answer so far (run 1 of 1, in progress when sampled)\n"
        + "Run 1 had not finished when this was sampled, so this is only what it had written up to that moment; it may stop mid-sentence.\n"
        + "```text\nConclusion so f\n```",
    );
    expect(prepared.prompt).not.toContain("had not marked any message");
    expect(prepared.receipts[0]?.result).toEqual({ found: true, label: "final", runIndex: 1, chars: 15, sentChars: 15, inProgress: true });
  });

  it("多轮：第 1 轮标过最终回答、第 2 轮正在写——交出第 2 轮已写下的部分，并写明第 1 轮有最终回答没有交；回执同样告知", async () => {
    const upstream = fake(UP, { phase: "running", hot: true }, (log) => {
      startRun(log, "run_1", 1);
      say(log, "run_1", "item_0", ANSWER, "final");
      finish(log, "run_1");
      startRun(log, "run_2", 2);
      stream(log, "run_2", "item_0", PARTIAL);
    });

    const prepared = await prepare(new FakeHub(upstream), [ref(UP)]);

    expect(prepared.prompt).toContain(
      [
        "#### Last message so far (run 2 of 2, in progress when sampled)",
        "Run 2 had not finished when this was sampled, so this is only what it had written up to that moment; it may stop mid-sentence.",
        "The executor had not marked any message of this run as a final answer yet, so this is simply the last message it had written; it may not be a conclusion.",
        `Run 1, an earlier run, did mark a final answer of its own; it is not included here. Full text: ${where(UP)}.`,
        "```text",
        PARTIAL,
        "```",
      ].join("\n"),
    );
    // 第 1 轮的最终回答确实没有进提示里。
    expect(prepared.prompt).not.toContain("All tests pass");
    expect(prepared.receipts[0]).toMatchObject({
      phase: "running",
      runCount: 2,
      result: { found: true, label: "unlabeled", runIndex: 2, inProgress: true, earlierFinal: { runIndex: 1 } },
    });
  });

  it("排队等并发名额、一个字都没写：每一项都写“None yet”，带着当时的阶段，回执里是对应的事实", async () => {
    const prepared = await prepare(new FakeHub(waiting(UP, {})), [ref(UP, { include: ["result", "files", "error"] })]);

    const tail = [
      "#### Final answer",
      "None yet: none of its 1 run wrote any assistant text (session phase at sampling: queued).",
      "",
      "#### Files changed so far",
      "None yet: no run in this session had reported a file change when it was sampled (session phase at sampling: queued). Edits made through shell commands may not be reported.",
      "",
      "#### Last error so far",
      "None yet: no run or session failure had been recorded when it was sampled (session phase at sampling: queued).",
    ].join("\n");
    expect(prepared.prompt.endsWith(tail)).toBe(true);
    expect(prepared.prompt).toContain(inProgress("queued"));
    expect(prepared.receipts[0]).toMatchObject({
      phase: "queued",
      runCount: 1,
      result: { found: false, reason: "no_text" },
      files: { total: 0, sent: 0 },
      error: { found: false },
    });
  });

  it("一个会话都没有运行（刚创建）：同样不拒绝，写明没有运行与当时的阶段", async () => {
    const prepared = await prepare(new FakeHub(fake(UP, { phase: "starting", hot: true })), [ref(UP)]);

    expect(prepared.prompt).toContain(inProgress("starting"));
    expect(prepared.prompt.endsWith("#### Final answer\nNone yet: this session has no runs (session phase at sampling: starting).")).toBe(true);
    expect(prepared.receipts[0]?.result).toEqual({ found: false, reason: "no_runs" });
  });

  it("会话在排队、但前一轮已经结束：交的是那一轮完整的最终回答，写明新的一轮还没写出东西——不带 inProgress（这段文字是完整的）", async () => {
    const upstream = fake(UP, { phase: "queued", hot: true }, (log) => {
      startRun(log, "run_1", 1);
      say(log, "run_1", "item_0", ANSWER, "final");
      finish(log, "run_1");
      queueRun(log, "run_2", 2);
    });

    const prepared = await prepare(new FakeHub(upstream), [ref(UP)]);

    const block = [
      "### Session ses_up: Upstream task",
      `Source: session ses_up (codex), sampled ${AT}, phase "queued", 2 runs. ${SOURCE_TAIL}`,
      inProgress("queued"),
      "",
      "#### Final answer (run 1 of 2)",
      "Run 2 (queued) had not written a final answer yet when this was sampled, so this is from run 1.",
      "```text",
      "Parser fixed.",
      "All tests pass.",
      "```",
    ].join("\n");
    expect(prepared.prompt).toBe(`Review the fix${HEAD}${block}`);
    expect(prepared.receipts[0]?.result).toEqual({
      found: true,
      label: "final",
      runIndex: 1,
      chars: ANSWER.length,
      sentChars: ANSWER.length,
      latest: { runIndex: 2, status: "queued" },
    });
  });

  it("文件与错误也带“so far”：已经上报的文件、已经记录的失败照实交出，还没有的写“None yet”", async () => {
    const files = streaming(UP, {});
    changed(files.log, "run_1", [["src/a.ts", "created"], ["src/b.ts", "modified"]]);
    const filesOnly = await prepare(new FakeHub(files), [ref(UP, { include: ["files", "error"] })]);
    expect(filesOnly.prompt).toContain(
      "#### Files changed so far (2 paths across all 1 run, as reported by the executor)\n- src/a.ts (created)\n- src/b.ts (modified)",
    );
    expect(filesOnly.prompt).toContain("#### Last error so far\nNone yet: no run or session failure had been recorded when it was sampled (session phase at sampling: running).");
    expect(filesOnly.receipts[0]).toMatchObject({ files: { total: 2, sent: 2 }, error: { found: false } });

    const retry = fake(UP, { phase: "running", hot: true }, (log) => {
      startRun(log, "run_1", 1);
      fail(log, "run_1", "executor_exit", "Process exited with code 1");
      startRun(log, "run_2", 2);
      stream(log, "run_2", "item_0", "Retrying, so far");
    });
    const afterFailure = await prepare(new FakeHub(retry), [ref(UP, { include: ["error"] })]);
    expect(afterFailure.prompt).toContain("#### Last error so far (run 1 of 2, code: executor_exit)\n```text\nProcess exited with code 1\n```");
    expect(afterFailure.receipts[0]?.error).toEqual({ found: true, code: "executor_exit", runIndex: 1 });
  });

  it("已经结束的阶段不带这些说法：没有“仍在进行”那一行，标题与“None”都是原样（回归）", async () => {
    const prepared = await prepare(new FakeHub(fake(UP, { phase: "done" })), [ref(UP, { include: ["result", "files", "error"] })]);

    expect(prepared.prompt).not.toContain("In progress:");
    expect(prepared.prompt).not.toContain("so far");
    expect(prepared.prompt).not.toContain("None yet");
    expect(prepared.prompt).toContain("#### Final answer\nNone: this session has no runs (session phase at sampling: done).");
  });

  it("说明（note）在“仍在进行”那一行之后：出处、进行中、发起端的话，依次排列", async () => {
    const prepared = await prepare(new FakeHub(streaming(UP)), [ref(UP, { note: "Check the parser first" })]);

    const { prompt } = prepared;
    expect(prompt.indexOf("Source: session ses_up")).toBeGreaterThan(-1);
    expect(prompt.indexOf("In progress: ")).toBeGreaterThan(prompt.indexOf("Source: session ses_up"));
    expect(prompt.indexOf("Note from the delegating agent: Check the parser first")).toBeGreaterThan(prompt.indexOf("In progress: "));
  });
});

describe("prepareSessionContext：取样的那一刻与之后", () => {
  it("取样只发生在调用的那一刻：上游之后写完了，已经取到的回执不变，再引用一次才是新的样子", async () => {
    const upstream = streaming(UP, {}, "Draft: parser fix");
    const hub = new FakeHub(upstream);

    const first = await prepare(hub, [ref(UP)]);
    const frozen = { prompt: first.prompt, receipts: structuredClone(first.receipts), context: structuredClone(first.context) };

    // 上游接着写、写完、结束。
    stream(upstream.log, "run_1", "item_0", " and it passes", "final");
    finish(upstream.log, "run_1");
    upstream.summary = { ...upstream.summary, phase: "done" } as SessionSummary;

    expect(first.prompt).toBe(frozen.prompt);
    expect(first.receipts).toEqual(frozen.receipts);
    expect(first.context).toEqual(frozen.context);
    expect(first.prompt).toContain("Draft: parser fix\n```");
    expect(first.prompt).not.toContain("and it passes");

    const second = await prepare(hub, [ref(UP)]);
    expect(second.prompt).toContain("```text\nDraft: parser fix and it passes\n```");
    expect(second.prompt).not.toContain("In progress:");
    expect(second.receipts[0]).toMatchObject({ phase: "done", result: { found: true, label: "final", runIndex: 1 } });
    expect(second.receipts[0]?.result).not.toHaveProperty("inProgress");
  });

  it("热会话：先读事件、再取摘要（读事件会把暂存在合并窗口里的流式增量先提交，摘要才不比事件旧一拍）", async () => {
    const calls: string[] = [];
    class RecordingHub extends FakeHub {
      override summary(id: string): SessionSummary | undefined {
        calls.push(`summary:${id}`);
        return super.summary(id);
      }

      override events(id: string): EnsembleEvent[] {
        calls.push(`events:${id}`);
        return super.events(id);
      }
    }
    const hub = new RecordingHub(streaming("ses_hot"), answered("ses_cold"));

    await prepare(hub, [ref("ses_cold"), ref("ses_hot")]);

    // 最后两次对热会话的调用：先 events，再 summary；冷会话只读日志（readEvents），不走同步的 events。
    expect(calls.filter((call) => call.endsWith(":ses_hot")).slice(-2)).toEqual(["events:ses_hot", "summary:ses_hot"]);
    expect(calls).not.toContain("events:ses_cold");
  });

  it("读冷会话的期间，另一个已经定稿的引用又开始运行了：不再拒绝，取样时看到的是新的阶段，只有这一块带“仍在进行”", async () => {
    const cold = answered("ses_a");
    const hot = answered("ses_b", { hot: true });
    const hub = new FakeHub(cold, hot);
    hub.onRead = () => {
      hot.summary = { ...hot.summary, phase: "running" };
    };

    const prepared = await prepare(hub, [ref("ses_a"), ref("ses_b")]);

    expect(prepared.receipts.map((receipt) => [receipt.sessionId, receipt.phase])).toEqual([
      ["ses_a", "done"],
      ["ses_b", "running"],
    ]);
    expect(prepared.prompt.match(/In progress:/g)).toHaveLength(1);
    expect(prepared.prompt.indexOf("In progress:")).toBeGreaterThan(prepared.prompt.indexOf("### Session ses_b"));
  });

  it("几个引用里有的进行中、有的已结束：各按各的阶段写，回执与块一一对应", async () => {
    const hub = new FakeHub(answered("ses_done", {}, "Done answer"), streaming("ses_live", {}, "Live so f"), waiting("ses_wait"));

    const prepared = await prepare(hub, [ref("ses_done"), ref("ses_live"), ref("ses_wait")]);

    expect(prepared.receipts.map((receipt) => [receipt.sessionId, receipt.phase])).toEqual([
      ["ses_done", "done"],
      ["ses_live", "running"],
      ["ses_wait", "queued"],
    ]);
    const blocks = prepared.context.map((item) => (item.kind === "session" ? handedOverText(prepared.prompt, item) : undefined));
    expect(blocks[0]).not.toContain("In progress:");
    expect(blocks[1]).toContain(inProgress("running"));
    expect(blocks[1]).toContain("```text\nLive so f\n```");
    expect(blocks[2]).toContain(inProgress("queued"));
    expect(blocks[2]).toContain("None yet: none of its 1 run wrote any assistant text");
  });
});
