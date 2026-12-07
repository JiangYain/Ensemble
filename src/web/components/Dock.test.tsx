import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang, store } from "../lib/app";
import type { SceneEngine } from "../scene/engine";
import { CanvasScale } from "./CanvasScale";
import { Dock } from "./Dock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("CanvasScale（画布右下角图纸比例尺）与轻量 Dock 状态层", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let previous: ReturnType<typeof store.get>;

  beforeEach(() => {
    previous = store.get();
    store.set({ conn: "live", harnesses: [], settings: { open: false, section: undefined } });
    setLang("zh");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    store.set(previous);
  });

  const render = (node: Parameters<typeof root.render>[0]): void => {
    act(() => root.render(node));
  };

  describe("CanvasScale 图纸比例尺", () => {
    /** 只有三个方法的假引擎：比例尺只调用这几个。 */
    const stubEngine = () => {
      const zoomBy = vi.fn();
      const fit = vi.fn();
      const resetLayout = vi.fn();
      return { zoomBy, fit, resetLayout, engine: { zoomBy, fit, resetLayout } as unknown as SceneEngine };
    };
    /** 比例尺里每个子元素的名字：按钮取 aria-label，读数与分隔线取 class。 */
    const parts = (group: Element): string[] => [...group.children].map((el) => el.getAttribute("aria-label") ?? el.className);

    it("四个按钮常驻、顺序固定（缩小、放大｜适应画布、重置节点布局）：不随缩放读数与“适应”的高亮增减，也不设 disabled", () => {
      const { engine } = stubEngine();
      // 缩放读数与相机是否归用户（“适应”是否亮起）怎么变，比例尺的结构都不变：重置不再有“有东西可重排才显示”的条件。
      for (const [zoom, moved] of [
        [0.85, false],
        [1, true],
        [0.65, false],
        [0.16, true],
        [1.6, false],
      ] as const) {
        render(<CanvasScale engine={engine} zoom={zoom} moved={moved} />);
        const group = host.querySelector(".canvas-scale");
        const state = `zoom=${zoom} moved=${moved}`;
        expect(group, state).not.toBeNull();
        expect(group!.getAttribute("aria-label"), state).toBe("画布缩放");
        expect(group!.querySelector(".scale-value")?.textContent, state).toBe(`${Math.round(zoom * 100)}%`);
        expect(group!.querySelectorAll("button"), state).toHaveLength(4);
        // 重置节点布局是分隔线之后、适应画布右边的第 4 个按钮，也是比例尺的最后一项。
        expect(parts(group!), state).toEqual(["缩小", "scale-value num", "放大", "scale-sep", "适应画布（0）", "重置节点布局"]);
        for (const button of group!.querySelectorAll("button")) {
          expect(button.disabled, `${state}：${button.getAttribute("aria-label")} 始终可点`).toBe(false);
          expect(button.hasAttribute("aria-disabled"), `${state}：${button.getAttribute("aria-label")} 不带 aria-disabled`).toBe(false);
        }
        // “适应”是比例尺里唯一带 data-active 的按钮：重置节点布局任何时候都不亮。
        expect([...group!.querySelectorAll("[data-active]")].map((el) => el.getAttribute("aria-label")), state).toEqual(moved ? ["适应画布（0）"] : []);
        expect(group!.querySelector('[aria-label="重置节点布局"]')?.hasAttribute("data-active"), state).toBe(false);
      }
    });

    it("各按钮调用各自的引擎方法；“重置节点布局”点几次调用几次 resetLayout，不动缩放与取景", () => {
      const { engine, zoomBy, fit, resetLayout } = stubEngine();
      render(<CanvasScale engine={engine} zoom={0.85} moved={false} />);
      const group = host.querySelector(".canvas-scale")!;
      const press = (label: string): void => {
        act(() => {
          group.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click();
        });
      };

      press("缩小");
      expect(zoomBy).toHaveBeenLastCalledWith(1 / 1.2);
      press("放大");
      expect(zoomBy).toHaveBeenLastCalledWith(1.2);
      press("适应画布（0）");
      expect(fit).toHaveBeenLastCalledWith(true, true);
      expect(resetLayout, "缩放与适应不触发重置").not.toHaveBeenCalled();

      // 没有拖过节点、排布也没有偏离：重置同样可点，每点一次就是一次 resetLayout。
      press("重置节点布局");
      expect(resetLayout).toHaveBeenCalledTimes(1);
      press("重置节点布局");
      expect(resetLayout).toHaveBeenCalledTimes(2);
      expect(zoomBy, "重置不经过 zoomBy").toHaveBeenCalledTimes(2);
      expect(fit, "重置不经过 fit").toHaveBeenCalledTimes(1);
    });
  });

  describe("Dock（已移除底部大胶囊，仅作轻量化状态提示与可选对齐条）", () => {
    it("不再渲染旧胶囊 nav.dock；连接正常时完全不渲染空壳", () => {
      render(<Dock tools={false} />);
      expect(host.querySelector("nav.dock")).toBeNull();
      expect(host.innerHTML).toBe("");
    });

    it.each([
      ["connecting", "连接中"],
      ["reconnecting", "重新连接中…"],
      ["offline", "连接已断开，重试中"],
    ] as const)("连接状态为 %s 时显示克制的 .status-notices（无胶囊工具栏）", (conn, text) => {
      store.set({ conn });
      render(<Dock tools={false} />);
      const notices = host.querySelector(".status-notices");
      expect(notices).not.toBeNull();
      expect(notices!.getAttribute("data-place")).toBe("floating");
      expect(notices!.querySelector(".status-note")?.textContent).toBe(text);
      expect(notices!.querySelector(".status-note")?.getAttribute("data-conn")).toBe(conn);
      expect(host.querySelector("nav.dock")).toBeNull();
    });

    it("连接状态提示是唯一的一条，且跟随中英文切换", () => {
      store.set({ conn: "offline" });
      render(<Dock tools={false} />);
      expect([...host.querySelectorAll(".status-note")].map((el) => el.textContent)).toEqual(["连接已断开，重试中"]);
      act(() => setLang("en"));
      render(<Dock tools={false} />);
      expect([...host.querySelectorAll(".status-note")].map((el) => el.textContent)).toEqual(["Disconnected, retrying"]);
    });

    it("传入 notices=false 时不重复渲染状态提示（侧栏展开时由侧栏内联展示）", () => {
      store.set({ conn: "offline" });
      render(<Dock tools={false} notices={false} />);
      expect(host.innerHTML).toBe("");
    });
  });
});
