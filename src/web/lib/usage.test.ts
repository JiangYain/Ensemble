import { describe, expect, it } from "vitest";
import { ringArcs, shareText, usageBreakdown } from "./usage";

describe("usageBreakdown", () => {
  it("splits input and output into four non-overlapping parts that add up to the total", () => {
    // 真实运行的量级：缓存占输入的绝大部分，推理占输出的绝大部分。
    const result = usageBreakdown({ inputTokens: 6_300_000, cachedTokens: 6_200_000, outputTokens: 218_000, reasoningTokens: 201_000 });
    expect(result?.parts.map((part) => [part.role, part.tokens, part.remainder])).toEqual([
      ["cached", 6_200_000, false],
      ["input", 100_000, true],
      ["reasoning", 201_000, false],
      ["output", 17_000, true],
    ]);
    expect(result?.total).toBe(6_518_000);
    expect(result?.parts.reduce((sum, part) => sum + part.tokens, 0)).toBe(result?.total);
    expect(result?.parts.reduce((sum, part) => sum + part.share, 0)).toBeCloseTo(1, 10);
  });

  it("keeps input and output whole when there is nothing to split them by", () => {
    const result = usageBreakdown({ inputTokens: 250, outputTokens: 25, cachedTokens: 0 });
    expect(result?.parts.map((part) => [part.role, part.tokens, part.remainder])).toEqual([
      ["input", 250, false],
      ["output", 25, false],
    ]);
  });

  it("drops parts that are empty, such as an input that is entirely cache hits", () => {
    const result = usageBreakdown({ inputTokens: 100, cachedTokens: 100, outputTokens: 10 });
    expect(result?.parts.map((part) => part.role)).toEqual(["cached", "output"]);
  });

  it("declines to draw when the numbers contradict the documented meaning of the fields", () => {
    expect(usageBreakdown({ inputTokens: 100, cachedTokens: 150, outputTokens: 10 })).toBeUndefined();
    expect(usageBreakdown({ inputTokens: 100, outputTokens: 10, reasoningTokens: 11 })).toBeUndefined();
    expect(usageBreakdown({ inputTokens: -1, outputTokens: 10 })).toBeUndefined();
    expect(usageBreakdown({ inputTokens: Number.NaN, outputTokens: 10 })).toBeUndefined();
  });

  it("declines to draw without both input and output, or with nothing to show", () => {
    expect(usageBreakdown({ totalTokens: 500 })).toBeUndefined();
    expect(usageBreakdown({ inputTokens: 500 })).toBeUndefined();
    expect(usageBreakdown({ outputTokens: 500 })).toBeUndefined();
    expect(usageBreakdown({ inputTokens: 0, outputTokens: 0 })).toBeUndefined();
  });
});

describe("ringArcs", () => {
  const C = 2 * Math.PI * 42;
  const options = { gap: 2, minArc: 1.6 };
  const covered = (arcs: ReturnType<typeof ringArcs>, gap: number): number => arcs.filter((arc) => arc.length > 0).reduce((sum, arc) => sum + arc.length + gap, 0);

  it("lays segments end to end around the ring with a gap between each", () => {
    const shares = [0.5, 0.3, 0.2];
    const arcs = ringArcs(shares, C, options);
    const available = C - shares.length * options.gap;
    arcs.forEach((arc, index) => expect(arc.length / available).toBeCloseTo(shares[index]!, 10));
    expect(arcs[0]?.offset).toBe(0);
    expect(arcs[1]?.offset).toBeCloseTo((arcs[0]?.length ?? 0) + 2, 10);
    expect(arcs[2]?.offset).toBeCloseTo((arcs[1]?.offset ?? 0) + (arcs[1]?.length ?? 0) + 2, 10);
    expect(covered(arcs, 2)).toBeCloseTo(C, 8);
  });

  it("draws a single segment as one unbroken ring, with no gap", () => {
    const [only] = ringArcs([1], C, options);
    expect(only?.length).toBeCloseTo(C, 10);
    expect(only?.offset).toBe(0);
  });

  it("keeps very small segments visible and takes the extra length back from the longest one", () => {
    const [largest, fresh, reasoning, smallest] = [0.951, 0.0153, 0.031, 0.0027] as const;
    const shares = [largest, fresh, reasoning, smallest];
    const arcs = ringArcs(shares, C, options);
    for (const arc of arcs) expect(arc.length).toBeGreaterThanOrEqual(1.6);
    expect(covered(arcs, 2)).toBeCloseTo(C, 8);
    const available = C - shares.length * options.gap;
    const extra = options.minArc - smallest * available;
    expect(arcs[0]?.length).toBeCloseTo(largest * available - extra, 8);
    expect(arcs[1]?.length).toBeCloseTo(fresh * available, 8);
    expect(arcs[2]?.length).toBeCloseTo(reasoning * available, 8);
    expect(arcs[3]?.length).toBe(options.minArc);
  });

  it("gives empty segments no length and does not let them move the others", () => {
    const arcs = ringArcs([0.6, 0, 0.4], C, options);
    expect(arcs[1]).toEqual({ length: 0, offset: expect.any(Number) });
    expect(arcs[2]?.offset).toBeCloseTo((arcs[0]?.length ?? 0) + 2, 10);
    expect(covered(arcs, 2)).toBeCloseTo(C, 8);
  });

  it("returns nothing to draw when every share is zero", () => {
    expect(ringArcs([0, 0], C, options)).toEqual([
      { length: 0, offset: 0 },
      { length: 0, offset: 0 },
    ]);
  });
});

describe("shareText", () => {
  it("scales its precision with the size of the share", () => {
    expect(shareText(0.954)).toBe("95%");
    expect(shareText(0.1)).toBe("10%");
    expect(shareText(0.031)).toBe("3.1%");
    expect(shareText(0.0026)).toBe("0.3%");
    expect(shareText(0.0004)).toBe("<0.1%");
  });
});
