import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { setLang } from "../lib/app";
import { usageBreakdown } from "../lib/usage";
import { UsageRing } from "./UsageRing";

const SAMPLE = { inputTokens: 770_000, cachedTokens: 551_000, outputTokens: 147_000, reasoningTokens: 118_000 };
const ROLES = ["cached", "input", "reasoning", "output"];
const CIRCUMFERENCE = 2 * Math.PI * 42;

function renderRing(
  body: (host: HTMLElement) => void,
  { usage = SAMPLE, lang = "zh" }: { usage?: Parameters<typeof usageBreakdown>[0]; lang?: "zh" | "en" } = {},
): void {
  const breakdown = usageBreakdown(usage);
  if (!breakdown) throw new Error("no breakdown for this usage");
  setLang(lang);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<UsageRing breakdown={breakdown} />));
    body(host);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
}

function dashesOf(host: HTMLElement): Array<{ length: number; rest: number; offset: number }> {
  return [...host.querySelectorAll<SVGCircleElement>(".usage-seg")].map((seg) => {
    const [length, rest] = seg.style.strokeDasharray.split(/[,\s]+/).map(Number);
    return { length: length!, rest: rest!, offset: 0 - Number(seg.style.strokeDashoffset) };
  });
}

function pointer(target: Element, type: "pointerover" | "pointerout"): void {
  act(() => { target.dispatchEvent(new PointerEvent(type, { bubbles: true })); });
}

describe("UsageRing", () => {
  it("从 12 点钟顺时针画平头圆弧，顺序与读屏可读的图例一致", () => {
    renderRing((host) => {
      const svg = host.querySelector("svg.usage-ring")!;
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(svg.getAttribute("viewBox")).toBe("0 0 96 96");
      expect([svg.getAttribute("width"), svg.getAttribute("height")]).toEqual(["96", "96"]);
      const segs = [...svg.querySelectorAll("circle.usage-seg")];
      expect(segs.map((seg) => seg.getAttribute("data-seg"))).toEqual(ROLES);
      for (const seg of segs) {
        expect(seg.parentElement?.getAttribute("transform")).toBe("rotate(-90 48 48)");
        expect(["cx", "cy", "r"].map((attr) => seg.getAttribute(attr))).toEqual(["48", "48", "42"]);
        expect(Number(seg.getAttribute("pathLength"))).toBeCloseTo(CIRCUMFERENCE, 10);
        expect(seg.getAttribute("stroke-width")).toBe("6");
        expect(seg.getAttribute("stroke-linecap")).toBe("butt");
        expect(seg.getAttribute("fill")).toBe("none");
      }
      const legend = host.querySelector("ul.usage-legend")!;
      expect(legend.closest('[aria-hidden="true"]')).toBeNull();
      expect([...legend.querySelectorAll("li .usage-swatch")].map((swatch) => swatch.getAttribute("data-seg"))).toEqual(ROLES);
      expect([...legend.querySelectorAll(".usage-label")].map((label) => label.textContent)).toEqual(["缓存命中", "新输入", "推理", "其余输出"]);
    });
  });

  it("扣除四个 2px 缺口后，按 token 占比分配弧长", () => {
    renderRing((host) => {
      const dashes = dashesOf(host);
      const tokens = [551_000, 219_000, 118_000, 29_000];
      const painted = CIRCUMFERENCE - tokens.length * 2;
      expect(dashes).toHaveLength(tokens.length);
      expect(dashes[0]?.offset).toBe(0);
      dashes.forEach((dash, index) => {
        expect(dash.length / painted).toBeCloseTo(tokens[index]! / 917_000, 8);
        expect(dash.length + dash.rest).toBeCloseTo(CIRCUMFERENCE, 8);
        const next = dashes[index + 1]?.offset ?? CIRCUMFERENCE;
        expect(next - (dash.offset + dash.length)).toBeCloseTo(2, 8);
      });
    });
  });

  it("两段不足 0.1% 时分别画最短弧，图例和提示仍显示各自的用量", () => {
    renderRing((host) => {
      const tiny = [
        { role: "reasoning", label: "推理", tokens: 18 },
        { role: "output", label: "其余输出", tokens: 7 },
      ] as const;
      expect(dashesOf(host).slice(2).map(({ length }) => length)).toEqual([1.6, 1.6]);
      for (const { role, label, tokens } of tiny) {
        const seg = host.querySelector(`.usage-seg[data-seg="${role}"]`)!;
        const row = host.querySelector(`.usage-swatch[data-seg="${role}"]`)!.closest("li")!;
        const tip = `${label}\n${new Intl.NumberFormat().format(tokens)} tokens · <0.1%`;
        expect(row.querySelector(".usage-value")?.textContent).toBe(String(tokens));
        expect(seg.getAttribute("data-tip")).toBe(tip);
        expect(row.getAttribute("data-tip")).toBe(tip);
      }
    }, { usage: { inputTokens: 37_000, cachedTokens: 15_000, outputTokens: 25, reasoningTokens: 18 } });
  });

  it("只有一段时画满整圈", () => {
    renderRing((host) => {
      expect(dashesOf(host)).toEqual([{ length: CIRCUMFERENCE, rest: 0, offset: 0 }]);
    }, { usage: { inputTokens: 100, cachedTokens: 100, outputTokens: 0 } });
  });

  it("依次悬停环和图例时，相应的段保持高亮，其余段淡化，移出时清除", () => {
    renderRing((host) => {
      const seg = host.querySelector(".usage-seg[data-seg='input']")!;
      const row = host.querySelector(".usage-swatch[data-seg='input']")!.closest("li")!;
      const tip = "新输入\n" + new Intl.NumberFormat().format(219_000) + " tokens · 24%";
      expect(seg.getAttribute("data-tip")).toBe(tip);
      expect(row.getAttribute("data-tip")).toBe(tip);
      for (const target of [seg, row]) {
        pointer(target, "pointerover");
        expect(host.querySelector(".usage")?.getAttribute("data-hot")).toBe("input");
        expect([...host.querySelectorAll(".usage-row[data-active]")]).toEqual([row]);
        const dimmed = [...host.querySelectorAll(".usage-seg[data-dim]")];
        expect(dimmed.map((part) => part.getAttribute("data-seg"))).toEqual(["cached", "reasoning", "output"]);
        pointer(target, "pointerout");
        expect(host.querySelectorAll("[data-hot], [data-dim], [data-active]")).toHaveLength(0);
      }
    });
  });

  it.each([["zh", "总计"], ["en", "Total"]] as const)("总数和 %s 标签可读，悬停提供完整数字", (lang, label) => {
    renderRing((host) => {
      const total = host.querySelector(".usage-total")!;
      expect(total.closest('[aria-hidden="true"]')).toBeNull();
      expect(total.querySelector(".usage-total-value")?.textContent).toBe("917k");
      expect(total.querySelector(".usage-total-label")?.textContent).toBe(label);
      expect(total.getAttribute("data-tip")).toContain(new Intl.NumberFormat().format(917_000));
    }, { lang });
  });
});
