import type { ReactNode } from "react";
import { useT } from "../lib/useT";
import type { SceneEngine } from "../scene/engine";
import { Icon } from "./Icons";

export interface CanvasScaleProps {
  engine: SceneEngine;
  zoom: number;
  moved: boolean;
  onReset?: () => void;
}

/**
 * 画布右下角的图纸比例尺 HUD（方案 A）：
 * 取代原来的底部居中大胶囊 Dock，只保留与画布几何直接相关的操作（缩放、适应、重置节点布局）。
 * 32px 高、直角 1px 细线、纸白底，像建筑图纸右下角的图签比例尺，安静贴边、不遮挡画布主体。
 *
 * 四个按钮常驻、结构恒定：缩小、放大｜适应画布、重置节点布局（用户的决定：“重置节点布局”持久存在于比例尺里，不是动过节点才出现）。
 * “重置节点布局”不看有没有拖过节点、排布有没有偏离规划，也不设 `disabled`：没有东西可挪时点它同样有意义——
 * 以此刻的缩放为上限重新规划（例如缩小之后从网格回到树形）并重新居中取景（见 SceneEngine.resetLayout）。
 * 比例尺因此不会随拖动、会话到达或重排而变宽变窄；只有“适应”带 `data-active`（相机归用户时亮起），重置是一次动作，没有“开着”的状态。
 */
export function CanvasScale({ engine, zoom, moved, onReset }: CanvasScaleProps): ReactNode {
  const t = useT();
  const pct = Math.round(zoom * 100);
  return (
    <div className="canvas-scale" role="group" aria-label={t("dock.zoom")} data-scene-ui>
      <button
        type="button"
        className="scale-btn"
        aria-label={t("scene.zoomOut")}
        data-tip={t("scene.zoomOut")}
        onClick={() => engine.zoomBy(1 / 1.2)}
      >
        <Icon name="minus" size={13} />
      </button>
      <span className="scale-value num">{pct}%</span>
      <button
        type="button"
        className="scale-btn"
        aria-label={t("scene.zoomIn")}
        data-tip={t("scene.zoomIn")}
        onClick={() => engine.zoomBy(1.2)}
      >
        <Icon name="plus" size={13} />
      </button>
      <span className="scale-sep" aria-hidden="true" />
      <button
        type="button"
        className="scale-btn"
        aria-label={t("scene.fit")}
        data-tip={t("scene.fit")}
        data-active={moved ? "" : undefined}
        onClick={() => engine.fit(true, true)}
      >
        <Icon name="fit" size={13} />
      </button>
      <button
        type="button"
        className="scale-btn"
        aria-label={t("scene.resetLayout")}
        data-tip={t("scene.resetLayoutTip")}
        onClick={onReset ?? (() => engine.resetLayout())}
      >
        <Icon name="refresh" size={13} />
      </button>
    </div>
  );
}
