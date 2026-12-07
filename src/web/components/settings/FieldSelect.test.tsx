import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../../lib/app";
import type { PickOption } from "../../lib/profiles";
import { FieldSelect } from "./FieldSelect";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 角色字段的下拉框：选中项被截断才给完整文字的悬停 / 聚焦提示，按真实渲染宽度判断，不按字数。
 * 测试里没有排版引擎：select 的 clientWidth、内边距与探针（量字的隐藏 span）的宽度都由测试给定，
 * 浏览器里的真实宽度（英文 Full access 需要 65.7px，可用 54px）由真实 Chrome 里的采样验证。
 */

const OPTIONS: readonly PickOption[] = [
  { value: "full", label: "Full access" },
  { value: "read", label: "Read-only" },
  { value: "long", label: "claude-sonnet-5-5-high" },
];

/** 探针量出的文字宽度：按选中项的文字查表。 */
const TEXT_WIDTH: Record<string, number> = { "Full access": 65.7, "Read-only": 50, "claude-sonnet-5-5-high": 80 };

describe("FieldSelect：按真实宽度判断是否截断", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let observers: Array<() => void>;

  beforeEach(() => {
    setLang("en");
    observers = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          observers.push(callback);
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  const render = (value: string, onPick: (value: string) => void = () => {}): void => {
    act(() =>
      root.render(<FieldSelect field="access" caption="Access" roleName="verify" value={value} options={OPTIONS} onPick={onPick} />),
    );
  };
  const pick = (): HTMLElement => host.querySelector<HTMLElement>(".prof-pick")!;
  const select = (): HTMLSelectElement => host.querySelector<HTMLSelectElement>("select")!;
  const probe = (): HTMLElement => host.querySelector<HTMLElement>(".prof-probe")!;

  /** 给 select 一个宽度与左右内边距，探针按它里面的文字查宽度；随后让观察器通知一次（列宽变了）。 */
  const layout = (width: number, padding = { left: 8, right: 22 }): void => {
    const el = select();
    Object.defineProperty(el, "clientWidth", { configurable: true, value: width });
    el.style.paddingLeft = `${padding.left}px`;
    el.style.paddingRight = `${padding.right}px`;
    probe().getBoundingClientRect = () => DOMRect.fromRect({ width: TEXT_WIDTH[probe().textContent ?? ""] ?? 0, height: 16 });
    act(() => {
      for (const callback of observers) callback();
    });
  };

  it("还没有排版（可用宽度不是正数）时没有依据：不挂提示", () => {
    render("full");
    expect(pick().hasAttribute("data-tip")).toBe(false);
  });

  it("英文 Full access 只有 11 个字符，但在 54px 的可用宽度里实测要 65.7px：确实截断，才挂完整文字", () => {
    render("full");
    layout(84); // 84 − 8 − 22 = 54
    expect(pick().getAttribute("data-tip")).toBe("Full access");
  });

  it("列宽变宽、文字放得下：提示收起；再变窄又回来", () => {
    render("full");
    layout(84);
    expect(pick().hasAttribute("data-tip")).toBe(true);
    layout(120); // 120 − 30 = 90 ≥ 65.7
    expect(pick().hasAttribute("data-tip")).toBe(false);
    layout(84);
    expect(pick().getAttribute("data-tip")).toBe("Full access");
  });

  it("字数多不等于被截断：22 个字符的模型名在够宽的列里完整显示，不挂提示（旧的 14 字阈值会挂）", () => {
    render("long");
    layout(120); // 可用 90 ≥ 80
    expect(pick().hasAttribute("data-tip")).toBe(false);
    layout(100); // 可用 70 < 80
    expect(pick().getAttribute("data-tip")).toBe("claude-sonnet-5-5-high");
  });

  it("内边距跟着容器变（宽版右侧留白只有 22px）：按当时的内边距算可用宽度", () => {
    render("full");
    layout(90, { left: 8, right: 28 }); // 54
    expect(pick().hasAttribute("data-tip")).toBe(true);
    layout(90, { left: 8, right: 22 }); // 60，仍小于 65.7
    expect(pick().hasAttribute("data-tip")).toBe(true);
    layout(96, { left: 8, right: 22 }); // 66 ≥ 65.7
    expect(pick().hasAttribute("data-tip")).toBe(false);
  });

  it("换了选中项：按新的文字重新量（没换列宽也一样）", () => {
    render("full");
    layout(84);
    expect(pick().getAttribute("data-tip")).toBe("Full access");
    render("read"); // 50 ≤ 54
    expect(pick().hasAttribute("data-tip")).toBe(false);
    render("full");
    expect(pick().getAttribute("data-tip")).toBe("Full access");
  });

  it("提示只挂在 .prof-pick 一处（select 自己不挂）：悬停与键盘聚焦都经由 closest 找到它，不会弹两次", () => {
    render("full");
    layout(84);
    expect(host.querySelectorAll("[data-tip]")).toHaveLength(1);
    expect(select().hasAttribute("data-tip")).toBe(false);
    expect(select().closest("[data-tip]")).toBe(pick());
  });

  it("探针：隐藏、不换行、不接收指针、读屏看不到，也不占位（向左延伸，不撑大祖先的可滚动范围）", () => {
    render("full");
    const style = probe().style;
    expect(probe().getAttribute("aria-hidden")).toBe("true");
    expect(style.visibility).toBe("hidden");
    expect(style.position).toBe("absolute");
    expect(style.whiteSpace).toBe("nowrap");
    expect(style.pointerEvents).toBe("none");
    expect(style.right).toBe("100%");
    expect(probe().textContent).toBe("Full access");
  });

  it("没有任何选项匹配当前值：没有选中项文字，也就没有探针与提示", () => {
    render("missing");
    expect(host.querySelector(".prof-probe")).toBeNull();
    expect(pick().hasAttribute("data-tip")).toBe(false);
  });

  it("字段、说明文字与读屏名称沿用原来的写法", () => {
    render("full");
    expect(host.querySelector("label.prof-field")?.getAttribute("data-field")).toBe("access");
    expect(host.querySelector(".prof-cap")?.textContent).toBe("Access");
    expect(select().getAttribute("aria-label")).toContain("verify");
    expect([...select().options].map((option) => option.textContent)).toEqual(["Full access", "Read-only", "claude-sonnet-5-5-high"]);
  });
});
