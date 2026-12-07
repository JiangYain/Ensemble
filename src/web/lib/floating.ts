import {
  autoUpdate,
  computePosition,
  flip,
  hide,
  offset,
  shift,
  size,
  type MiddlewareState,
  type Placement,
  type Rect,
  type VirtualElement,
} from "@floating-ui/dom";

/**
 * 浮层（通用菜单、快速切换器范围菜单、全局工具提示）共用的定位层，建在 `@floating-ui/dom` 上。
 * - 四边：浮层距可见视口的每一条边、距它所避开的每一条固定栏都至少留 `SAFE_MARGIN`；
 * - 避栏：按触发元素所在位置实测屏幕上的固定栏（见 `FIXED_BARS`），只扣掉与浮层水平范围真正相交的栏，别的列的空间照旧可用；
 *   触发元素就在栏里时，这条栏不扣（栏内的按钮自然从栏的外侧一边展开）；对话框里的触发元素不避栏，模态遮罩盖满窗口；
 * - 翻转与限高：先下后上（或先上后下），放不下就取空间大的一侧；超高时限制 `maxHeight`、超宽时限制 `maxWidth`，由浮层自己内部滚动；
 * - 持续跟踪：打开期间用 `autoUpdate` 跟随窗口缩放、祖先滚动、触发元素与浮层自身的尺寸变化；
 *   画布相机的缩放平移是 transform，不产生滚动或尺寸事件，要打开 `animationFrame` 逐帧核对；
 * - 锚点被遮：触发元素完全滚出它的裁剪祖先、或完全落在某条固定栏下面时，报告 `hidden`，由调用方淡出收起。
 * 本文件不依赖 React，几何一律写回元素的 style；调用方只管 `onPosition` 里要不要显示、要不要收起。
 */

/** 浮层距可见视口四边、以及距所避开的栏至少留的空隙（CSS px）。 */
export const SAFE_MARGIN = 16;
/** 按钮与它弹出的浮层之间的空隙。 */
export const FLOAT_GAP = 8;
/** 浮层淡出收起的时长，与 controls.css 里 .menu 的不透明度过渡一致。 */
export const LEAVE_MS = 140;

/**
 * 会占去可见空间的固定栏或粘性栏：窄屏顶栏、概览与列表的页头、聚焦页的头部卡片与窄屏标签栏、底部输入区、
 * 画布右下角的比例尺与多选时出现的对齐条。别的界面部件要让浮层避开自己时，给它加 `data-float-bar`。
 */
export const FIXED_BARS = [".ws-topbar", ".ws-head", ".focus-head", ".focus .tabs", ".composer", ".canvas-scale", ".arrange", "[data-float-bar]"].join(",");

/** 浮层的触发元素放在画布相机的变换层里：相机缩放、平移不会产生滚动事件，要逐帧核对位置。 */
export const SCENE_WORLD = ".scene-world";

interface Edges {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** 当前可见视口（计入软键盘与双指缩放造成的可视区缩小）；取不到可视视口时用布局视口。 */
export function visibleViewport(): Rect {
  let x = 0;
  let y = 0;
  let width = window.innerWidth;
  let height = window.innerHeight;
  const visual = window.visualViewport;
  if (visual && visual.width > 0 && visual.height > 0) {
    x = visual.offsetLeft;
    y = visual.offsetTop;
    width = Math.min(width, visual.width);
    height = Math.min(height, visual.height);
  }
  return { x, y, width, height };
}

/**
 * 右键的虚拟锚点：零尺寸的一个点。传入 `context`（点所在的行或节点）时，点按它在 `context` 里的相对位置跟着走——
 * 行随布局移动、节点随画布缩放时，菜单仍指着同一处；`autoUpdate` 也据此找到该监听哪些滚动祖先、按哪些裁剪祖先判断遮挡。
 * `context` 已经量不出尺寸（摘下来了、被隐藏）时，退回按下去那一刻的点。
 */
export function pointReference(x: number, y: number, context?: Element): VirtualElement {
  const rectAt = (px: number, py: number) => ({ x: px, y: py, left: px, top: py, right: px, bottom: py, width: 0, height: 0 });
  const origin = context?.getBoundingClientRect();
  const fractionX = origin && origin.width > 0 ? (x - origin.left) / origin.width : 0;
  const fractionY = origin && origin.height > 0 ? (y - origin.top) / origin.height : 0;
  const tracks = origin !== undefined && origin.width > 0 && origin.height > 0;
  return {
    ...(context ? { contextElement: context } : {}),
    getBoundingClientRect() {
      if (context && tracks) {
        const now = context.getBoundingClientRect();
        if (now.width > 0 && now.height > 0) return rectAt(now.left + fractionX * now.width, now.top + fractionY * now.height);
      }
      return rectAt(x, y);
    },
  };
}

function contextOf(reference: Element | VirtualElement): Element | null {
  return reference instanceof Element ? reference : (reference.contextElement ?? null);
}

/** 屏幕上现在占着位置的固定栏（可见、与可见视口相交、不是触发元素自己所在的栏）。 */
function collectBars(context: Element | null, view: Rect): Edges[] {
  if (context?.closest(".overlay")) return [];
  const bars: Edges[] = [];
  for (const bar of document.querySelectorAll<HTMLElement>(FIXED_BARS)) {
    if (context && bar.contains(context)) continue;
    const rect = bar.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    if (rect.bottom <= view.y || rect.top >= view.y + view.height || rect.right <= view.x || rect.left >= view.x + view.width) continue;
    bars.push({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
  }
  return bars;
}

/**
 * 浮层水平范围 `[from, to]` 内的可用区域：可见视口扣掉与这个范围相交的栏。中线在视口上半的栏扣上沿，其余扣下沿。
 * 栏把空间吃得不剩可用高度（窄屏的头部加标签加输入区）时，不再避栏，退回整个可见视口：宁可盖住栏，也不要让浮层没有地方放。
 */
function areaOf(view: Rect, bars: readonly Edges[], from: number, to: number, minRoom: number): Rect {
  const middle = view.y + view.height / 2;
  let top = view.y;
  let bottom = view.y + view.height;
  for (const bar of bars) {
    if (bar.right <= from || bar.left >= to) continue;
    if ((bar.top + bar.bottom) / 2 < middle) top = Math.max(top, bar.bottom);
    else bottom = Math.min(bottom, bar.top);
  }
  if (bottom - top < minRoom + SAFE_MARGIN * 2) return view;
  return { x: view.x, y: top, width: view.width, height: bottom - top };
}

/** `rect` 整个落在某一条栏的矩形里：栏把它完全盖住了。 */
function covered(rect: Edges & { width: number; height: number }, bars: readonly Edges[]): boolean {
  if (rect.width < 1 || rect.height < 1) return false;
  return bars.some((bar) => rect.left >= bar.left - 0.5 && rect.right <= bar.right + 0.5 && rect.top >= bar.top - 0.5 && rect.bottom <= bar.bottom + 0.5);
}

export interface FloatingPosition {
  /** 落定的方位（翻转之后的）。 */
  placement: Placement;
  /** 触发元素已经看不见（滚出裁剪区、被栏盖住、已摘下）：调用方该收起浮层。 */
  hidden: boolean;
}

export interface TrackOptions {
  reference: Element | VirtualElement;
  floating: HTMLElement;
  placement: Placement;
  /** 与触发元素的间距，缺省 `FLOAT_GAP`。右键的点锚传 0：浮层的角贴着指针。 */
  gap?: number;
  /** 翻转时也换对齐边（点锚：右边放不下就整体翻到指针左边）。按钮菜单靠平移处理水平方向，不要。 */
  flipCrossAxis?: boolean;
  /** 允许沿触发边的方向滑动、盖住锚点以保持在安全区内（点锚用；按钮菜单不许盖住自己的按钮）。 */
  slide?: boolean;
  /** 宽度上限，同时不超过可用宽度（工具提示 340）。 */
  maxWidth?: number;
  /** 可用高度至少要有这么多才值得避栏，缺省 96。 */
  minRoom?: number;
  /** 逐帧核对触发元素的位置：触发元素在画布的 transform 里时用。 */
  animationFrame?: boolean;
  /** 每次定位落定后调用（几何已经写进 floating.style）。 */
  onPosition: (position: FloatingPosition) => void;
}

const snap = (value: number): number => {
  const ratio = window.devicePixelRatio || 1;
  return Math.round(value * ratio) / ratio;
};

/**
 * 在 `floating`（`position: fixed` 的元素）上持续跟踪 `reference`：立即定位一次，之后每逢窗口、祖先滚动、
 * 触发元素或浮层尺寸变化（以及画布相机移动）再定位。定位是异步的，结果直接写进 `floating.style`
 * （left / top，以及放不下时的 maxWidth / maxHeight / minWidth），随后调用 `onPosition`。返回停止跟踪的函数。
 */
export function trackFloating(options: TrackOptions): () => void {
  const { reference, floating, placement } = options;
  const gap = options.gap ?? FLOAT_GAP;
  const minRoom = options.minRoom ?? 96;
  const crossAxis = options.flipCrossAxis === true;
  const slide = options.slide === true;
  const context = contextOf(reference);
  let alive = true;
  let token = 0;

  const update = (): void => {
    const mine = ++token;
    if (reference instanceof Element && !reference.isConnected) {
      options.onPosition({ placement, hidden: true });
      return;
    }
    // 量自然尺寸：先清掉上一轮写下的限制，并放回原点——贴着右缘时，固定定位的收缩宽度会被右边的剩余空间压窄。
    floating.style.left = "0px";
    floating.style.top = "0px";
    floating.style.maxWidth = "";
    floating.style.maxHeight = "";
    floating.style.minWidth = "";

    const view = visibleViewport();
    const bars = collectBars(context, view);
    // 避栏的范围随浮层当前的水平位置变：每个中间件各自按“此刻的 x”取区域。
    const area = (state: MiddlewareState): Rect => areaOf(view, bars, state.x, state.x + state.rects.floating.width, minRoom);
    const detect = (state: MiddlewareState) => ({ boundary: area(state), rootBoundary: view, padding: SAFE_MARGIN });

    computePosition(reference, floating, {
      strategy: "fixed",
      placement,
      middleware: [
        offset(gap),
        flip((state) => ({ ...detect(state), crossAxis, flipAlignment: crossAxis })),
        shift((state) => ({ ...detect(state), crossAxis: slide })),
        size((state) => ({
          ...detect(state),
          apply({ availableWidth, availableHeight, rects }) {
            if (mine !== token) return;
            const room = Math.max(0, availableHeight);
            if (rects.floating.height > room) floating.style.maxHeight = `${Math.floor(room)}px`;
            const cap = Math.min(options.maxWidth ?? Number.POSITIVE_INFINITY, Math.max(0, availableWidth));
            if (rects.floating.width > cap) {
              floating.style.maxWidth = `${Math.floor(cap)}px`;
              floating.style.minWidth = "0px";
            }
          },
        })),
        // 触发元素完全落在它的裁剪祖先之外才算看不见；留 1px 的容差，贴边的零尺寸点锚不会被误判。
        hide({ strategy: "referenceHidden", rootBoundary: view, padding: -1 }),
      ],
    })
      .then(({ x, y, placement: settled, middlewareData }) => {
        if (!alive || mine !== token) return;
        floating.style.left = `${snap(x)}px`;
        floating.style.top = `${snap(y)}px`;
        const anchor = (context ?? reference).getBoundingClientRect();
        const hidden = middlewareData.hide?.referenceHidden === true || covered(anchor, bars);
        options.onPosition({ placement: settled, hidden });
      })
      .catch(() => {
        // 定位引擎出错也要让浮层出现：退到触发元素下方，至少在可见视口之内。
        if (!alive || mine !== token) return;
        const anchor = reference.getBoundingClientRect();
        floating.style.left = `${Math.max(SAFE_MARGIN, anchor.left)}px`;
        floating.style.top = `${Math.max(SAFE_MARGIN, anchor.bottom + gap)}px`;
        options.onPosition({ placement, hidden: false });
      });
  };

  const stop = autoUpdate(reference, floating, update, { animationFrame: options.animationFrame === true });
  return () => {
    alive = false;
    stop();
  };
}

/** 浮层的出场原点：从触发点“长”出来（放在触发元素下方的从上缘长，放在上方的从下缘长）。 */
export function originOf(placement: Placement): string {
  const [side, align] = placement.split("-");
  return `${side === "top" ? "bottom" : "top"} ${align === "end" ? "right" : "left"}`;
}

/**
 * 监听“浮层外面发生了滚动”（捕获阶段，滚动不冒泡）：目标在浮层里面的不算。
 * `wheel` 为 true 时滚轮也算——画布上的滚轮平移、缩放不产生滚动事件。
 */
export function watchOutsideScroll(floating: () => Element | null, onOutside: () => void, options: { wheel?: boolean } = {}): () => void {
  const handler = (event: Event): void => {
    const target = event.target;
    if (target instanceof Node && (floating()?.contains(target) ?? false)) return;
    onOutside();
  };
  window.addEventListener("scroll", handler, true);
  if (options.wheel) window.addEventListener("wheel", handler, { capture: true, passive: true });
  return () => {
    window.removeEventListener("scroll", handler, true);
    if (options.wheel) window.removeEventListener("wheel", handler, true);
  };
}

export interface Leaver {
  /** 淡出，淡出结束后调用 `done`。重复调用只算一次。 */
  leave(): void;
  /** 放弃尚未完成的淡出（浮层卸载时调用）。 */
  cancel(): void;
}

/** 给浮层元素打上 `data-leaving`（样式表里把不透明度过渡到 0、并停用指针），过 `LEAVE_MS` 后再真正收起。 */
export function createLeaver(element: () => Element | null, done: () => void): Leaver {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    leave() {
      if (timer !== undefined) return;
      element()?.setAttribute("data-leaving", "");
      timer = setTimeout(done, LEAVE_MS);
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
