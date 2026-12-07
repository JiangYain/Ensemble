import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { PickOption } from "../../lib/profiles";
import { useT } from "../../lib/useT";

export interface FieldSelectProps {
  field: "harness" | "model" | "effort" | "fast" | "access";
  caption: string;
  /** 这一行的角色名，只给读屏用（“模型（verify）”）。 */
  roleName: string;
  value: string;
  options: readonly PickOption[];
  disabled?: boolean;
  onPick: (value: string) => void;
}

/** 量字用的字体属性：逐项从 select 的计算样式抄过来，量出来的宽度才与 select 里实际排的文字一致。 */
const TYPOGRAPHY = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch", "letterSpacing", "textTransform"] as const;

/** 比可用宽度多出这么一点点（像素）不算截断：亚像素的取整误差不值得为它弹一条提示。 */
const SLACK = 0.25;

/**
 * 量字的探针：与 select 同字体、不换行、不可见、不占位、不接收指针。
 * 它贴在 `.prof-pick` 的左边缘、向左延伸：绝对定位的盒子会撑大祖先的可滚动范围，向右延伸的长模型名可能凭空冒出横向滚动条，向左则不会。
 * 样式写在行内：这个组件不拥有样式表（下拉框的外观在 profiles.css）。
 */
const PROBE: CSSProperties = {
  position: "absolute",
  top: 0,
  right: "100%",
  visibility: "hidden",
  whiteSpace: "nowrap",
  pointerEvents: "none",
};

/**
 * select 里选中项的文字是否真的被截断（出现了省略号）：把完整文字按 select 的字体排一遍，与 select 去掉左右内边距（含右侧箭头留白）后的可用宽度比。
 * 可用宽度不是正数（还没排版、被隐藏）时没有依据，按“没有截断”处理。
 */
export function isClipped(select: HTMLSelectElement, probe: HTMLElement): boolean {
  const style = getComputedStyle(select);
  for (const key of TYPOGRAPHY) probe.style[key] = style[key];
  const room = select.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
  return room > 0 && probe.getBoundingClientRect().width > room + SLACK;
}

/**
 * 一个下拉框。用原生 select：键盘、读屏、移动端都是现成的，样式在 profiles.css 里按设置窗口的发丝线体系画。
 *
 * 选中项被截断时（按真实渲染宽度判断，不按字数：短的英文词组在窄列里一样会被截）才在 `.prof-pick` 上挂 `data-tip`，写完整的文字：
 * 全局的 TipHost 用 `closest("[data-tip]")` 找触发器，鼠标悬停与键盘聚焦（焦点落在里面的 select 上）都会走到它，只在这一处挂，不会弹两次。
 * 列宽够、没有截断时不挂：不必把同一个词再说一遍。
 */
export function FieldSelect({ field, caption, roleName, value, options, disabled, onPick }: FieldSelectProps): ReactNode {
  const t = useT();
  const shown = options.find((option) => option.value === value)?.label;
  const selectRef = useRef<HTMLSelectElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);

  // 选中项的文字变了（换了值、换了语言）就重量；列宽变了（窗口、分区、内边距随容器改变）由观察器通知。
  useLayoutEffect(() => {
    const select = selectRef.current;
    const probe = probeRef.current;
    if (!select || !probe) {
      setClipped(false);
      return;
    }
    let alive = true;
    const measure = (): void => {
      if (alive) setClipped(isClipped(select, probe));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(select);
    // 字体是后来才到位的：先按备用字体量，到位之后再量一遍。
    void document.fonts?.ready.then(measure);
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [shown]);

  return (
    <label className="prof-field" data-field={field}>
      <span className="prof-cap">{caption}</span>
      <span className="prof-pick" data-tip={clipped ? shown : undefined}>
        <select ref={selectRef} value={value} disabled={disabled} aria-label={t("profiles.fieldFor", { field: caption, name: roleName })} onChange={(event) => onPick(event.currentTarget.value)}>
          {options.map((option) => (
            <option key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </option>
          ))}
        </select>
        {shown === undefined ? null : (
          <span className="prof-probe" ref={probeRef} style={PROBE} aria-hidden="true">
            {shown}
          </span>
        )}
      </span>
    </label>
  );
}
