import { describe, expect, it } from "vitest";
import { frameRubik, solvingPreset } from "./geometry";
import golden from "./rubik.golden.json";

describe("Solving 的上游金标准（点按实际绘制顺序）", () => {
  it.each(golden.cases)("$key", ({ size, t, dotCount, lineCount, dots, lines }) => {
    const frame = frameRubik(size, t);
    expect(frame.dots).toHaveLength(dotCount);
    expect(frame.lines).toHaveLength(lineCount);
    expect(frame.lines).toEqual(lines);
    const actual = frame.dots.flatMap((dot) => [dot.x, dot.y, dot.z, dot.r, dot.white, dot.a ?? 1]);
    expect(actual).toHaveLength(dots.length);
    for (const [i, value] of actual.entries()) {
      expect(Math.abs(value - dots[i]!), `dot ${Math.floor(i / 6)}, field ${i % 6}`).toBeLessThanOrEqual(golden.tolerance);
    }
  });

  it("正文和启动页采用上游 20px 档的点数与钟速", () => {
    expect(solvingPreset(16)).toBe(solvingPreset(20));
    expect(solvingPreset(20).speed).toBe(1.95);
    expect(solvingPreset(64).speed).toBe(1.82);
  });
});
