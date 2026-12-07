import { useCallback, useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePresence } from "../lib/presence";
import { dismissMenusForDialog } from "./Menu";

/** 与 overlays.css 里 [data-closing] 的退出动画（0.16s）一致。 */
const EXIT_MS = 160;

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** 背景区域的标记：带它的区域在对话框打开期间整体 inert（样式与脚本都只认这一个属性）。 */
const INERT_MARK = "data-modal-inert";

/**
 * 永远不被锁住的东西：对话框自己的遮罩与面板，以及门户到 body 的活动菜单。
 * 正常情况下它们不带 INERT_MARK；万一哪个标记错位落进它们里面，也不会把正在用的界面锁死。
 */
const NEVER_INERT = '.overlay,[data-menu-popup],[role="menu"]';

let openModals = 0;
/** 对话框打开期间盯着文档：窗口跨过断点、路由切换等让背景里新长出来的区域，也要立刻 inert（否则程序化的焦点能落到遮罩后面）。 */
let watcher: MutationObserver | undefined;

/** 让一个背景区域的 inert 与“现在有没有打开的对话框”及它自己有没有标记一致。 */
function reconcileInert(el: Element): void {
  if (!(el instanceof HTMLElement)) return;
  el.inert = openModals > 0 && el.hasAttribute(INERT_MARK) && el.closest(NEVER_INERT) === null;
}

function onBackgroundMutations(records: readonly MutationRecord[]): void {
  for (const record of records) {
    if (record.type === "attributes") {
      // 标记被加上或去掉（例如连接状态提示在“浮动”与“内联”之间换位）：inert 跟着标记走，去掉标记的区域不能留着 inert。
      reconcileInert(record.target as Element);
      continue;
    }
    for (const node of record.addedNodes) {
      if (!(node instanceof Element)) continue;
      // 只动带标记的区域：别的新节点不是背景区域，不去碰它们的 inert。
      if (node.hasAttribute(INERT_MARK)) reconcileInert(node);
      for (const inner of node.querySelectorAll(`[${INERT_MARK}]`)) reconcileInert(inner);
    }
  }
}

function watchBackground(): void {
  if (watcher || typeof MutationObserver === "undefined") return;
  watcher = new MutationObserver(onBackgroundMutations);
  watcher.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: [INERT_MARK] });
}

function unwatchBackground(): void {
  if (!watcher) return;
  // 还没来得及处理的变动按“已无对话框”收尾：去掉标记的区域也要恢复。
  const pending = watcher.takeRecords();
  watcher.disconnect();
  watcher = undefined;
  onBackgroundMutations(pending);
}

/** 对话框打开期间，让带 data-modal-inert 的背景区域整体不可聚焦、不进入无障碍树（提示通知区不受影响）；期间新挂载的背景区域同样处理。 */
function setBackgroundInert(on: boolean): void {
  openModals = Math.max(0, openModals + (on ? 1 : -1));
  for (const el of document.querySelectorAll(`[${INERT_MARK}]`)) reconcileInert(el);
  if (openModals > 0) watchBackground();
  else unwatchBackground();
}

/** 正在显示的对话框（退出动画期间不算），最后一个是最上层。 */
const shown: Array<() => void> = [];

/**
 * 焦点丢到 body 上时（刚按过的按钮随即被禁用或移除），面板自己的 onKeyDown 收不到按键，Esc 就关不掉对话框：
 * 这里兜底关最上层的那个。面板里处理过的 Esc（含筛选框先清字、菜单先收起）都已 preventDefault，不会重复。
 */
function closeTopOnEscape(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
  event.preventDefault();
  shown[shown.length - 1]?.();
}

/** 可见窗口之外、被软键盘、缩放或浏览器工具条盖住的四边（px，相对布局视口）。 */
export interface ViewportInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const NO_INSETS: ViewportInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** 1px 以内的差是取整误差，不当作被遮住（否则面板会被推到半个像素上去）。 */
const snap = (value: number): number => (value > 1 ? Math.round(value) : 0);

/**
 * 当前可见视口（window.visualViewport）相对布局视口的四边内缩：遮罩铺满布局视口，面板与通知要以“看得见的那块”为界。
 * 没有 visualViewport（旧浏览器、测试环境）或没有被遮挡时全是 0。
 */
export function visibleInsets(): ViewportInsets {
  if (typeof window === "undefined") return NO_INSETS;
  const viewport = window.visualViewport;
  if (!viewport) return NO_INSETS;
  const root = document.documentElement;
  const width = root.clientWidth || window.innerWidth;
  const height = root.clientHeight || window.innerHeight;
  return {
    top: snap(viewport.offsetTop),
    left: snap(viewport.offsetLeft),
    right: snap(width - viewport.offsetLeft - viewport.width),
    bottom: snap(height - viewport.offsetTop - viewport.height),
  };
}

/** 让 `callback` 在可见视口变化时（软键盘弹出、缩放、平移）被调用；返回取消函数。没有 visualViewport 时什么都不做。 */
export function onVisibleViewportChange(callback: () => void): () => void {
  const viewport = typeof window === "undefined" ? null : window.visualViewport;
  if (!viewport) return () => undefined;
  viewport.addEventListener("resize", callback);
  viewport.addEventListener("scroll", callback);
  return () => {
    viewport.removeEventListener("resize", callback);
    viewport.removeEventListener("scroll", callback);
  };
}

export interface ScrollEdges {
  /** 正文已经滚过了上沿：上沿有内容被遮在固定的头后面。 */
  top: boolean;
  /** 正文下面还有没读到的内容：下沿有内容被遮在固定的尾后面。 */
  bottom: boolean;
}

export interface ModalScrollProps extends Omit<HTMLAttributes<HTMLDivElement>, "onScroll"> {
  children: ReactNode;
}

/**
 * 对话框里“可收缩、自己滚动”的正文：放在固定的头（.modal-head）与固定的尾（.modal-foot）之间，
 * 对话框矮了，缩的是它，滚的也是它——头与尾始终可见，面板自己不滚（面板 overflow: hidden，聚焦按钮时浏览器就没有东西可滚）。
 * 内容滚过上沿 / 下面还有内容时，上 / 下沿各出现一条 1px 的发丝线（data-edge-top / data-edge-bottom，线本身画在 overlays.css 的 .modal-scroll 伪元素上），
 * 不滚动时两块之间只有留白。尺寸由样式决定；这里只量滚动状态：滚动、自身尺寸与内容尺寸变化时重新量。
 * 摆放要求：父级是纵向 flex 容器且 min-height: 0（样式里的 .modal-frame）。
 */
export function ModalScroll({ className, children, ...rest }: ModalScrollProps): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<ScrollEdges>({ top: false, bottom: false });

  const measure = useCallback((): void => {
    const el = ref.current;
    if (!el) return;
    const top = el.scrollTop > 0.5;
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop > 1;
    setEdges((previous) => (previous.top === top && previous.bottom === bottom ? previous : { top, bottom }));
  }, []);

  // 每次渲染后量一次（内容换了、语言换了）；这一步很便宜，且在绘制之前，线不会晚一帧才出现。
  useLayoutEffect(measure);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (inner.current) observer.observe(inner.current);
    return () => observer.disconnect();
  }, [measure]);

  return (
    <div
      {...rest}
      ref={ref}
      className={className ? `modal-scroll ${className}` : "modal-scroll"}
      data-edge-top={edges.top ? "" : undefined}
      data-edge-bottom={edges.bottom ? "" : undefined}
      onScroll={measure}
    >
      <div ref={inner} className="modal-scroll-inner">
        {children}
      </div>
    </div>
  );
}

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  label: string;
  width?: number;
  children: ReactNode;
  /** 打开时优先聚焦的元素（选择器）；缺省聚焦第一个可聚焦元素。 */
  initialFocus?: string;
}

/**
 * 对话框：门户渲染、背景遮罩、焦点圈定与归还、Esc 与点击遮罩关闭、退出动画。
 * 面板与可见窗口四边至少留 16px，总高不超过可见高度 − 32px（见 overlays.css；软键盘、缩放造成的可见视口变化由这里写进 --vv-*）；
 * 遮罩照常铺满整个窗口。面板自身不滚动：内容多时由调用方用 .modal-frame / .modal-head / ModalScroll / .modal-foot 排成“固定头、可滚正文、固定尾”。
 */
export function Modal({ open, onClose, label, width, children, initialFocus }: ModalProps): ReactNode {
  // present = open || 退出动画保留：open 变真的那一次渲染面板就已经挂上。
  const { present, closing } = usePresence(open, EXIT_MS);
  const overlayRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  // 副作用运行时面板已经提交、ref 已就位，所以先记下触发处，再直接把焦点交进面板，不依赖任何一帧。
  // 不能用 useLayoutEffect：它的清理发生在提交的变更阶段，随后 React 会把焦点“恢复”到提交前聚焦的元素——
  // 退出动画期间面板还在文档里，归还给触发处的焦点会被这一步抢回面板。
  useEffect(() => {
    if (!open) return;
    dismissMenusForDialog();
    returnFocus.current = document.activeElement as HTMLElement | null;
    setBackgroundInert(true);
    const panel = panelRef.current;
    const target = (initialFocus ? panel?.querySelector<HTMLElement>(initialFocus) : null) ?? panel?.querySelector<HTMLElement>(FOCUSABLE) ?? panel;
    // 初始聚焦不滚动：面板自己不滚，聚焦底部的按钮（确认框的“取消”）不能把标题和正文开头顶出可见区。
    target?.focus({ preventScroll: true });
    return () => {
      // 先解除背景的 inert，再把焦点还回去，否则元素还不可聚焦。
      setBackgroundInert(false);
      const el = returnFocus.current;
      if (el && el.isConnected) el.focus();
    };
  }, [open, initialFocus]);

  // 遮罩铺满布局视口，面板要落在“看得见的那块”里：软键盘弹出、双指缩放、平移时把被遮住的四边写成 --vv-*（样式把它们加进 16px 的安全边距）。
  useEffect(() => {
    if (!present) return;
    const overlay = overlayRef.current;
    if (!overlay) return;
    const apply = (): void => {
      const insets = visibleInsets();
      for (const side of ["top", "right", "bottom", "left"] as const) overlay.style.setProperty(`--vv-${side}`, `${insets[side]}px`);
    };
    apply();
    window.addEventListener("resize", apply);
    const stop = onVisibleViewportChange(apply);
    return () => {
      window.removeEventListener("resize", apply);
      stop();
    };
  }, [present]);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const close = (): void => closeRef.current();
    shown.push(close);
    if (shown.length === 1) document.addEventListener("keydown", closeTopOnEscape);
    return () => {
      shown.splice(shown.indexOf(close), 1);
      if (shown.length === 0) document.removeEventListener("keydown", closeTopOnEscape);
    };
  }, [open]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent): void => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.stopPropagation();
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      // tabIndex < 0 的元素（roving tabindex 里没被选中的那几项）按不到 Tab，不能当作“第一个/最后一个”，否则圈定会在它们那里漏掉。
      const nodes = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((node) => (node.offsetParent !== null && node.tabIndex >= 0) || node === document.activeElement);
      if (nodes.length === 0) {
        event.preventDefault();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    },
    [onClose],
  );

  if (!present) return null;
  return createPortal(
    <div ref={overlayRef} className="overlay" data-closing={closing ? "" : undefined} onKeyDown={onKeyDown}>
      <div className="overlay-backdrop" onClick={onClose} aria-hidden="true" />
      <div ref={panelRef} className="overlay-panel" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} style={width ? { width } : undefined}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
