import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { Spinner } from "./ui";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.restoreAllMocks());

it("在没有 2D 上下文的宿主里仍提供约定的标记和尺寸，不启动动画", () => {
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const raf = vi.spyOn(window, "requestAnimationFrame");
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    act(() => root.render(<Spinner size={20} />));
    const canvas = host.querySelector<HTMLCanvasElement>("canvas.spinner");
    expect(canvas?.getAttribute("aria-hidden")).toBe("true");
    expect([canvas?.style.width, canvas?.style.height]).toEqual(["20px", "20px"]);
    expect(context).toHaveBeenCalledWith("2d");
    expect(raf).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});
