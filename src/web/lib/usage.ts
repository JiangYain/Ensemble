import type { Usage } from "@shared/types";

/** 环上的一段。顺序即顺时针顺序：缓存命中 → 输入（其余） → 推理 → 输出（其余）。 */
export type UsageRole = "cached" | "input" | "reasoning" | "output";

export interface UsagePart {
  role: UsageRole;
  tokens: number;
  /** 占总量的比例，0–1。 */
  share: number;
  /** 这一段是父项扣掉子项之后的“其余”（例如输入里没命中缓存的那部分），界面据此换一个更准确的名字。 */
  remainder: boolean;
}

export interface UsageBreakdown {
  total: number;
  parts: UsagePart[];
}

/**
 * 把用量拆成互不重叠的几段，供环形图使用。
 *
 * 前提是 `Usage` 的口径（见 shared/types）：缓存 ⊂ 输入，推理 ⊂ 输出。
 * 缺少输入或输出、总量为 0、或数据违反这个前提（缓存比输入还多、推理比输出还多）时返回 undefined，
 * 调用方应退回逐项列表，而不是硬画一个会误导人的环。
 */
export function usageBreakdown(usage: Usage): UsageBreakdown | undefined {
  const { inputTokens: input, outputTokens: output } = usage;
  if (input === undefined || output === undefined) return undefined;
  const cached = usage.cachedTokens ?? 0;
  const reasoning = usage.reasoningTokens ?? 0;
  const values = [input, output, cached, reasoning];
  if (values.some((value) => !Number.isFinite(value) || value < 0)) return undefined;
  if (cached > input || reasoning > output) return undefined;
  const total = input + output;
  if (total <= 0) return undefined;

  const entries: Array<Omit<UsagePart, "share">> = [
    { role: "cached", tokens: cached, remainder: false },
    { role: "input", tokens: input - cached, remainder: cached > 0 },
    { role: "reasoning", tokens: reasoning, remainder: false },
    { role: "output", tokens: output - reasoning, remainder: reasoning > 0 },
  ];
  const parts = entries.filter((entry) => entry.tokens > 0).map((entry) => ({ ...entry, share: entry.tokens / total }));
  return { total, parts };
}

export interface RingArc {
  /** 这一段可见部分的长度（沿描边中心线，px）。 */
  length: number;
  /** 这一段起点离 12 点钟位置的距离（沿描边中心线，px）。 */
  offset: number;
}

/**
 * 把各段占比换算成沿环一周的长度；`perimeter` 是描边中心线走一周的总长。
 * - 相邻两段之间留 `gap` 的缺口（只有一段时不留）。
 * - 占比再小的段也至少画 `minArc`，否则 0.2% 的一段会小到看不见；多画出来的长度从最长的一段里扣回，一周的总长不变。
 * 精确数字永远在图例和悬停提示里，环只负责比例的直觉。
 */
export function ringArcs(shares: readonly number[], perimeter: number, options: { gap: number; minArc: number }): RingArc[] {
  const visible = shares.filter((share) => share > 0).length;
  if (visible === 0) return shares.map(() => ({ length: 0, offset: 0 }));
  const gap = visible > 1 ? options.gap : 0;
  const available = perimeter - visible * gap;
  const lengths = shares.map((share) => (share > 0 ? Math.max(share * available, options.minArc) : 0));

  const excess = lengths.reduce((sum, length) => sum + length, 0) - available;
  if (excess > 0) {
    let longest = 0;
    lengths.forEach((length, index) => {
      if (length > (lengths[longest] ?? 0)) longest = index;
    });
    lengths[longest] = Math.max((lengths[longest] ?? 0) - excess, options.minArc);
  }

  let cursor = 0;
  return lengths.map((length) => {
    const arc = { length, offset: cursor };
    if (length > 0) cursor += length + gap;
    return arc;
  });
}

/** 占比文字：不足 0.1% 写“<0.1%”，不足 10% 保留一位小数，其余取整。 */
export function shareText(share: number): string {
  if (share < 0.001) return "<0.1%";
  const percent = share * 100;
  return percent < 10 ? `${percent.toFixed(1)}%` : `${Math.round(percent)}%`;
}
