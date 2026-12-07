/**
 * 速度栏（聚焦页右栏）的口径：每次运行的“首次响应”“首字”和“输出速率”，全部由事件投影里已有的真实记录算出。
 *
 * 只认真实上报的东西：
 * - 条目出现的时刻（`at`）、工具的起止（`startedAt` / `endedAt`）、提问的起止（提出的时刻与结局的时刻）、执行端上报的输出 token 数。
 *   不按文字长度估算 token；执行端没有上报就说没有上报，不写 0 tok/s（与费用“未上报”同一道理）。
 * - 起点是运行开始（`run.startedAt`）。排队与启动（`queuedAt` → `startedAt`）单独给出，不混进模型的响应时间。
 * - 条目属于哪次运行，只看它自带的 `runId`；没有 `runId` 的不归到任何一次运行（与进度、报告同一口径），不按时间窗口去猜。
 * - 各执行端标记“运行开始”的时间点并不相同（有的要等第一条输出到达才标记），所以首次响应在执行端之间不可直接比较；界面的提示里写明这一点。
 *
 * 三个读数：
 * - 首次响应：运行开始 → 第一个推理、文字、工具调用或提问出现。
 * - 首字：运行开始 → 第一段非空助手文字的第一个增量到达。执行端一次给出全文（`assistant.completed`、没有增量）的，
 *   到达的是“全文”而不是“首字”，所以不算首字（`streamed: false`），界面只说明“全文一次给出”。
 *   工具调用之后才出现的文字，首字时间自然包含那些工具；`before` 把它们拆出来（次数、占用时间、最后一步结束到首字的间隔），不替用户扣掉。
 * - 输出速率：执行端上报的输出 token 数 ÷ 有效时长。有效时长 = 计时区间 − 其中的工具调用与等待回答（重叠只算一次）。
 *   计时区间是运行开始到运行结束；运行还没结束，就到最近一次输出 token 数发生变化的那次上报（`RunMarks.outputAt`），
 *   这样分子分母截止在同一时刻，不会拿旧数字去除新的时间。没有扣除任何东西时，整轮平均就是它本身，不再单列。
 *   有效时长仍含第一个 token 之前的等待与网络往返，所以这不是纯解码速度；界面的提示里写明这一点。
 *
 * 算不出速率时不填数，给出原因（`RateGap`）：没上报、等第一次上报、上报为 0、有效时长短到不可信。
 * 多次运行逐次计算，运行之间的空闲不在任何一次的区间里；`overallRate` 把已结束的几次合起来（各次有效时长相加，不含空闲）。
 */

import { formatCount } from "@shared/format";
import type { SessionState } from "@shared/projection";
import type { RunId, Run, TimelineItem, Usage } from "@shared/types";

/** 有效时长短于这个值（毫秒）就不算速率：零点几秒里的几个 token 除出来是噪声，时钟的一点误差就能把它变成任意大的数。 */
export const MIN_ACTIVE_MS = 100;

export type FirstKind = "reasoning" | "assistant" | "tool" | "question";

/** 算不出速率的原因；有速率时没有原因。 */
export type RateGap =
  /** 运行已结束（或停了），执行端没有上报输出 token 数。 */
  | "unreported"
  /** 运行还在进行，还没有收到输出 token 数的上报。 */
  | "waiting"
  /** 上报的输出 token 数是 0。 */
  | "zero"
  /** 有效时长短于 `MIN_ACTIVE_MS`（或终点早于起点），除出来的数不可信。 */
  | "short";

export interface TextTiming {
  /** 运行开始 → 第一段非空助手文字出现（毫秒）。 */
  ms: number;
  /** true：第一个增量到达，这是“首字”；false：执行端一次给出全文，这个时间只是“全文出现”，不是首字。 */
  streamed: boolean;
  /** 流式首字之前已经发生的工具调用与等待回答；之前什么都没有就没有这一项。 */
  before?: {
    /** 在首字之前开始的工具调用数（含没有上报结束时间的）。 */
    tools: number;
    /** 在首字之前提出的提问数（等待回答）。 */
    waits: number;
    /** 其中没有上报结束时间、没法算进占用时长的工具数（⊂ tools）；全部都有结束时间时省略。 */
    unbounded?: number;
    /** 这些调用与等待在“运行开始 → 首字”里占的时间（重叠只算一次；没有上报结束时间的不算）。 */
    ms: number;
    /** 最后一个在首字之前结束的步骤，到首字的间隔；没有步骤在首字前结束就没有这一项。 */
    sinceMs?: number;
  };
}

export interface RateInfo {
  /** 输出 token 数 ÷ 有效时长（每秒）。 */
  perSec: number;
  /** 执行端上报的输出 token 数（含推理）。 */
  outputTokens: number;
  /** 其中推理的 token 数（执行端上报了才有）。 */
  reasoningTokens?: number;
  /** 有效时长（毫秒）= spanMs − excludedMs。 */
  activeMs: number;
  /** 计时区间的总长（毫秒）：运行开始到运行结束，或到最近一次输出 token 数的上报。 */
  spanMs: number;
  /** 从中扣掉的工具调用与等待回答的时间（毫秒，重叠只算一次）。 */
  excludedMs: number;
  /** 区间内开始的工具调用数（含没有上报结束时间的）。 */
  tools: number;
  /** 区间内提出的提问数。 */
  waits: number;
  /** 其中没有上报结束时间、没法扣除的工具数（⊂ tools）。 */
  unbounded: number;
  /** 整轮平均（不扣除任何东西）；没有扣除任何时间时与 perSec 相同，不单列。 */
  wholeRunPerSec?: number;
  /** 终点不是运行结束（还在进行，或没收到结束事件）时：数字截至的那次上报的时刻。 */
  asOf?: string;
}

export interface RunSpeed {
  run: Run;
  /** 会话正在运行、且这就是正在进行的那次运行。 */
  live: boolean;
  /** 排队与启动（`queuedAt` → `startedAt`）用的毫秒数，不计入任何读数。 */
  queuedMs?: number;
  first?: { ms: number; kind: FirstKind };
  text?: TextTiming;
  /** 本次运行没有归属到文字，但时间线里有未带 `runId` 的旧助手文字。 */
  unattributedText?: true;
  /** 与 `gap` 恰有一个。 */
  rate?: RateInfo;
  gap?: RateGap;
}

export interface OverallRate {
  perSec: number;
  outputTokens: number;
  /** 各次有效时长之和（运行之间的空闲不在其中）。 */
  activeMs: number;
  /** 合起来的运行数。 */
  runs: number;
}

// ───────────────────────── 时间与区间 ─────────────────────────

type Span = readonly [start: number, end: number];

function parse(iso: string | undefined): number | undefined {
  if (iso === undefined) return undefined;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : undefined;
}

/** 夹进 [lo, hi]；夹完没有长度的返回 undefined。 */
function clip(span: Span, lo: number, hi: number): Span | undefined {
  const start = Math.max(span[0], lo);
  const end = Math.min(span[1], hi);
  return end > start ? [start, end] : undefined;
}

/** 一组区间的并集总长（重叠只算一次）。 */
function unionLength(spans: readonly Span[]): number {
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  let total = 0;
  let from = Number.NaN;
  let to = Number.NaN;
  for (const [start, end] of sorted) {
    if (Number.isNaN(to) || start > to) {
      if (!Number.isNaN(to)) total += to - from;
      from = start;
      to = end;
    } else if (end > to) {
      to = end;
    }
  }
  return Number.isNaN(to) ? total : total + (to - from);
}

interface Steps {
  tools: number;
  waits: number;
  /** 没有上报结束时间、没法确定占了多久的工具（unfinished，或结束时间读不出来）。 */
  unbounded: number;
  /** 夹进窗口、有长度的区间。 */
  spans: Span[];
  /** 窗口内真实结束过的步骤里最晚的那个结束时刻（还在运行、拿窗口终点顶替的不算）。 */
  lastEnd?: number;
}

/**
 * 某时刻之后该运行第一次出现后续活动（推理、非空文字或新的工具调用）的时刻。
 * 提问若没有收到回答就在运行收尾时过期（`run_ended` 等），`outcome.at` 只是收尾时刻；一旦那之前模型或工具已经继续工作，
 * 说明执行端早已不再等这个回答，不能把后续产出阶段也当成“等待回答”扣掉。
 */
function firstActivityAfter(items: readonly TimelineItem[], after: number, firstTextAt?: number): number | undefined {
  let earliest = firstTextAt !== undefined && firstTextAt > after ? firstTextAt : undefined;
  const consider = (at: number | undefined): void => {
    if (at !== undefined && at > after && (earliest === undefined || at < earliest)) earliest = at;
  };
  for (const item of items) {
    if (item.type === "reasoning") consider(parse(item.at));
    else if (item.type === "assistant" && item.text.trim() !== "") consider(parse(item.at));
    else if (item.type === "tool") consider(parse(item.startedAt) ?? parse(item.at));
  }
  return earliest;
}

/**
 * 窗口 [lo, hi] 里的工具调用与等待回答（提问）。开始得比 `hi` 还晚的不相干。
 * 工具：有结束时间就用；还在运行就算到 `hi`；没有上报结束的（unfinished）没有可信的终点，记入 `unbounded`，不扣。
 * 提问：已回答、不回答或时限到期的算到回复时刻（若执行端更早就恢复活动则截到恢复时刻）；
 * 未回答而随运行收尾过期的，只在确无后续活动时算到过期时刻，有后续活动就截到执行端恢复活动的那一刻。
 */
function stepsIn(items: readonly TimelineItem[], lo: number, hi: number, firstTextAt?: number): Steps {
  const steps: Steps = { tools: 0, waits: 0, unbounded: 0, spans: [] };
  const settle = (from: number, realEnd: number | undefined, running: boolean): boolean => {
    const to = realEnd ?? (running ? hi : undefined);
    if (to === undefined) return false;
    const span = clip([from, to], lo, hi);
    if (span) steps.spans.push(span);
    if (realEnd !== undefined && realEnd >= lo && realEnd <= hi) steps.lastEnd = Math.max(steps.lastEnd ?? realEnd, realEnd);
    return true;
  };
  for (const item of items) {
    if (item.type === "tool") {
      const from = parse(item.startedAt);
      if (from === undefined || from >= hi) continue;
      steps.tools += 1;
      if (!settle(from, parse(item.endedAt), item.status === "running")) steps.unbounded += 1;
    } else if (item.type === "question") {
      const from = parse(item.at);
      if (from === undefined || from >= hi) continue;
      steps.waits += 1;
      const resumed = firstActivityAfter(items, from, firstTextAt);
      const outcomeAt = parse(item.outcome?.at);
      const answeredOrTimedOut =
        item.status === "answered" || item.status === "declined" || item.outcome?.reason === "timeout";
      if (item.status === "open") {
        settle(from, resumed, resumed === undefined);
      } else if (answeredOrTimedOut) {
        const end = outcomeAt !== undefined && resumed !== undefined ? Math.min(outcomeAt, resumed) : (outcomeAt ?? resumed);
        settle(from, end, false);
      } else {
        settle(from, resumed ?? outcomeAt, false);
      }
    }
  }
  return steps;
}

// ───────────────────────── 三个读数 ─────────────────────────

interface Candidate {
  at: number;
  kind: FirstKind;
}

/** 第一个推理、文字（非空）、工具调用或提问出现的时刻。 */
function firstResponse(items: readonly TimelineItem[], text: { at: string } | undefined, start: number): RunSpeed["first"] {
  const candidates: Candidate[] = [];
  const textAt = parse(text?.at);
  if (textAt !== undefined) candidates.push({ at: textAt, kind: "assistant" });
  for (const item of items) {
    const at = parse(item.at);
    if (at === undefined) continue;
    if (item.type === "assistant") {
      // 有 runMarks.firstText 时以它为准：纯空白的首个增量会建出条目，但还不是真正的文字。
      if (textAt === undefined && item.text.trim() !== "") candidates.push({ at, kind: "assistant" });
    } else if (item.type === "reasoning" || item.type === "tool" || item.type === "question") {
      candidates.push({ at, kind: item.type });
    }
  }
  let best: Candidate | undefined;
  for (const candidate of candidates) if (best === undefined || candidate.at < best.at) best = candidate;
  return best ? { ms: Math.max(0, best.at - start), kind: best.kind } : undefined;
}

function textTiming(mark: { at: string; streamed: boolean }, items: readonly TimelineItem[], start: number): TextTiming | undefined {
  const at = parse(mark.at);
  if (at === undefined) return undefined;
  const timing: TextTiming = { ms: Math.max(0, at - start), streamed: mark.streamed };
  // 一次给出的全文不是首字，不去拆它之前发生了什么。
  if (!mark.streamed) return timing;
  const steps = stepsIn(items, start, at, at);
  if (steps.tools + steps.waits > 0) {
    timing.before = {
      tools: steps.tools,
      waits: steps.waits,
      ...(steps.unbounded > 0 ? { unbounded: steps.unbounded } : {}),
      ms: unionLength(steps.spans),
      ...(steps.lastEnd !== undefined ? { sinceMs: Math.max(0, at - steps.lastEnd) } : {}),
    };
  }
  return timing;
}

type RateOutcome = { rate: RateInfo } | { gap: RateGap };

function rateOf(
  usage: Usage | undefined,
  items: readonly TimelineItem[],
  start: number,
  end: number | undefined,
  live: boolean,
  outputAt: string | undefined,
  firstTextAt: number | undefined,
): RateOutcome {
  if (usage === undefined) return { gap: live ? "waiting" : "unreported" };
  const tokens = usage.outputTokens;
  if (tokens === undefined || !Number.isFinite(tokens)) return { gap: live ? "waiting" : "unreported" };
  if (tokens <= 0) return { gap: live ? "waiting" : "zero" };

  // 运行结束了就算到结束；否则只算到最近一次输出 token 数发生变化的那次上报。
  const asOf = end === undefined ? outputAt : undefined;
  const stop = end ?? parse(asOf);
  if (stop === undefined) return { gap: "short" };
  const span = stop - start;
  if (span < MIN_ACTIVE_MS) return { gap: "short" };

  const steps = stepsIn(items, start, stop, firstTextAt);
  const excluded = unionLength(steps.spans);
  const active = span - excluded;
  if (active < MIN_ACTIVE_MS) return { gap: "short" };

  const reasoning = usage.reasoningTokens;
  return {
    rate: {
      perSec: (tokens * 1000) / active,
      outputTokens: tokens,
      ...(reasoning !== undefined && Number.isFinite(reasoning) ? { reasoningTokens: reasoning } : {}),
      activeMs: active,
      spanMs: span,
      excludedMs: excluded,
      tools: steps.tools,
      waits: steps.waits,
      unbounded: steps.unbounded,
      ...(excluded > 0 ? { wholeRunPerSec: (tokens * 1000) / span } : {}),
      ...(asOf !== undefined ? { asOf } : {}),
    },
  };
}

function speedOf(
  state: SessionState,
  run: Run,
  items: readonly TimelineItem[],
  hasUnattributedText: boolean,
): RunSpeed | undefined {
  const start = parse(run.startedAt);
  if (start === undefined) return undefined;
  const marks = state.runMarks?.[run.id];
  const live = run.endedAt === undefined && state.status === "running" && state.activeRunId === run.id;
  const speed: RunSpeed = { run, live };

  const queued = parse(run.queuedAt);
  if (queued !== undefined && start >= queued) speed.queuedMs = start - queued;

  const first = firstResponse(items, marks?.firstText, start);
  if (first) speed.first = first;

  if (marks?.firstText) {
    const text = textTiming(marks.firstText, items, start);
    if (text) speed.text = text;
  } else if (!live && hasUnattributedText) {
    speed.unattributedText = true;
  }

  const measured = rateOf(
    state.usageByRun?.[run.id],
    items,
    start,
    parse(run.endedAt),
    live,
    marks?.outputAt,
    parse(marks?.firstText?.at),
  );
  if ("rate" in measured) speed.rate = measured.rate;
  else speed.gap = measured.gap;
  return speed;
}

/** 已经开始的每一次运行的读数，按运行序号从早到晚；还在排队、没有开始时刻的运行不在其中。 */
export function runSpeeds(state: SessionState): RunSpeed[] {
  const itemsByRun = new Map<RunId, TimelineItem[]>();
  let hasUnattributedText = false;
  for (const item of state.timeline) {
    if (item.runId === undefined) {
      if (item.type === "assistant" && item.text.trim() !== "") hasUnattributedText = true;
      continue;
    }
    if (item.type !== "reasoning" && item.type !== "assistant" && item.type !== "tool" && item.type !== "question") continue;
    const list = itemsByRun.get(item.runId);
    if (list) list.push(item);
    else itemsByRun.set(item.runId, [item]);
  }
  const speeds: RunSpeed[] = [];
  for (const run of [...state.runs].sort((a, b) => a.index - b.index)) {
    const speed = speedOf(state, run, itemsByRun.get(run.id) ?? [], hasUnattributedText);
    if (speed) speeds.push(speed);
  }
  return speeds;
}

/**
 * 已结束、且有速率的几次运行合起来的速率：各次输出 token 数相加 ÷ 各次有效时长相加。运行之间的空闲不在任何一次的区间里，所以不被算进去。
 * 还在进行（或没收到结束事件、只算到最近一次上报）的运行不合进来，免得“整体”一直在变；不足两次时没有“整体”可言。
 */
export function overallRate(speeds: readonly RunSpeed[]): OverallRate | undefined {
  let tokens = 0;
  let active = 0;
  let runs = 0;
  for (const speed of speeds) {
    const rate = speed.rate;
    if (!rate || speed.live || rate.asOf !== undefined) continue;
    tokens += rate.outputTokens;
    active += rate.activeMs;
    runs += 1;
  }
  if (runs < 2 || active < MIN_ACTIVE_MS) return undefined;
  return { perSec: (tokens * 1000) / active, outputTokens: tokens, activeMs: active, runs };
}

/**
 * 速率的显示文字（不含单位）：不足 0.1 写“<0.1”，10 以下留一位小数，以上取整，千以上用 k / M。
 * 数值不可用（非有限数、负数）返回空串，由调用方当作“没有读数”。
 */
export function rateText(perSec: number): string {
  if (!Number.isFinite(perSec) || perSec < 0) return "";
  if (perSec < 0.05) return "<0.1";
  const tenth = Math.round(perSec * 10) / 10;
  if (tenth < 10) return tenth.toFixed(1);
  return formatCount(Math.round(perSec));
}
