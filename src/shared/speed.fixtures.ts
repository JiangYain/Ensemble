/**
 * 仅供测试使用：速度栏的两份测试（src/web/lib/speed.test.ts、src/web/components/SpeedSection.test.tsx）共用的夹具——
 * 用事件日志搭出“运行在哪个时刻开始、哪个时刻出现了什么”。这里没有 describe / it，也没有 vi.mock。
 *
 * 放在 shared 而不是 web：网页的词典检查（src/web/lib/i18n.test.ts）会把 src/web 里非测试源码中的 "命名空间.键" 字面量当作词典键核对，
 * 而事件的种类（"usage.updated"、"tool.updated"、"run.started"…）恰好与词典的命名空间同名，放在 web 下会被误当成缺失的词典键。
 *
 * 约定：所有时刻都是“距时钟起点多少毫秒”（见 `place`）；运行通常在 1000ms 开始，数字好心算。
 */

import type { EnsembleEvent, EventPayload } from "./events";
import { replay, type SessionState } from "./projection";
import type { QuestionPrompt } from "./questions";
import { EventLog, USER } from "./testing";

/** 与 EventLog 的默认起点一致。 */
const BASE = Date.parse("2026-01-01T00:00:00.000Z");
export const iso = (ms: number): string => new Date(BASE + ms).toISOString();

/** 把事件放在“距时钟起点 ms 毫秒”的时刻；时钟只往前走，所以每次都要比上一件事晚（或同刻）。 */
export function place(log: EventLog, ms: number, payload: EventPayload, runId?: string): EnsembleEvent {
  return log.push(payload, { ...(runId ? { runId } : {}), advance: BASE + ms - Date.parse(log.now()) });
}

export function newLog(): EventLog {
  const log = new EventLog("ses_speed");
  log.created();
  return log;
}

/** 任务消息 → 排队 → 在 startMs 开始。 */
export function begin(log: EventLog, runId: string, index: number, startMs: number): void {
  const trigger = index === 1 ? "task" : "follow_up";
  log.message(`m_${runId}`, trigger, "Go");
  log.run(runId, index, `m_${runId}`, trigger);
  place(log, startMs, { kind: "run.started", data: {} }, runId);
}

export const finish = (log: EventLog, runId: string, ms: number): EnsembleEvent =>
  place(log, ms, { kind: "run.completed", data: { stopReason: "end_turn" } }, runId);

export const tokens = (
  log: EventLog,
  ms: number,
  outputTokens: number,
  extra: { reasoningTokens?: number; inputTokens?: number } = {},
  runId = "r1",
): EnsembleEvent => place(log, ms, { kind: "usage.updated", data: { usage: { outputTokens, ...extra } } }, runId);

/** 条目号带上运行号：每次运行各有各的条目，不会把后一次运行的文字并进前一次的条目里。 */
export const text = (log: EventLog, ms: number, chunk: string, runId = "r1"): EnsembleEvent =>
  place(log, ms, { kind: "assistant.delta", data: { itemId: `a_${runId}`, text: chunk } }, runId);

export const think = (log: EventLog, ms: number, runId = "r1"): EnsembleEvent =>
  place(log, ms, { kind: "reasoning.delta", data: { itemId: `t_${runId}`, text: "hmm" } }, runId);

export const toolStart = (log: EventLog, ms: number, callId: string, runId = "r1"): EnsembleEvent =>
  place(log, ms, { kind: "tool.updated", data: { callId, status: "running", name: "shell", category: "shell", title: callId, startedAt: iso(ms) } }, runId);

export const toolEnd = (log: EventLog, ms: number, callId: string, runId = "r1"): EnsembleEvent =>
  place(log, ms, { kind: "tool.updated", data: { callId, status: "completed", endedAt: iso(ms) } }, runId);

const PROMPT: QuestionPrompt = { key: "k1", text: "Which one?", multiple: false, custom: true };

export const ask = (log: EventLog, ms: number, id: string, runId = "r1"): EnsembleEvent =>
  place(log, ms, { kind: "question.asked", data: { question: { id, prompts: [PROMPT] } } }, runId);

export const answer = (log: EventLog, ms: number, id: string, runId = "r1"): EnsembleEvent =>
  place(log, ms, { kind: "question.resolved", data: { questionId: id, outcome: "answered", by: USER, answers: [["A"]] } }, runId);

export function stateOf(log: EventLog): SessionState {
  const state = replay(log.events);
  if (!state) throw new Error("missing session state");
  return state;
}
