import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { activeDialog, closeConfirm, dismissToast, store, type ConfirmRequest, type Toast } from "../lib/app";
import { useStore } from "../lib/store";
import { useT } from "../lib/useT";
import { Icon } from "./Icons";
import { Modal, ModalScroll, onVisibleViewportChange, visibleInsets } from "./Modal";
import { Spinner } from "./ui";

/**
 * 确认框：固定的头（图标 + 标题）、可收缩且自己滚动的说明（.confirm-body）、固定的按钮栏。
 * 窗口矮时缩的是说明：标题与两个按钮始终可见，说明从开头到末尾都能滚着读完；面板自己不滚，聚焦“取消”也不会把标题顶出可见区。
 */
export function ConfirmDialog(): ReactNode {
  const t = useT();
  const request = useStore(store, (s) => s.confirm);
  const last = useRef<ConfirmRequest | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  if (request) last.current = request;
  const shown = request ?? last.current;

  const run = async (): Promise<void> => {
    if (!request || busy) return;
    setBusy(true);
    try {
      await request.onConfirm();
    } finally {
      setBusy(false);
      closeConfirm();
    }
  };

  return (
    <Modal open={request !== undefined} onClose={() => !busy && closeConfirm()} label={shown?.title ?? t("confirm.label")} width={400} initialFocus="[data-autofocus]">
      {shown ? (
        <div className="confirm modal-frame">
          <div className="confirm-head modal-head">
            <div className="confirm-icon" data-tone={shown.tone ?? "default"}>
              <Icon name={shown.tone === "danger" ? "trash" : "info"} size={20} />
            </div>
            <h2 className="confirm-title">{shown.title}</h2>
          </div>
          {shown.body ? <ModalScroll className="confirm-body">{shown.body}</ModalScroll> : null}
          <div className="confirm-actions modal-foot">
            <button type="button" className="btn btn--ghost" data-autofocus disabled={busy} onClick={closeConfirm}>
              {t("common.cancel")}
            </button>
            <button type="button" className={`btn ${shown.tone === "danger" ? "btn--danger" : "btn--primary"}`} disabled={busy} aria-busy={busy || undefined} onClick={() => void run()}>
              {busy ? <Spinner size={16} /> : null}
              {shown.confirmLabel}
            </button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

const TOAST_ICON = { info: "info", success: "check", warn: "alert", error: "alert" } as const;

/** 提示里的小动作（例如归档之后的“撤销”）：一个普通按钮，Tab 可达；点了先收起这条提示再执行，不会被连点两次。 */
function ToastAction({ id, action }: { id: number; action: NonNullable<Toast["action"]> }): ReactNode {
  return (
    <button
      type="button"
      className="link-btn toast-action"
      onClick={() => {
        dismissToast(id);
        action.run();
      }}
    >
      {action.label}
    </button>
  );
}

/** 通知堆栈距可见窗口左、右、上、下的最小距离（px）。 */
const TOAST_EDGE = 16;
/** 通知要停在这些栏的上方：概览右下的比例尺、多选时的对齐条、聚焦页底部的输入区。 */
const TOAST_BARS = ".canvas-scale, .arrange, .composer";
/** 堆栈占可见高度的上限：普通时一半；有对话框时 40%，不压到对话框顶部的导航与标题。 */
const TOAST_SHARE = 0.5;
const TOAST_SHARE_OVER_DIALOG = 0.4;

/** 与堆栈的水平范围相交、此刻看得见的栏里最靠上的上沿（px，视口坐标）；没有则 undefined。 */
function topOfBars(stack: DOMRect, viewHeight: number): number | undefined {
  let top: number | undefined;
  for (const bar of document.querySelectorAll<HTMLElement>(TOAST_BARS)) {
    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (rect.bottom <= 0 || rect.top >= viewHeight) continue;
    // 只让开真正挡到的栏：水平上不相交的栏（宽屏里输入区在左边、通知在右边）不占通知的空间。
    if (rect.right <= stack.left || rect.left >= stack.right) continue;
    if (getComputedStyle(bar).visibility === "hidden") continue;
    top = top === undefined ? rect.top : Math.min(top, rect.top);
  }
  return top;
}

/**
 * 量一次并把结果写到堆栈上（--toast-bottom / --toast-right / --toast-max，样式在 editorial.css）：
 * - 底边：没有看得见的栏、或有对话框时，距可见窗口底 16px；否则停在与它相交的栏上方 16px；
 * - 高度上限：不超过“顶部安全边与底部锚点之间”的空间，也不超过可见高度的一半（对话框打开时 40%）；
 * - 溢出时（data-overflow）才开内部纵向滚动并接管鼠标，空白处照常点穿到画布。
 * 返回这次写入的值，调用方据此跳过重复的写入。
 */
function layoutToasts(el: HTMLElement, modalOpen: boolean, previous: string): string {
  const insets = visibleInsets();
  const viewHeight = document.documentElement.clientHeight || window.innerHeight;
  let bottom = TOAST_EDGE + insets.bottom;
  if (!modalOpen) {
    const top = topOfBars(el.getBoundingClientRect(), viewHeight);
    if (top !== undefined) bottom = Math.max(bottom, Math.round(viewHeight - top) + TOAST_EDGE);
  }
  const right = TOAST_EDGE + insets.right;
  const visible = viewHeight - insets.top - insets.bottom;
  const room = viewHeight - insets.top - TOAST_EDGE - bottom;
  const max = Math.max(0, Math.floor(Math.min(room, visible * (modalOpen ? TOAST_SHARE_OVER_DIALOG : TOAST_SHARE))));
  const signature = `${bottom}|${right}|${max}`;
  if (signature !== previous) {
    el.style.setProperty("--toast-bottom", `${bottom}px`);
    el.style.setProperty("--toast-right", `${right}px`);
    el.style.setProperty("--toast-max", `${max}px`);
  }
  if (el.scrollHeight > el.clientHeight + 1) el.setAttribute("data-overflow", "");
  else el.removeAttribute("data-overflow");
  return signature;
}

/**
 * 有通知时才盯着布局：窗口与可见视口变化、通知与栏的尺寸变化、栏出现或消失（路由切换、多选）都重新量一次（同一帧合并）；
 * 没有通知时不挂任何监听。栏的集合每次 DOM 变化后重新收集。
 */
function useToastLayout(box: RefObject<HTMLDivElement | null>, toasts: readonly Toast[], modalOpen: boolean): void {
  // 依赖整个数组：新增、关闭、顶掉最旧的一条（条数不变、内容变了）都要重新量。
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (toasts.length === 0) {
      el.removeAttribute("data-overflow");
      return;
    }
    let signature = "";
    let frame = 0;
    const run = (): void => {
      signature = layoutToasts(el, modalOpen, signature);
    };
    const schedule = (): void => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        run();
      });
    };
    const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
    const watchSizes = (): void => {
      if (!sizes) return;
      sizes.disconnect();
      sizes.observe(el);
      for (const item of el.children) sizes.observe(item);
      for (const bar of document.querySelectorAll(TOAST_BARS)) sizes.observe(bar);
    };
    const changes =
      typeof MutationObserver === "undefined"
        ? undefined
        : new MutationObserver(() => {
            watchSizes();
            schedule();
          });
    run();
    watchSizes();
    changes?.observe(document.querySelector(".app") ?? document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", "data-view", "data-rail"] });
    window.addEventListener("resize", schedule);
    const stopViewport = onVisibleViewportChange(schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      sizes?.disconnect();
      changes?.disconnect();
      window.removeEventListener("resize", schedule);
      stopViewport();
    };
  }, [box, toasts, modalOpen]);
}

/**
 * 操作通知：门户到 body，不属于任何一页的布局。
 * 四周至少 16px，底边按此刻看得见的底栏实测（见 layoutToasts）；堆栈限高，超出时在里面滚动，每一条都能读完、点“撤销”与关闭；
 * 对话框里的通知可见。页面已有的通知留在遮罩后，不能挡住对话框的操作。
 */
export function Toasts(): ReactNode {
  const t = useT();
  const all = useStore(store, (s) => s.toasts);
  const dialog = useStore(store, activeDialog);
  const local = dialog ? all.filter((toast) => toast.dialog === dialog) : [];
  const background = dialog !== undefined && local.length === 0;
  const toasts = local.length > 0 ? local : all;
  const box = useRef<HTMLDivElement>(null);
  const newest = toasts.at(-1)?.id;
  useToastLayout(box, toasts, dialog !== undefined);

  // 新来的一条出现时，堆栈若在滚动：让这条的开头露出来（读得完的短通知则贴底显示全）。
  useLayoutEffect(() => {
    const el = box.current;
    const item = el?.lastElementChild;
    if (!el || !(item instanceof HTMLElement) || !el.hasAttribute("data-overflow")) return;
    el.scrollTop = item.offsetHeight >= el.clientHeight ? item.offsetTop : el.scrollHeight - el.clientHeight;
  }, [newest]);

  return createPortal(
    <div ref={box} className="toasts" data-background={background ? "" : undefined} inert={background} role="region" aria-label={t("toast.region")}>
      {toasts.map((toast) => (
        <div key={toast.id} className="toast" data-tone={toast.tone} role={toast.tone === "error" ? "alert" : "status"}>
          <Icon name={TOAST_ICON[toast.tone]} size={15} strokeWidth={toast.tone === "success" ? 2.2 : 1.7} />
          <span className="toast-text">{toast.text}</span>
          {toast.action ? <ToastAction id={toast.id} action={toast.action} /> : null}
          <button type="button" className="icon-btn icon-btn--bare" aria-label={t("common.dismiss")} onClick={() => dismissToast(toast.id)}>
            <Icon name="close" size={13} strokeWidth={2} />
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
