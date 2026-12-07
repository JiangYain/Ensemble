import { useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * 分段控件（.segmented，单选组）里选中那一格下面的实色块：槽里只有一块，选中换到哪一格，它就从旧格平滑滑到新格，位置与宽度同一条缓动，
 * 而不是旧格熄灭、新格点亮。选中的按钮自己不画底（背景透明），露出来的就是这一块；它在按钮文字的下面，悬停、焦点环、禁用的外观照旧。
 * 取向与设置窗口导航的灰底（SettingsWindow 的 NavMark）、左侧栏的选中滑块（railGlide）一致：直角、实色、同一组 --dur / --ease-out、不过冲。
 *
 * 用法：作为单选组（带 role="radiogroup" 的 .segmented 元素）的第一个子元素，什么参数也不用传——
 *   <div className="segmented" role="radiogroup">
 *     <SegmentedMark />
 *     <button role="radio" aria-checked={…}>…</button> …
 *   </div>
 * 选中的格取自 aria-checked="true" 的 role="radio"；块取自父元素（不用父元素的 ref：挂载那一次，子组件的 layout effect 先于父元素的 ref 赋值执行）。
 * 它是 <span aria-hidden>，不是按钮：不在 Tab 顺序里，也不会被方向键或读屏当成一个选项。样式在 controls.css（外观由使用处覆盖，设置窗口见 overlays.css）。
 *
 * 怎么动：
 * - 位置取格自己的 offsetLeft / offsetTop / offsetWidth / offsetHeight（相对分段控件本身，不受祖先上的 transform 影响：设置窗口进场时的缩放不会把块量歪），
 *   落成 left / top / width / height 四个布局属性，由样式里的过渡去走。不用 transform：与 railGlide 同理，动画图层会让压在它上面的文字抗锯齿从 LCD 变灰度。
 * - 只有“选中的格换了”才滑（data-glide 打开过渡，再写新位置）；滑动途中再点回去，过渡从当前位置接着走，顺滑衔接。
 * - 首次出现（窗口刚打开、切到这个分区、行刚挂上）直接贴合选中格，首帧就在位置上：位置在绘制之前（layout effect）写好，且那时过渡还没打开，不会从左上角或第一格飞来。
 * - 选中没换、只是格变了（换语言让按钮文案变宽、字体到位、窗口缩放）：关掉过渡，直接贴合新的位置，不慢慢追赶；用 ResizeObserver 跟着量，没有它的环境（测试）只在渲染之后量。
 *   例外：一次滑动刚开始不久（FLIGHT_MS 之内），这时格变了就让过渡接着走向新终点，不把已经滑了一半的动画斩断。
 * - 减弱动效（prefers-reduced-motion: reduce）时直接到位：脚本不打开过渡，样式里的 [data-glide] 也同时关掉（tokens.css 只是把 --dur 压到 1ms，不是 0）。
 * - 没有选中的格、或控件不可见（量出来宽高为 0）时块不显示（display: none），出现时直接落位。
 */

/** 选中的那一格。 */
const SELECTED = '[role="radio"][aria-checked="true"]';
const RADIOS = '[role="radio"]';

/**
 * 一次滑动开始之后多久（毫秒）之内，在没有收到 transitionend 的环境里仍算“正在滑”：大于样式里的 --dur（220ms）并留一点余量。
 * 真实浏览器里过渡一走完，transitionend 当场收起 data-glide 并清掉计时；兜底窗口只防元素中途隐藏等收不到 transitionend 的情形。
 */
export const FLIGHT_MS = 300;

const GLIDE_PROPERTIES = new Set(["left", "top", "width", "height"]);

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const sameBox = (a: Box, b: Box): boolean => a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

const boxOf = (el: HTMLElement): Box => ({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight });

const prefersReducedMotion = (): boolean => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export class SegmentedGlide {
  private readonly observer: ResizeObserver | undefined;
  private watched = new Set<Element>();
  private disposed = false;
  /** 上一次量到的选中格；换了它才算“选中换了”。 */
  private selected: HTMLElement | undefined;
  /** 块此刻（样式上）落在哪里；块不显示时没有。 */
  private laid: Box | undefined;
  /** 最近一次开始滑动（或接着滑）的时刻。 */
  private glidedAt = Number.NEGATIVE_INFINITY;
  private readonly onEnd = (event: Event): void => {
    if (event.target === this.mark && GLIDE_PROPERTIES.has((event as TransitionEvent).propertyName)) {
      this.mark.removeAttribute("data-glide");
      this.glidedAt = Number.NEGATIVE_INFINITY;
    }
  };

  constructor(
    private readonly mark: HTMLElement,
    private readonly group: HTMLElement,
    private readonly reduced: () => boolean = prefersReducedMotion,
    private readonly clock: () => number = () => performance.now(),
  ) {
    // 只听 transitionend，不听 transitioncancel：途中反向时旧一段晚来的 cancel 不能把新一段关掉（与 railGlide 一致）。
    this.mark.addEventListener("transitionend", this.onEnd);
    // 没有 ResizeObserver 的环境（测试）只在渲染之后量；有的话，布局在 React 之外变了（字体到位、窗口缩放）也跟着量。
    this.observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => this.sync());
  }

  /** 让块贴着选中的格。每次渲染之后、以及布局变了之后调用；选中没换、格没动时什么也不做（不打断正在走的过渡）。 */
  sync(): void {
    if (this.disposed) return;
    const radio = this.group.querySelector<HTMLElement>(SELECTED) ?? undefined;
    const previous = this.selected;
    this.selected = radio;
    this.watch();
    if (!radio) {
      this.hide();
      return;
    }
    const box = boxOf(radio);
    if (box.width <= 0 || box.height <= 0) {
      this.hide();
      return;
    }
    const laid = this.laid;
    if (laid && sameBox(laid, box)) return;
    if (laid && previous && previous !== radio && !this.reduced()) {
      this.glide(box);
      return;
    }
    if (laid && previous === radio && this.clock() - this.glidedAt < FLIGHT_MS) {
      // 正在滑的途中格变了：过渡接着走向新终点。
      this.glidedAt = this.clock();
      this.write(box);
      return;
    }
    this.snap(box);
  }

  dispose(): void {
    this.disposed = true;
    this.mark.removeEventListener("transitionend", this.onEnd);
    this.observer?.disconnect();
    this.watched.clear();
  }

  /** 关掉过渡，直接落在 box 上（首次出现、减弱动效、只是格变了）。 */
  private snap(box: Box): void {
    this.mark.removeAttribute("data-glide");
    this.glidedAt = Number.NEGATIVE_INFINITY;
    this.write(box);
  }

  /** 选中换了一格：先把起点结算掉，再打开过渡、写新的位置，让样式里的过渡去走。 */
  private glide(box: Box): void {
    void this.mark.offsetWidth; // 先把起点结算掉，下面的变化才会被当作过渡
    this.mark.setAttribute("data-glide", "");
    this.glidedAt = this.clock();
    this.write(box);
  }

  private write(box: Box): void {
    const style = this.mark.style;
    style.left = `${box.left}px`;
    style.top = `${box.top}px`;
    style.width = `${box.width}px`;
    style.height = `${box.height}px`;
    this.laid = box;
    if (!this.mark.hasAttribute("data-show")) this.mark.setAttribute("data-show", "");
  }

  private hide(): void {
    this.mark.removeAttribute("data-glide");
    this.mark.removeAttribute("data-show");
    this.glidedAt = Number.NEGATIVE_INFINITY;
    this.laid = undefined;
  }

  /** 分段控件本身与每一格都要盯着：任何一格变宽、变窄，选中格的位置与大小都可能跟着变。取边框盒：只看内容盒的话，内边距变了它不会通知。 */
  private watch(): void {
    const observer = this.observer;
    if (!observer) return;
    const next = new Set<Element>([this.group, ...this.group.querySelectorAll(RADIOS)]);
    for (const el of this.watched) if (!next.has(el)) observer.unobserve(el);
    for (const el of next) if (!this.watched.has(el)) observer.observe(el, { box: "border-box" });
    this.watched = next;
  }
}

export function SegmentedMark(): ReactNode {
  const mark = useRef<HTMLSpanElement>(null);
  const glide = useRef<SegmentedGlide | undefined>(undefined);
  useLayoutEffect(() => {
    // 分段控件取自块自己的父元素，不用父元素的 ref：挂载那一次，子组件的 layout effect 先于父元素的 ref 赋值执行，那时 ref 还是 null。
    const block = mark.current;
    const group = block?.parentElement;
    if (!block || !group) return;
    const created = new SegmentedGlide(block, group);
    glide.current = created;
    return () => {
      created.dispose();
      glide.current = undefined;
    };
  }, []);
  // 不带依赖：每次渲染之后都量一遍（选中没换、格没动时是空操作）。必须在绘制之前，块才不会晚一帧。
  // 本组件没有 props，父组件每次渲染都会带着它重渲染，所以选中换了、按钮文案变了的那一次渲染之后，这里一定会跑。
  useLayoutEffect(() => {
    glide.current?.sync();
  });
  return <span ref={mark} className="segmented-mark" aria-hidden="true" />;
}
