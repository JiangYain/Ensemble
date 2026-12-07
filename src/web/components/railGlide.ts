import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * 左侧栏选中行的那一块实色底：只有一块（会话行另有一块），选中换到哪一行，它就从旧位置平滑滑到新位置，位置与高度一起过渡，
 * 而不是旧行淡出、新行淡入。它是两个选中态的实色块本身（色值逐值一致、直角、通栏），选中行自己不再画底。
 *
 * 放在 DOM 的哪里：
 * - 滚动区（.rail-scroll）里的行：滑块是滚动区自己的子元素，坐标取滚动内容的坐标，跟着内容原生滚动、被滚动区原生裁切，
 *   所以滚动时不靠脚本追赶，也不会错位。
 * - “全部活跃 / 全部空间”（.rail-views）两个不滚动的行：滑块在 .rail-nav 一层，取栏坐标。
 * - 跨两种区域的切换（例如从“全部空间”到某个 Main Agent）：由栏一层的滑块走完全程（此时起点终点都得完整看得见），
 *   走完后在同一个任务里把底交给滚动区里的那一块。
 * 滑块都在文字与图标之下（靠文档顺序：滑块的容器排在最前，各行都是定位元素，见 workspace.css），悬停浅色块、焦点环、右键菜单的外观照旧。
 *
 * 怎么动：滑块静止时就是选中行真实位置上的一块底（布局属性 left / top / width / height，与行自己画底逐像素相同）；
 * 换选中时先把它放在起点，结算一次，再把这四个布局属性设成终点，让样式里的过渡去走。位置与高度同一条缓动，边缘线性过渡，不过冲；
 * 起止干净，过渡结束就已经在终点，不留任何收尾状态。时长与缓动取样式里的 --dur / --ease-out，不在这里写数。
 * 不用 transform / opacity 这类“合成器动画”：量过，一旦滑块成了动画图层，压在它上面的每一行文字都要被抬成独立图层，
 * 抗锯齿从 LCD 变成灰度，动画开始与结束的两个瞬间整栏文字会“变细再变回来”。动布局属性不改变图层，文字始终是静止时那一份。
 * 代价是动画在主线程上走，不像合成器动画那样不受主线程卡顿影响；这块底很小，每帧只是重画一小块。
 *
 * 什么时候不动：只有“用户切换了选中的行”才滑（选中换了，并且刚有过鼠标 / 触摸 / 按键，见 GLIDE_INTENT_MS）。首次出现、选中行刚被挂上、
 * 页面刚打开时自动选定某个空间、布局变化（数据刷新、窗口缩放、展开 / 收起、增删行、字体到位）都直接到位，不播动画。
 * 减弱动效时同样直接到位。一程太远（超过 GLIDE_MAX_DISTANCE）也直接到位，不让滑块飞一大段。
 * 没有选中行时滑块不显示（display: none），也不撑出滚动区的滚动范围。
 */

/** 滑块一程最多走多远（px）。约 6 个 Main Agent 条目的高度：再远就是另一个区域，滑过去反而像飞，直接落位更安静。 */
export const GLIDE_MAX_DISTANCE = 320;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 选中行的身份：同一行换了位置不算换了选中。 */
interface Slot {
  key: string;
  /** 行在滚动区里（坐标是滚动内容的坐标）；否则在栏一层（坐标是栏的坐标）。 */
  scroll: boolean;
  box: Box;
}

interface Flight {
  el: HTMLElement;
  /** 只清理过渡的现场，不做收尾。 */
  stop: () => void;
}

interface Track {
  /** 这一条轨道要跟随的选中行。 */
  selector: string;
  slot: Slot | undefined;
  flight: Flight | undefined;
  /** 选中行在滚动区里时用的滑块。 */
  inScroll: HTMLElement;
  /** 选中行在栏一层时用的滑块；没有（会话行只在滚动区里）就不能跨区。 */
  inNav: HTMLElement | undefined;
}

/** 一次量取用到的几个包围盒（视口坐标）：两个定位容器（滑块的坐标原点）与滚动区本身（裁切范围）。 */
interface Frame {
  navHost: DOMRect;
  scrollHost: DOMRect;
  scroll: DOMRect;
}

export interface GlideParts {
  nav: HTMLElement;
  scroll: HTMLElement;
  /** 栏一层的滑块（Main Agent 条目与两个范围共用的那一块的“栏级”副本）。 */
  trail: HTMLElement;
  /** 滚动区里的条目滑块。 */
  item: HTMLElement;
  /** 滚动区里的会话行滑块。 */
  sibling: HTMLElement;
}

const EPSILON = 0.5;

/**
 * 用户在页面上按下鼠标 / 触摸 / 点击 / 按键之后这么久（毫秒）之内发生的选中变化，才算“用户切换”、才滑；
 * 其余（页面刚打开、数据到达后自动选定某个空间、外部导航）直接到位。量到过：首次加载时选中会从“全部空间”自己跳到第一个 Main Agent，
 * 不能让滑块在这时飞过去。输入到渲染之间隔不了多久，这个窗口给得宽，误判的代价只是多滑一次。
 */
export const GLIDE_INTENT_MS = 1200;
const INTENT_EVENTS = ["pointerdown", "keydown", "click"] as const;

/** 过渡的是这四个布局属性；它们同时开始、同时结束，任何一个的 transitionend 都是整程的结束。 */
const GLIDE_PROPERTIES = new Set(["left", "top", "width", "height"]);

const sameBox = (a: Box, b: Box): boolean =>
  Math.abs(a.left - b.left) < 0.001 && Math.abs(a.top - b.top) < 0.001 && Math.abs(a.width - b.width) < 0.001 && Math.abs(a.height - b.height) < 0.001;

const fromRect = (r: { left: number; top: number; width: number; height: number }): Box => ({ left: r.left, top: r.top, width: r.width, height: r.height });

/** 视口坐标 → 栏坐标（原点是栏一层的定位容器）。 */
const intoNav = (f: Frame, r: Box): Box => ({ left: r.left - f.navHost.left, top: r.top - f.navHost.top, width: r.width, height: r.height });
/** 视口坐标 → 滚动内容坐标（原点是滚动区里的定位容器，它随内容滚动，所以不用另算滚动了多少）。 */
const intoContent = (f: Frame, r: Box): Box => ({ left: r.left - f.scrollHost.left, top: r.top - f.scrollHost.top, width: r.width, height: r.height });
/** 滚动内容坐标 → 栏坐标（按此刻的滚动位置）。 */
const contentToNav = (f: Frame, b: Box): Box => ({
  left: b.left + f.scrollHost.left - f.navHost.left,
  top: b.top + f.scrollHost.top - f.navHost.top,
  width: b.width,
  height: b.height,
});

/** 栏坐标里的一块是否整个落在滚动区的可视范围内（被滚动区裁掉一部分的不算）。 */
const visibleInScroll = (f: Frame, b: Box): boolean => {
  const top = f.scroll.top - f.navHost.top;
  return b.top >= top - EPSILON && b.top + b.height <= top + f.scroll.height + EPSILON;
};

/** 起点与终点之间最远的一条边走了多远。 */
const distance = (a: Box, b: Box): number => Math.max(Math.abs(a.top - b.top), Math.abs(a.top + a.height - (b.top + b.height)));

/** 选中行的身份：Main Agent 的 key + 行标识（条目、会话行）或范围名（两个范围）。 */
function keyOf(row: HTMLElement): string {
  const origin = row.closest<HTMLElement>(".rail-entry")?.dataset["railOrigin"] ?? "";
  return `${origin}|${row.dataset["railRow"] ?? row.dataset["railView"] ?? ""}`;
}

const prefersReducedMotion = (): boolean => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** 计算样式里的过渡时长（毫秒）；读不到就当没有过渡。 */
function transitionMs(el: HTMLElement): number {
  const first = getComputedStyle(el).transitionDuration.split(",")[0]?.trim() ?? "";
  const value = Number.parseFloat(first);
  if (!Number.isFinite(value)) return 0;
  return first.endsWith("ms") ? value : value * 1000;
}

export class RailGlide {
  private readonly tracks: Track[];
  private readonly laid = new WeakMap<HTMLElement, Box>();
  private readonly observer: ResizeObserver | undefined;
  private watched = new Set<Element>();
  private disposed = false;

  /** 两个定位容器：滑块的 left / top 都是相对它们的。 */
  private readonly navHost: HTMLElement;
  private readonly scrollHost: HTMLElement;

  /** 最近一次用户输入的时刻。 */
  private lastInput = Number.NEGATIVE_INFINITY;
  private readonly onInput = (): void => {
    this.lastInput = this.clock();
  };

  constructor(
    private readonly parts: GlideParts,
    private readonly reduced: () => boolean = prefersReducedMotion,
    private readonly clock: () => number = () => performance.now(),
  ) {
    for (const type of INTENT_EVENTS) document.addEventListener(type, this.onInput, { capture: true, passive: true });
    this.navHost = parts.trail.parentElement ?? parts.nav;
    this.scrollHost = parts.item.parentElement ?? parts.scroll;
    this.tracks = [
      { selector: ".rail-item[data-active]", slot: undefined, flight: undefined, inScroll: parts.item, inNav: parts.trail },
      { selector: ".rail-sibling[data-active]", slot: undefined, flight: undefined, inScroll: parts.sibling, inNav: undefined },
    ];
    // 没有 ResizeObserver 的环境（测试）只在渲染之后量；有的话，布局在 React 之外变了（窗口缩放、字体到位、滚动条出现）也跟着量。
    this.observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => this.sync());
  }

  /** 让滑块贴着选中行。每次渲染之后、以及布局变了之后调用；选中没换、行没动时什么也不做。 */
  sync(): void {
    if (this.disposed) return;
    const { nav, scroll } = this.parts;
    const rows = this.tracks.map((track) => nav.querySelector<HTMLElement>(track.selector));
    if (rows.some((row) => row) || this.tracks.some((track) => track.slot)) {
      const frame: Frame = {
        navHost: this.navHost.getBoundingClientRect(),
        scrollHost: this.scrollHost.getBoundingClientRect(),
        scroll: scroll.getBoundingClientRect(),
      };
      this.tracks.forEach((track, index) => this.follow(track, rows[index] ?? null, frame));
    }
    this.watch();
  }

  dispose(): void {
    this.disposed = true;
    for (const type of INTENT_EVENTS) document.removeEventListener(type, this.onInput, { capture: true });
    for (const track of this.tracks) this.stop(track);
    this.observer?.disconnect();
    this.watched.clear();
  }

  private watch(): void {
    const observer = this.observer;
    if (!observer) return;
    const { nav, scroll } = this.parts;
    const next = new Set<Element>([nav, scroll]);
    for (const container of [nav, scroll]) {
      for (const child of container.children) if (!child.classList.contains("rail-glide-host")) next.add(child);
    }
    for (const el of this.watched) if (!next.has(el)) observer.unobserve(el);
    // 取边框盒：只看内容盒的话，内边距 / 边框变了（行被推开）它不会通知。
    for (const el of next) if (!this.watched.has(el)) observer.observe(el, { box: "border-box" });
    this.watched = next;
  }

  private follow(track: Track, row: HTMLElement | null, frame: Frame): void {
    if (!row) {
      this.clear(track);
      return;
    }
    const scroll = this.parts.scroll.contains(row);
    if (!scroll && !track.inNav) {
      this.clear(track);
      return;
    }
    const viewport = fromRect(row.getBoundingClientRect());
    const slot: Slot = { key: keyOf(row), scroll, box: scroll ? intoContent(frame, viewport) : intoNav(frame, viewport) };
    const previous = track.slot;
    track.slot = slot;
    if (previous && previous.key === slot.key && previous.scroll === slot.scroll) {
      // 选中的还是这一行：行动了（布局变化）就直接跟过去，不播动画。
      this.rest(track, frame);
      return;
    }
    this.change(track, previous, frame);
  }

  /** 选中换了一行：能滑就滑，否则直接落位。 */
  private change(track: Track, previous: Slot | undefined, frame: Frame): void {
    const slot = track.slot!;
    const flight = track.flight;
    // 起点是滑块此刻看得见的位置（飞到一半又换了选中，就从半路接着滑）。
    const flyingInScroll = flight ? flight.el === track.inScroll : previous?.scroll === true;
    let fromContent: Box | undefined;
    let fromNav: Box | undefined;
    if (flight) {
      const viewport = fromRect(flight.el.getBoundingClientRect());
      fromNav = intoNav(frame, viewport);
      if (flyingInScroll) fromContent = intoContent(frame, viewport);
    } else if (previous) {
      fromContent = previous.scroll ? previous.box : undefined;
      fromNav = previous.scroll ? contentToNav(frame, previous.box) : previous.box;
    }
    this.stop(track);

    if (!fromNav || this.reduced() || this.clock() - this.lastInput > GLIDE_INTENT_MS) {
      this.rest(track, frame);
      return;
    }
    const toNav = slot.scroll ? contentToNav(frame, slot.box) : slot.box;

    if (slot.scroll && flyingInScroll && fromContent) {
      // 同在滚动区里：滚动区自己的滑块走完全程，被它原生裁切。
      if (distance(fromContent, slot.box) > GLIDE_MAX_DISTANCE) {
        this.rest(track, frame);
        return;
      }
      this.hide(track.inNav);
      this.place(track.inScroll, slot.box);
      this.glide(track, track.inScroll, fromContent, slot.box);
      return;
    }

    const trail = track.inNav;
    const reachable = (flyingInScroll ? visibleInScroll(frame, fromNav) : true) && (slot.scroll ? visibleInScroll(frame, toNav) : true);
    if (!trail || !reachable || distance(fromNav, toNav) > GLIDE_MAX_DISTANCE) {
      this.rest(track, frame);
      return;
    }
    // 跨区（或栏一层的两行之间）：栏一层的滑块走完全程，终点是滚动区里的行时，走完再把底交给滚动区的滑块。
    this.hide(track.inScroll);
    this.place(trail, toNav);
    this.glide(track, trail, fromNav, toNav, () => {
      if (!track.slot?.scroll) return;
      this.place(track.inScroll, track.slot.box);
      this.hide(trail);
    });
  }

  /** 直接到位：当前选中行对应的那一块贴着它，别的块收起；正在过渡的也只更新终点。 */
  private rest(track: Track, frame: Frame): void {
    const slot = track.slot;
    if (!slot) return;
    const target = slot.scroll ? track.inScroll : track.inNav;
    if (!target) return;
    const flight = track.flight;
    if (flight && flight.el !== target) {
      // 过桥途中布局变了：飞行的栏级滑块跟着新的终点，交接时再把滚动区里的那一块放上去。
      this.place(flight.el, slot.scroll ? contentToNav(frame, slot.box) : slot.box);
      return;
    }
    this.place(target, slot.box);
    for (const other of [track.inScroll, track.inNav]) if (other && other !== target && other !== flight?.el) this.hide(other);
  }

  private clear(track: Track): void {
    this.stop(track);
    track.slot = undefined;
    this.hide(track.inScroll);
    this.hide(track.inNav);
  }

  private place(el: HTMLElement, box: Box): void {
    const laid = this.laid.get(el);
    if (!laid || !sameBox(laid, box)) {
      el.style.left = `${box.left}px`;
      el.style.top = `${box.top}px`;
      el.style.width = `${box.width}px`;
      el.style.height = `${box.height}px`;
      this.laid.set(el, box);
    }
    if (!el.hasAttribute("data-show")) el.setAttribute("data-show", "");
  }

  private hide(el: HTMLElement | undefined): void {
    if (!el) return;
    if (el.hasAttribute("data-show")) el.removeAttribute("data-show");
    this.laid.delete(el);
  }

  /** 把滑块放在起点、结算一次，再把位置与大小设成终点，让样式里的过渡去走；结束时关掉过渡，做交接。 */
  private glide(track: Track, el: HTMLElement, from: Box, to: Box, done?: () => void): void {
    if (sameBox(from, to)) {
      done?.();
      return;
    }
    el.removeAttribute("data-moving");
    this.place(el, from);
    void el.offsetWidth; // 先把起点结算掉，下面的变化才会被当作过渡
    el.setAttribute("data-moving", "");
    this.place(el, to);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => {
      el.removeEventListener("transitionend", onEnd);
      if (timer !== undefined) clearTimeout(timer);
      el.removeAttribute("data-moving");
    };
    const finish = (): void => {
      if (track.flight?.el !== el) return;
      track.flight = undefined;
      stop();
      done?.();
    };
    const onEnd = (event: Event): void => {
      if (event.target === el && GLIDE_PROPERTIES.has((event as TransitionEvent).propertyName)) finish();
    };
    // 只听 transitionend，不听 transitioncancel：滑动途中改点另一行，被换掉的那段过渡会晚一帧发来 transitioncancel，
    // 落在新一程刚挂上的监听上，会把新的一程当场收尾（量到过）。
    el.addEventListener("transitionend", onEnd);
    track.flight = { el, stop };
    // 过渡没有真正跑起来（被打断、元素不可见、样式里没有过渡）时 transitionend 不会来：按样式里的时长兜底收尾。
    timer = setTimeout(finish, transitionMs(el) + 80);
  }

  private stop(track: Track): void {
    const flight = track.flight;
    if (!flight) return;
    track.flight = undefined;
    flight.stop();
  }
}

export interface RailGlideRefs {
  nav: RefObject<HTMLElement | null>;
  scroll: RefObject<HTMLDivElement | null>;
  trail: RefObject<HTMLSpanElement | null>;
  item: RefObject<HTMLSpanElement | null>;
  sibling: RefObject<HTMLSpanElement | null>;
}

/** 把五个节点交给 RailGlide，并在每次渲染之后让滑块贴着选中行（见文件头的说明）。节点由调用方挂在 JSX 里。 */
export function useRailGlide(): RailGlideRefs {
  const refs: RailGlideRefs = {
    nav: useRef<HTMLElement>(null),
    scroll: useRef<HTMLDivElement>(null),
    trail: useRef<HTMLSpanElement>(null),
    item: useRef<HTMLSpanElement>(null),
    sibling: useRef<HTMLSpanElement>(null),
  };
  const glide = useRef<RailGlide | undefined>(undefined);
  useLayoutEffect(() => {
    const { nav, scroll, trail, item, sibling } = refs;
    if (!nav.current || !scroll.current || !trail.current || !item.current || !sibling.current) return;
    const created = new RailGlide({ nav: nav.current, scroll: scroll.current, trail: trail.current, item: item.current, sibling: sibling.current });
    glide.current = created;
    return () => {
      created.dispose();
      glide.current = undefined;
    };
    // 节点在整个生命周期里不变：只在挂载与卸载时建、拆。
  }, []);
  // 不带依赖：每次渲染之后都量一遍（选中没换、行没动时是空操作）。必须在绘制之前，滑块才不会晚一帧。
  useLayoutEffect(() => {
    glide.current?.sync();
  });
  return refs;
}
