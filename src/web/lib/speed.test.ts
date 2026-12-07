import { describe, expect, it } from "vitest";
import { answer, ask, begin, finish, iso, newLog, place, stateOf, text, think, tokens, toolEnd, toolStart } from "@shared/speed.fixtures";
import type { EventLog } from "@shared/testing";
import { MIN_ACTIVE_MS, overallRate, rateText, runSpeeds, type RunSpeed } from "./speed";

/**
 * 速度栏的口径：时间都由事件日志里的时刻算出，所以每个数都能用手算对上。
 * 约定：所有时刻都是“距时钟起点多少毫秒”（见 src/shared/speed.fixtures.ts 的 place），运行 r1 在 1000ms 开始，数字好心算。
 */

function only(log: EventLog): RunSpeed {
  const [speed] = runSpeeds(stateOf(log));
  if (!speed) throw new Error("no run has started");
  return speed;
}

describe("首次响应与首字", () => {
  it("从运行开始算：推理先出现算首次响应，第一个文字增量到达算首字", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    think(log, 1400);
    text(log, 1900, "Hel");
    text(log, 3000, "lo");
    tokens(log, 10_900, 400);
    finish(log, "r1", 11_000);

    const speed = only(log);
    expect(speed.first).toEqual({ ms: 400, kind: "reasoning" });
    expect(speed.text).toEqual({ ms: 900, streamed: true });
    expect(speed.live).toBe(false);
  });

  it("工具调用在前时：首次响应是工具出现的那一刻；首字包含这些工具，并把次数、占用的时间、最后一步到首字的间隔拆开给出", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    toolStart(log, 1200, "c1");
    toolEnd(log, 3200, "c1");
    toolStart(log, 3300, "c2");
    toolEnd(log, 4300, "c2");
    text(log, 5000, "Done");
    tokens(log, 9000, 200);
    finish(log, "r1", 9000);

    const speed = only(log);
    expect(speed.first).toEqual({ ms: 200, kind: "tool" });
    // 运行开始后 4000ms 才出现第一个文字增量；其中 c1（2000ms）与 c2（1000ms）共 3000ms 是工具，最后一个工具 4300 结束，到首字 700ms。
    expect(speed.text).toEqual({ ms: 4000, streamed: true, before: { tools: 2, waits: 0, ms: 3000, sinceMs: 700 } });
  });

  it("等待回答也算首字之前的步骤；提问本身算首次响应", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    ask(log, 2000, "q1");
    answer(log, 5000, "q1");
    text(log, 5600, "ok");
    finish(log, "r1", 6000);

    const speed = only(log);
    expect(speed.first).toEqual({ ms: 1000, kind: "question" });
    expect(speed.text?.before).toEqual({ tools: 0, waits: 1, ms: 3000, sinceMs: 600 });
  });

  it("一次性给出的全文不是首字：只有“全文出现”的时间，streamed 为 false；执行端收尾补发的 completed 不会把它改成流式", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    place(log, 4000, { kind: "assistant.completed", data: { itemId: "a1", text: "All at once", phase: "final" } }, "r1");
    place(log, 5000, { kind: "assistant.completed", data: { itemId: "a1", phase: "final" } }, "r1");
    finish(log, "r1", 5100);

    const speed = only(log);
    expect(speed.text).toEqual({ ms: 3000, streamed: false });
    expect(speed.first).toEqual({ ms: 3000, kind: "assistant" });
  });

  it("什么都还没出现时没有首次响应也没有首字，也不去猜", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    const speed = only(log);
    expect(speed.first).toBeUndefined();
    expect(speed.text).toBeUndefined();
    expect(speed.live).toBe(true);
  });

  it("只有推理、没有文字：有首次响应，没有首字", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    think(log, 1300);
    finish(log, "r1", 2000);
    const speed = only(log);
    expect(speed.first).toEqual({ ms: 300, kind: "reasoning" });
    expect(speed.text).toBeUndefined();
  });

  it("排队与启动单独给出（queuedAt → startedAt），不计入首次响应", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    think(log, 1300);
    const state = stateOf(log);
    const run = state.runs[0]!;
    const speed = runSpeeds(state)[0]!;
    expect(speed.queuedMs).toBe(Date.parse(run.startedAt!) - Date.parse(run.queuedAt));
    expect(speed.queuedMs).toBeGreaterThan(0);
    expect(speed.first?.ms).toBe(300);
  });

  it("条目只按自己的 runId 归属：没有 runId 的工具不会被算进任何一次运行（既不是首次响应，也不会被扣除）", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    place(log, 2000, { kind: "tool.updated", data: { callId: "x", status: "running", name: "shell", category: "shell", title: "x", startedAt: iso(2000) } });
    place(log, 4000, { kind: "tool.updated", data: { callId: "x", status: "completed", endedAt: iso(4000) } });
    tokens(log, 5900, 100);
    finish(log, "r1", 6000);

    const speed = only(log);
    expect(speed.first).toBeUndefined();
    expect(speed.rate).toMatchObject({ excludedMs: 0, tools: 0, activeMs: 5000, perSec: 20 });
  });

  it("纯空白增量建出助手条目后，首次响应与首字一致取真正的首个非空文字时刻，不被空白提前", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    text(log, 1200, "   ");
    text(log, 1800, "Hi");
    finish(log, "r1", 3000);

    const speed = only(log);
    expect(speed.first).toEqual({ ms: 800, kind: "assistant" });
    expect(speed.text).toEqual({ ms: 800, streamed: true });
  });

  it("兼容外部缺少 runMarks 的状态对象，以及时间线里未带 runId 的旧文字标记", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    place(log, 2000, { kind: "assistant.completed", data: { itemId: "legacy", text: "old reply" } });
    finish(log, "r1", 4000);

    const state = stateOf(log);
    expect(runSpeeds(state)[0]).toMatchObject({ unattributedText: true, gap: "unreported" });

    const stripped = { ...state, runMarks: undefined as unknown as typeof state.runMarks };
    expect(() => runSpeeds(stripped)).not.toThrow();
    expect(runSpeeds(stripped)[0]?.gap).toBe("unreported");
  });
});

describe("输出速率", () => {
  it("输出 token 数 ÷ 有效时长；没有扣除任何东西时，整轮平均就是它本身，不单列", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    text(log, 1900, "Hello");
    tokens(log, 10_900, 400, { reasoningTokens: 100 });
    finish(log, "r1", 11_000);

    const rate = only(log).rate!;
    expect(rate).toMatchObject({ perSec: 40, outputTokens: 400, reasoningTokens: 100, spanMs: 10_000, excludedMs: 0, activeMs: 10_000, tools: 0, waits: 0, unbounded: 0 });
    expect(rate.wholeRunPerSec).toBeUndefined();
    expect(rate.asOf).toBeUndefined();
    expect(only(log).gap).toBeUndefined();
  });

  it("扣除工具调用的时间，整轮平均（不扣除）另外给出", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    toolStart(log, 1200, "c1");
    toolEnd(log, 3200, "c1");
    toolStart(log, 3300, "c2");
    toolEnd(log, 4300, "c2");
    text(log, 5000, "Done");
    tokens(log, 9000, 200);
    finish(log, "r1", 9000);

    // 区间 1000→9000 共 8000ms，工具占 2000 + 1000 = 3000ms，有效 5000ms：200 ÷ 5s = 40；整轮平均 200 ÷ 8s = 25。
    expect(only(log).rate).toMatchObject({ perSec: 40, wholeRunPerSec: 25, spanMs: 8000, excludedMs: 3000, activeMs: 5000, tools: 2, waits: 0, unbounded: 0 });
  });

  it("并行的工具与等待回答重叠的部分只扣一次", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    toolStart(log, 2000, "c1");
    toolStart(log, 4000, "c2");
    toolEnd(log, 6000, "c1");
    toolEnd(log, 7000, "c2");
    ask(log, 8000, "q1");
    answer(log, 9000, "q1");
    text(log, 9500, "ok");
    tokens(log, 12_900, 600);
    finish(log, "r1", 13_000);

    // 工具 2000→7000 并起来是 5000ms（不是 4000 + 3000），提问等了 1000ms：共扣 6000ms，12000 − 6000 = 6000ms 有效。
    expect(only(log).rate).toMatchObject({ perSec: 100, wholeRunPerSec: 50, spanMs: 12_000, excludedMs: 6000, activeMs: 6000, tools: 2, waits: 1, unbounded: 0 });
    // 首字（9500）之前的步骤同样按并集算：工具 5000ms + 等待 1000ms；最后结束的是 9000 的回答，到首字 500ms。
    expect(only(log).text).toEqual({ ms: 8500, streamed: true, before: { tools: 2, waits: 1, ms: 6000, sinceMs: 500 } });
  });

  it("运行结束时仍没有上报结束的工具（unfinished）只计数、不扣除：不编造它占了多久", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    toolStart(log, 2000, "c1");
    tokens(log, 5800, 100);
    finish(log, "r1", 6000);

    const speed = only(log);
    expect(speed.rate).toMatchObject({ perSec: 20, excludedMs: 0, activeMs: 5000, tools: 1, unbounded: 1 });
    expect(speed.rate?.wholeRunPerSec).toBeUndefined();
  });

  it("进行中的运行只算到最近一次输出 token 数发生变化的那次上报；数值不变的重复上报不推进终点", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    tokens(log, 5000, 120);
    tokens(log, 7000, 120);
    text(log, 9000, "x");

    const early = only(log);
    expect(early.live).toBe(true);
    expect(early.rate).toMatchObject({ perSec: 30, spanMs: 4000, activeMs: 4000, asOf: iso(5000) });

    tokens(log, 9500, 240);
    const later = only(log).rate!;
    expect(later.asOf).toBe(iso(9500));
    expect(later.spanMs).toBe(8500);
    expect(later.perSec).toBeCloseTo(240_000 / 8500, 6);
  });

  it("进行中、仍在运行的工具算到上报的那一刻为止", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    toolStart(log, 3000, "c1");
    tokens(log, 5000, 120);

    // 区间 1000→5000 共 4000ms；c1 从 3000 开始还没结束，到 5000 占 2000ms；有效 2000ms：120 ÷ 2s = 60。
    expect(only(log).rate).toMatchObject({ perSec: 60, excludedMs: 2000, activeMs: 2000, tools: 1, unbounded: 0, asOf: iso(5000) });
  });

  it("没有上报输出 token：已结束写“没上报”，进行中写“等待上报”，都不填速率", () => {
    const ended = newLog();
    begin(ended, "r1", 1, 1000);
    text(ended, 2000, "hi");
    place(ended, 3000, { kind: "usage.updated", data: { usage: { inputTokens: 500, contextTokens: 900 } } }, "r1");
    finish(ended, "r1", 4000);
    expect(only(ended)).toMatchObject({ gap: "unreported", live: false });
    expect(only(ended).rate).toBeUndefined();

    const running = newLog();
    begin(running, "r1", 1, 1000);
    expect(only(running)).toMatchObject({ gap: "waiting", live: true });
    expect(only(running).rate).toBeUndefined();
  });

  it("上报的输出 token 是 0：进行中视为等待首次正数上报，已结束说明上报为 0，都不写成 0 tok/s", () => {
    const liveZero = newLog();
    begin(liveZero, "r1", 1, 1000);
    tokens(liveZero, 3000, 0);
    expect(only(liveZero)).toMatchObject({ gap: "waiting", live: true });
    expect(only(liveZero).rate).toBeUndefined();

    const log = newLog();
    begin(log, "r1", 1, 1000);
    tokens(log, 5000, 0);
    finish(log, "r1", 6000);
    expect(only(log)).toMatchObject({ gap: "zero" });
    expect(only(log).rate).toBeUndefined();
  });

  it("未收到回答而随运行收尾过期的提问：若执行端在提问后已继续产出，等待只算到恢复活动那一刻，不把后续产出尾巴全扣掉", () => {
    const resumed = newLog();
    begin(resumed, "r1", 1, 1000);
    ask(resumed, 2000, "q1");
    text(resumed, 3000, "Moved on");
    tokens(resumed, 7000, 90);
    finish(resumed, "r1", 7000);
    // 区间 1000→7000 共 6000ms；q1 在 2000 提出、3000 已出现文字，等待只扣 1000ms，有效 5000ms：90 ÷ 5s = 18 tok/s（不会被放大成 90 tok/s）。
    expect(only(resumed).rate).toMatchObject({ spanMs: 6000, excludedMs: 1000, activeMs: 5000, perSec: 18, waits: 1 });

    // 若提问后确实没有任何后续活动、直到用户取消，则整段阻塞等待照常扣除。
    const blocked = newLog();
    begin(blocked, "r1", 1, 1000);
    text(blocked, 1500, "Before asking");
    tokens(blocked, 5000, 200);
    ask(blocked, 5000, "q2");
    place(blocked, 65_000, { kind: "run.cancelled", data: {} }, "r1");
    expect(only(blocked).rate).toMatchObject({ spanMs: 64_000, excludedMs: 60_000, activeMs: 4000, perSec: 50, waits: 1 });
  });

  it("有效时长短于 MIN_ACTIVE_MS：不给速率；刚好够就给", () => {
    const tooShort = newLog();
    begin(tooShort, "r1", 1, 1000);
    tokens(tooShort, 1000 + MIN_ACTIVE_MS - 1, 5);
    finish(tooShort, "r1", 1000 + MIN_ACTIVE_MS - 1);
    expect(only(tooShort)).toMatchObject({ gap: "short" });

    const enough = newLog();
    begin(enough, "r1", 1, 1000);
    tokens(enough, 1000 + MIN_ACTIVE_MS, 5);
    finish(enough, "r1", 1000 + MIN_ACTIVE_MS);
    expect(only(enough).rate).toMatchObject({ perSec: 50, activeMs: MIN_ACTIVE_MS });
  });

  it("工具几乎占满整个区间、剩下的有效时长不足 MIN_ACTIVE_MS：不给速率，而不是拿一个极小的分母除出巨大的数", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    toolStart(log, 1000, "c1");
    toolEnd(log, 1950, "c1");
    tokens(log, 2000, 300);
    finish(log, "r1", 2000);
    expect(only(log)).toMatchObject({ gap: "short" });
    expect(only(log).rate).toBeUndefined();
  });
});

describe("多次运行", () => {
  /** r1：1000→11000，400 token（40 tok/s）；r2：31000→41000，300 token（30 tok/s）；两次之间空闲了 20 秒。 */
  function twoRuns(): EventLog {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    text(log, 1500, "a");
    tokens(log, 10_900, 400);
    finish(log, "r1", 11_000);
    begin(log, "r2", 2, 31_000);
    text(log, 31_300, "b", "r2");
    tokens(log, 40_900, 300, {}, "r2");
    finish(log, "r2", 41_000);
    return log;
  }

  it("逐次计算，按运行序号排列；每次的区间只含它自己，两次之间的空闲不在其中", () => {
    const speeds = runSpeeds(stateOf(twoRuns()));
    expect(speeds.map((speed) => speed.run.index)).toEqual([1, 2]);
    expect(speeds.map((speed) => speed.rate?.perSec)).toEqual([40, 30]);
    expect(speeds.map((speed) => speed.rate?.spanMs)).toEqual([10_000, 10_000]);
    // 第二次运行的排队与启动是从它排队算到它开始，覆盖了两次之间的空闲，但不进任何读数。
    expect(speeds[1]!.queuedMs).toBeGreaterThan(19_000);
    expect(speeds[1]!.first?.ms).toBe(300);
  });

  it("整体 = 各次输出 token 之和 ÷ 各次有效时长之和（不含空闲）", () => {
    const overall = overallRate(runSpeeds(stateOf(twoRuns())));
    expect(overall).toEqual({ perSec: 35, outputTokens: 700, activeMs: 20_000, runs: 2 });
  });

  it("进行中的运行不合进整体；不足两次已结束的运行时没有整体", () => {
    const log = twoRuns();
    begin(log, "r3", 3, 61_000);
    tokens(log, 65_000, 100, {}, "r3");
    const speeds = runSpeeds(stateOf(log));
    expect(speeds[2]).toMatchObject({ live: true, rate: { perSec: 25, asOf: iso(65_000) } });
    expect(overallRate(speeds)).toEqual({ perSec: 35, outputTokens: 700, activeMs: 20_000, runs: 2 });

    const single = newLog();
    begin(single, "r1", 1, 1000);
    tokens(single, 5000, 100);
    finish(single, "r1", 6000);
    begin(single, "r2", 2, 16_000);
    tokens(single, 18_000, 50, {}, "r2");
    expect(overallRate(runSpeeds(stateOf(single)))).toBeUndefined();
  });

  it("还在排队、没有开始时刻的运行不在读数里", () => {
    const log = newLog();
    log.message("m_r1", "task", "Go");
    log.run("r1", 1, "m_r1", "task");
    expect(runSpeeds(stateOf(log))).toEqual([]);
  });
});

describe("速率的显示文字", () => {
  it("不足 0.1 写“<0.1”，10 以下留一位小数，以上取整，千以上用 k", () => {
    expect(rateText(0.04)).toBe("<0.1");
    expect(rateText(0.05)).toBe("0.1");
    expect(rateText(3.14159)).toBe("3.1");
    expect(rateText(9.94)).toBe("9.9");
    expect(rateText(9.96)).toBe("10");
    expect(rateText(42.4)).toBe("42");
    expect(rateText(999.6)).toBe("1.0k");
    expect(rateText(12_345)).toBe("12k");
  });

  it("不可用的数返回空串，不写成 0 或 NaN", () => {
    expect(rateText(Number.NaN)).toBe("");
    expect(rateText(Number.POSITIVE_INFINITY)).toBe("");
    expect(rateText(-1)).toBe("");
  });
});
