import { describe, expect, it } from "vitest";
import { applyEvent, replay, type SessionState } from "./projection";
import { EventLog } from "./testing";

/** 速度栏要用的两类“到达时刻”记录：输出 token 数最近一次变化的时刻、第一段文字何时以何种方式到达。 */

function stateOf(log: EventLog): SessionState {
  const state = replay(log.events);
  if (!state) throw new Error("missing session state");
  return state;
}

/** 一次已经开始的运行 r1。 */
function startedLog(): EventLog {
  const log = new EventLog("ses_marks");
  log.created();
  log.message("m1", "task", "Go");
  log.run("r1", 1, "m1");
  log.startRun("r1");
  return log;
}

const usage = (log: EventLog, data: { outputTokens?: number; inputTokens?: number }, runId = "r1") =>
  log.push({ kind: "usage.updated", data: { usage: data } }, { runId });

describe("输出 token 数最近一次变化的时刻（runMarks.outputAt）", () => {
  it("记下数值变化的那一刻；同一个数的重复上报、没带输出数的上报都不推进它", () => {
    const log = startedLog();
    const first = usage(log, { outputTokens: 10 });
    usage(log, { outputTokens: 10 });
    usage(log, { inputTokens: 500 });
    expect(stateOf(log).runMarks["r1"]?.outputAt).toBe(first.at);

    const changed = usage(log, { outputTokens: 25 });
    expect(stateOf(log).runMarks["r1"]?.outputAt).toBe(changed.at);
    // 用量本身照旧合并：输入数还在，输出数是最新的。
    expect(stateOf(log).usageByRun["r1"]).toEqual({ inputTokens: 500, outputTokens: 25 });
  });

  it("没有任何输出 token 数的上报，就没有这条记录", () => {
    const log = startedLog();
    usage(log, { inputTokens: 500 });
    expect(stateOf(log).runMarks["r1"]?.outputAt).toBeUndefined();
  });

  it("没带运行标识的用量记到正在进行的那次运行上，与 usageByRun 同一口径", () => {
    const log = startedLog();
    const event = log.push({ kind: "usage.updated", data: { usage: { outputTokens: 7 } } });
    const state = stateOf(log);
    expect(state.usageByRun["r1"]).toEqual({ outputTokens: 7 });
    expect(state.runMarks["r1"]?.outputAt).toBe(event.at);
  });

  it("各次运行各记各的", () => {
    const log = startedLog();
    const first = usage(log, { outputTokens: 10 });
    log.push({ kind: "run.completed", data: { stopReason: "end_turn" } }, { runId: "r1" });
    log.message("m2", "follow_up", "More");
    log.run("r2", 2, "m2", "follow_up");
    log.startRun("r2");
    const second = usage(log, { outputTokens: 4 }, "r2");

    const marks = stateOf(log).runMarks;
    expect(marks["r1"]?.outputAt).toBe(first.at);
    expect(marks["r2"]?.outputAt).toBe(second.at);
  });
});

describe("第一段文字的到达（runMarks.firstText）", () => {
  const delta = (log: EventLog, text: string, itemId = "a1", runId = "r1") =>
    log.push({ kind: "assistant.delta", data: { itemId, text } }, { runId });
  const completed = (log: EventLog, data: { itemId: string; text?: string; phase?: "commentary" | "final" }, runId = "r1") =>
    log.push({ kind: "assistant.completed", data }, { runId });

  it("增量到达的是流式首字：记第一个增量的时刻；后面的增量与收尾都不改它", () => {
    const log = startedLog();
    const first = delta(log, "Hel");
    delta(log, "lo");
    completed(log, { itemId: "a1", phase: "final" });
    expect(stateOf(log).runMarks["r1"]?.firstText).toEqual({ at: first.at, streamed: true });
  });

  it("空白的增量不算首字：记第一个有内容的增量", () => {
    const log = startedLog();
    delta(log, "\n");
    const real = delta(log, "Hi");
    expect(stateOf(log).runMarks["r1"]?.firstText).toEqual({ at: real.at, streamed: true });
  });

  it("只有 assistant.completed 带着全文、没有增量的，是一次性给出，不是流式首字", () => {
    const log = startedLog();
    const whole = completed(log, { itemId: "a1", text: "All at once", phase: "final" });
    expect(stateOf(log).runMarks["r1"]?.firstText).toEqual({ at: whole.at, streamed: false });
  });

  it("一次性给出的文字之后又来一条只改阶段的 completed（执行端收尾时的补发），仍是一次性给出，时刻不变", () => {
    const log = startedLog();
    const whole = completed(log, { itemId: "a1", text: "All at once" });
    completed(log, { itemId: "a1", phase: "final" });
    expect(stateOf(log).runMarks["r1"]?.firstText).toEqual({ at: whole.at, streamed: false });
  });

  it("没有文字的 completed（只改阶段、条目还不存在）不算首字；之后真正的增量才算", () => {
    const log = startedLog();
    completed(log, { itemId: "a1", phase: "final" });
    completed(log, { itemId: "a2", text: "   " });
    expect(stateOf(log).runMarks["r1"]?.firstText).toBeUndefined();
    const real = delta(log, "Now", "a3");
    expect(stateOf(log).runMarks["r1"]?.firstText).toEqual({ at: real.at, streamed: true });
  });

  it("没有运行标识的文字不归到任何一次运行", () => {
    const log = new EventLog("ses_marks");
    log.created();
    log.push({ kind: "assistant.delta", data: { itemId: "a1", text: "no run behind this" } });
    expect(stateOf(log).runMarks).toEqual({});
  });

  it("每次运行各记各的，条目编号重复也不串", () => {
    const log = startedLog();
    const first = delta(log, "one");
    log.push({ kind: "run.completed", data: { stopReason: "end_turn" } }, { runId: "r1" });
    log.message("m2", "follow_up", "More");
    log.run("r2", 2, "m2", "follow_up");
    log.startRun("r2");
    const second = completed(log, { itemId: "a1", text: "two" }, "r2");

    const marks = stateOf(log).runMarks;
    expect(marks["r1"]?.firstText).toEqual({ at: first.at, streamed: true });
    expect(marks["r2"]?.firstText).toEqual({ at: second.at, streamed: false });
  });

  it("缺少 runMarks 的外部状态在增量应用事件时自动补齐，不抛异常", () => {
    const log = startedLog();
    const state = stateOf(log);
    delete (state as { runMarks?: unknown }).runMarks;
    const deltaEvt = log.push({ kind: "assistant.delta", data: { itemId: "a1", text: "ok" } }, { runId: "r1" });
    const usageEvt = usage(log, { outputTokens: 12 });
    applyEvent(state, deltaEvt);
    applyEvent(state, usageEvt);
    expect(state.runMarks["r1"]).toEqual({
      firstText: { at: deltaEvt.at, streamed: true },
      outputAt: usageEvt.at,
    });
  });
});
