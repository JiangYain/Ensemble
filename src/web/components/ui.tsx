import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { SessionPhase } from "@shared/types";
import { toast } from "../lib/app";
import { FLOAT_GAP, trackFloating } from "../lib/floating";
import { registerSolving } from "../lib/orb/clock";
import { useT } from "../lib/useT";
import { Icon, type IconName } from "./Icons";

// ───────────────────────── 状态点 ─────────────────────────

export function StatusDot({ phase, size = 8 }: { phase: SessionPhase; size?: number }): ReactNode {
  return <span className="status-dot" data-phase={phase} style={{ width: size, height: size }} aria-hidden="true" />;
}

// ───────────────────────── 按钮与标签 ─────────────────────────

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName;
  label: string;
  size?: number;
  tone?: "default" | "danger";
}

export function IconButton({ icon, label, size = 15, tone = "default", className, ...rest }: IconButtonProps): ReactNode {
  return (
    <button type="button" className={`icon-btn${className ? ` ${className}` : ""}`} data-tone={tone} aria-label={label} data-tip={label} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export function Chip({
  children,
  tone = "neutral",
  icon,
  tip,
  className,
}: {
  children: ReactNode;
  tone?: "neutral" | "teal" | "amber" | "red" | "blue" | "violet";
  icon?: IconName;
  tip?: string;
  className?: string;
}): ReactNode {
  return (
    <span className={`chip${className ? ` ${className}` : ""}`} data-tone={tone} data-tip={tip}>
      {icon ? <Icon name={icon} size={12} /> : null}
      {children}
    </span>
  );
}

/** Solving 方点球。可见的标记共享时钟，减弱动效时显示固定姿态，状态由旁边的文字说明。 */
export function Spinner({ size = 16 }: { size?: number }): ReactNode {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) return registerSolving(ref.current, size);
  }, [size]);
  return <canvas ref={ref} className="spinner" style={{ width: size, height: size }} aria-hidden="true" />;
}

export function CopyButton({ value, label, size = 13 }: { value: string; label: string; size?: number }): ReactNode {
  const t = useT();
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className="icon-btn icon-btn--bare"
      aria-label={label}
      data-tip={done ? t("common.copied") : label}
      onClick={(event) => {
        event.stopPropagation();
        void copyText(value).then((ok) => {
          if (!ok) {
            toast("warn", t("common.copyFailed"));
            return;
          }
          setDone(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setDone(false), 1400);
        });
      }}
    >
      <Icon name={done ? "check" : "copy"} size={size} />
    </button>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 非安全上下文或被拒绝时退回到临时文本域。
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

// ───────────────────────── 提示（事件委托：任何带 data-tip 的元素） ─────────────────────────

interface TipState {
  text: string;
  /** 提示指着的元素：位置每次都按它此刻的矩形算，不缓存。 */
  target: Element;
}

/** 提示框的宽度上限（同时不超过可用宽度）。 */
const TIP_MAX_WIDTH = 340;
/** 鼠标从触发元素移向“可滚动的提示”要穿过 8px 的间隙：这段时间里不收起。 */
const TIP_GRACE_MS = 180;

/**
 * 全局只挂一个：悬停或聚焦任意带 data-tip 的元素，延迟片刻后在其上方（放不下则下方）显示。
 * 位置由 lib/floating.ts 按触发元素与提示框的真实尺寸算：四边距可见视口与固定栏至少 16、间距 8，选侧、平移、限宽（≤ 340）、限高；
 * 打开期间持续跟踪窗口、触发元素的位移与文案的尺寸变化。样式保持无箭头的直角框。
 * 文案长到一屏放不下（多文件清单）时，提示框内部可纵向滚动：这时它接收指针，鼠标移到它上面读完才收起（移开触发元素与提示框后收起）。
 */
export function TipHost(): ReactNode {
  const [tip, setTip] = useState<TipState | undefined>(undefined);
  const ref = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const grace = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastShown = useRef(0);
  const current = useRef<Element | null>(null);
  const hideRef = useRef<() => void>(() => undefined);
  /** 提示框上一次定位对应的触发元素：换了触发元素，提示框重新淡入。 */
  const placedFor = useRef<Element | null>(null);

  useEffect(() => {
    const clearGrace = (): void => {
      clearTimeout(grace.current);
      grace.current = undefined;
    };
    const hide = (): void => {
      clearTimeout(timer.current);
      clearGrace();
      current.current = null;
      setTip((previous) => {
        if (previous) lastShown.current = Date.now();
        return undefined;
      });
    };
    hideRef.current = hide;
    const show = (target: Element): void => {
      const text = target.getAttribute("data-tip");
      if (!text) return;
      clearGrace();
      current.current = target;
      const open = (): void => {
        if (!target.isConnected) return;
        // 打开的这一刻再读一次：等待的 260ms 里文案可能已经变了。
        const latest = target.getAttribute("data-tip");
        if (!latest) return;
        setTip({ text: latest, target });
      };
      clearTimeout(timer.current);
      timer.current = Date.now() - lastShown.current < 500 ? undefined : setTimeout(open, 260);
      if (!timer.current) open();
    };
    const insideTip = (node: EventTarget | null): boolean => node instanceof Node && (ref.current?.contains(node) ?? false);
    const onOver = (event: Event): void => {
      // 指针移进了提示框自己（可滚动的提示）：取消待定的收起。
      if (insideTip(event.target)) {
        clearGrace();
        return;
      }
      const target = (event.target as Element | null)?.closest?.("[data-tip]");
      if (!target) {
        // 穿过间隙时浏览器也会向底下的元素发出 pointerover。
        if (current.current && (event.type !== "pointerover" || grace.current === undefined)) hide();
        return;
      }
      if (target !== current.current) show(target);
    };
    const onOut = (event: PointerEvent): void => {
      const owner = current.current;
      if (!owner) return;
      const to = event.relatedTarget instanceof Node ? event.relatedTarget : null;
      // 在触发元素与提示框之间来回移动：不收起。
      if (to && (owner.contains(to) || insideTip(to))) {
        clearGrace();
        return;
      }
      // 离开触发元素、去向提示框之前要穿过间隙：可滚动的提示留一小段宽限，等指针落到提示框上。
      if (ref.current?.hasAttribute("data-scroll") && event.target instanceof Node && owner.contains(event.target)) {
        clearGrace();
        grace.current = setTimeout(hide, TIP_GRACE_MS);
        return;
      }
      if (grace.current === undefined || insideTip(event.target)) hide();
    };
    // 按下提示框可拖动滚动条。滚动引起的位移交给定位层，锚点被遮住时才收起。
    const hideUnlessInside = (event: Event): void => {
      if (!insideTip(event.target)) hide();
    };
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("focusin", onOver);
    document.addEventListener("focusout", hide);
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") hide();
    };
    document.addEventListener("pointerdown", hideUnlessInside, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", hide);
    // 提示开着时目标的文案变了（点一下按钮、文案随状态翻转；点击先聚焦、后翻转，提示打开时读到的是旧的）：跟着换，
    // 去掉了文案就收起。只看当前这一个目标，别的元素的变化不相干。
    const watcher = new MutationObserver(() => {
      const target = current.current;
      if (!target) return;
      const text = target.getAttribute("data-tip");
      if (!text) {
        hide();
        return;
      }
      setTip((previous) => (previous && previous.text !== text ? { ...previous, text } : previous));
    });
    watcher.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-tip"] });
    return () => {
      watcher.disconnect();
      clearTimeout(timer.current);
      clearGrace();
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("focusin", onOver);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", hideUnlessInside, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", hide);
    };
  }, []);

  // 定位：提示框挂上之后按触发元素与提示框的真实尺寸算（异步），结果直接写进元素的 style；
  // 打开期间 autoUpdate 跟着窗口、触发元素与文案的尺寸变化重算（文案变了，text 变化也重新开始跟踪）。
  const target = tip?.target;
  const text = tip?.text;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!target || !el) {
      placedFor.current = null;
      return;
    }
    if (placedFor.current !== target) {
      el.removeAttribute("data-ready");
      placedFor.current = target;
    }
    return trackFloating({
      reference: target,
      floating: el,
      placement: "top",
      gap: FLOAT_GAP,
      maxWidth: TIP_MAX_WIDTH,
      minRoom: 32,
      onPosition: ({ hidden }) => {
        // 触发元素已经滚出裁剪区、被栏盖住或摘掉了：提示没有可指的东西，收起。
        if (hidden) {
          hideRef.current();
          return;
        }
        el.setAttribute("data-ready", "");
        // 限高之后内容还放不下：提示框内部可滚动，并且要能被指针点到（见 .tip[data-scroll]）。
        if (el.scrollHeight > el.clientHeight + 1) el.setAttribute("data-scroll", "");
        else el.removeAttribute("data-scroll");
      },
    });
  }, [target, text]);

  if (!tip) return null;
  return createPortal(
    <div ref={ref} className="tip" role="tooltip">
      {tip.text}
    </div>,
    document.body,
  );
}
