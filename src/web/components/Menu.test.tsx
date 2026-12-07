import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { LEAVE_MS } from "../lib/floating";
import { MenuButton, MenuPopup, type MenuAnchor, type MenuEntry, type MenuItem } from "./Menu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * 菜单的几何由 lib/floating.ts（Floating UI）异步算出，写进元素的 style：left / top / maxHeight / transformOrigin，随后打上 data-ready。
 * happy-dom 没有布局，所以这里替它量：.menu 的自然大小固定（受自己 style 里的 maxWidth / maxHeight 限制，与浏览器一致），其余元素的矩形由测试指定，
 * 窗口大小用 setViewport 设。四边安全边距是 16px，按钮与菜单之间 8px，右键菜单的角贴着指针。
 */

const VIEWPORT = { width: 1000, height: 800 };
const MENU = { width: 224, height: 200 };
const MARGIN = 16;

const originalSize = { width: window.innerWidth, height: window.innerHeight };

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true, writable: true });
}

/** 让 .menu 有固定的自然大小（style 里限了 max-width / max-height 就取小的），其余元素的矩形由测试指定。 */
function mockLayout(menu: { width: number; height: number }, rects = new Map<Element, DOMRectInit>()) {
  const isMenu = (el: HTMLElement): boolean => el.classList.contains("menu");
  const capped = (natural: number, limit: string): number => {
    const value = Number.parseFloat(limit);
    return Number.isFinite(value) ? Math.min(natural, value) : natural;
  };
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return isMenu(this) ? capped(menu.width, this.style.maxWidth) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return isMenu(this) ? capped(menu.height, this.style.maxHeight) : 0;
  });
  return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    // 入场动画的起点带着 scale(0.98)：包围盒比布局尺寸小 2%。弹层必须按布局尺寸摆位置，不能按包围盒。
    if (isMenu(this)) return DOMRect.fromRect({ x: 0, y: 0, width: menu.width * 0.98, height: menu.height * 0.98 });
    return DOMRect.fromRect(rects.get(this) ?? { x: 0, y: 0, width: 0, height: 0 });
  });
}

/** 让异步的定位（computePosition 是一串 Promise）落定。 */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 等淡出收起走完（真实计时器）：LEAVE_MS 之后菜单才真正卸载。 */
async function afterLeave(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, LEAVE_MS + 60));
  });
}

function key(target: Element, name: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

const menuEl = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="menu"]');
const itemEls = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const px = (value: string): number => Number.parseFloat(value);

describe("MenuButton", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let spies: Record<"a" | "b" | "c", Mock<() => unknown>>;
  let items: MenuItem[];

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    spies = { a: vi.fn<() => unknown>(), b: vi.fn<() => unknown>(), c: vi.fn<() => unknown>() };
    items = [
      { id: "a", label: "甲", icon: "eye", onSelect: spies["a"]! },
      { id: "b", label: "乙", icon: "copy", separatorAbove: true, disabled: true, disabledReason: "乙现在不能用", onSelect: spies["b"]! },
      { id: "c", label: "丙", icon: "trash", danger: true, onSelect: spies["c"]! },
    ];
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    setViewport(originalSize.width, originalSize.height);
  });

  const render = (node: ReactNode): void => {
    act(() => root.render(node));
  };
  const button = (): HTMLButtonElement => host.querySelector("button")!;
  const open = (): void => {
    act(() => button().click());
  };
  const pointerDown = (target: EventTarget): void => {
    act(() => {
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    });
  };

  it("点击触发按钮打开：门户渲染的 role=menu，按钮声明展开，第一个可用项获得焦点；定位落定之前不可见", async () => {
    const onOpenChange = vi.fn();
    render(<MenuButton items={items} label="会话操作" onOpenChange={onOpenChange} />);
    expect(menuEl()).toBeNull();
    expect(button().getAttribute("aria-haspopup")).toBe("menu");
    expect(button().getAttribute("aria-expanded")).toBe("false");

    open();
    const menu = menuEl()!;
    expect(menu.parentElement).toBe(document.body);
    expect(host.contains(menu)).toBe(false);
    expect(menu.getAttribute("aria-label")).toBe("会话操作");
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(button().hasAttribute("data-open")).toBe(true);
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    expect(document.activeElement).toBe(itemEls()[0]);
    // 位置是异步算出来的：算出来之前菜单是透明的（没有 data-ready），算出来之后才显示。
    expect(menu.hasAttribute("data-ready")).toBe(false);
    await settle();
    expect(menu.hasAttribute("data-ready")).toBe(true);
  });

  it("项的语义：禁用项 aria-disabled 并在悬停提示里给原因，危险项有标记，分隔线是 separator", () => {
    render(<MenuButton items={items} label="操作" />);
    open();
    const [a, b, c] = itemEls();
    expect(a!.getAttribute("aria-disabled")).toBeNull();
    expect(b!.getAttribute("aria-disabled")).toBe("true");
    expect(b!.getAttribute("data-tip")).toBe("乙现在不能用");
    expect(a!.hasAttribute("data-tip")).toBe(false);
    expect(c!.hasAttribute("data-danger")).toBe(true);
    expect(menuEl()!.querySelectorAll('[role="separator"]')).toHaveLength(1);
    // 点禁用项：不触发，也不关闭。
    act(() => b!.click());
    expect(spies["b"]).not.toHaveBeenCalled();
    expect(menuEl()).not.toBeNull();
  });

  it("↑↓ Home End 在可用项里循环（跳过禁用项）", () => {
    render(<MenuButton items={items} label="操作" />);
    open();
    const [a, , c] = itemEls();
    expect(document.activeElement).toBe(a);
    key(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(c);
    key(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(a);
    key(document.activeElement!, "ArrowUp");
    expect(document.activeElement).toBe(c);
    key(document.activeElement!, "Home");
    expect(document.activeElement).toBe(a);
    key(document.activeElement!, "End");
    expect(document.activeElement).toBe(c);
  });

  it("Enter 与空格选择：先关闭并把焦点还给按钮，再执行动作；只执行一次", () => {
    const onOpenChange = vi.fn();
    render(<MenuButton items={items} label="操作" onOpenChange={onOpenChange} />);
    open();
    const order: string[] = [];
    spies["a"]!.mockImplementation(() => order.push(`select:${document.activeElement === button() ? "button" : "other"}`));
    key(document.activeElement!, "Enter");
    expect(order).toEqual(["select:button"]);
    expect(menuEl()).toBeNull();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);

    open();
    key(document.activeElement!, " ");
    expect(spies["a"]).toHaveBeenCalledTimes(2);
    open();
    act(() => itemEls()[2]!.click());
    expect(spies["c"]).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button());
  });

  it("Esc 关闭并把焦点还给按钮，事件不再往外冒", () => {
    const outer = vi.fn();
    document.addEventListener("keydown", outer);
    try {
      render(<MenuButton items={items} label="操作" />);
      open();
      key(document.activeElement!, "Escape");
      expect(menuEl()).toBeNull();
      expect(document.activeElement).toBe(button());
      expect(outer).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", outer);
    }
  });

  it("点外部关闭（不抢焦点）；按钮自己的按下不算外部，再点一次是关闭", () => {
    render(<MenuButton items={items} label="操作" />);
    open();
    pointerDown(button());
    expect(menuEl()).not.toBeNull();
    act(() => button().click());
    expect(menuEl()).toBeNull();

    open();
    const outside = document.createElement("div");
    document.body.append(outside);
    pointerDown(outside);
    expect(menuEl()).toBeNull();
    expect(document.activeElement).not.toBe(button());
    // 点在菜单里面不关闭。
    open();
    pointerDown(itemEls()[0]!);
    expect(menuEl()).not.toBeNull();
  });

  it("Tab 与窗口失焦立刻关闭", () => {
    render(<MenuButton items={items} label="操作" />);
    const closesBy = (trigger: () => void): boolean => {
      open();
      expect(menuEl()).not.toBeNull();
      act(trigger);
      const closed = menuEl() === null;
      if (!closed) act(() => button().click());
      return closed;
    };
    expect(closesBy(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })))).toBe(true);
    expect(closesBy(() => void window.dispatchEvent(new Event("blur")))).toBe(true);
  });

  it("菜单之外发生滚动或滚轮（含画布平移）：先淡出（data-leaving，仍在页面里、不再接收指针），过 LEAVE_MS 才真正关闭", async () => {
    render(<MenuButton items={items} label="操作" />);
    const triggers: Array<() => void> = [
      () => void document.dispatchEvent(new Event("scroll")),
      () => void window.dispatchEvent(new Event("scroll")),
      () => void document.body.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 })),
    ];
    for (const trigger of triggers) {
      open();
      expect(menuEl()!.hasAttribute("data-leaving")).toBe(false);
      act(trigger);
      expect(menuEl()).not.toBeNull();
      expect(menuEl()!.hasAttribute("data-leaving")).toBe(true);
      await afterLeave();
      expect(menuEl()).toBeNull();
    }
  });

  it("菜单自己内部的滚动与滚轮不关闭，也不淡出", async () => {
    render(<MenuButton items={items} label="操作" />);
    open();
    act(() => {
      menuEl()!.dispatchEvent(new Event("scroll"));
      itemEls()[0]!.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 }));
    });
    expect(menuEl()!.hasAttribute("data-leaving")).toBe(false);
    await afterLeave();
    expect(menuEl()).not.toBeNull();
  });

  it("在关闭的按钮上按 ↓ 打开菜单", () => {
    render(<MenuButton items={items} label="操作" />);
    const event = key(button(), "ArrowDown");
    expect(event.defaultPrevented).toBe(true);
    expect(menuEl()).not.toBeNull();
  });

  it("同一时刻只有一个菜单：打开另一个时，先把已打开的收起来", () => {
    const first = vi.fn();
    const second = vi.fn();
    render(
      <>
        <MenuButton items={items} label="第一个" onOpenChange={first} />
        <MenuButton items={items} label="第二个" onOpenChange={second} />
      </>,
    );
    const [one, two] = host.querySelectorAll("button");
    act(() => one!.click());
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    // 第二个按钮的按下在第一个菜单之外，本来就会关；直接点击（不经按下）验证“互斥”这条独立的保护。
    act(() => two!.click());
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    expect(menuEl()!.getAttribute("aria-label")).toBe("第二个");
    expect(first).toHaveBeenLastCalledWith(false);
    expect(second).toHaveBeenLastCalledWith(true);
  });

  it("菜单上点右键不弹浏览器的原生菜单；菜单里的点击不会冒泡到卡片", () => {
    const outerClick = vi.fn();
    render(
      <div onClick={outerClick}>
        <MenuButton items={items} label="操作" />
      </div>,
    );
    open();
    outerClick.mockClear();
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    act(() => {
      itemEls()[0]!.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    outerClick.mockClear();
    act(() => itemEls()[0]!.click());
    expect(outerClick).not.toHaveBeenCalled();
  });

  describe("定位（按钮）", () => {
    let rects: Map<Element, DOMRectInit>;
    beforeEach(() => {
      setViewport(VIEWPORT.width, VIEWPORT.height);
      rects = new Map();
    });
    const openAt = async (rect: DOMRectInit, size = MENU): Promise<HTMLElement> => {
      mockLayout(size, rects);
      render(<MenuButton items={items} label="操作" />);
      rects.set(button(), rect);
      open();
      await settle();
      return menuEl()!;
    };

    it("与按钮右对齐、在按钮下方 8px，起始动画原点在右上", async () => {
      const menu = await openAt({ x: 800, y: 100, width: 26, height: 26 });
      expect(menu.style.left).toBe("602px");
      expect(menu.style.top).toBe("134px");
      expect(menu.style.transformOrigin).toBe("top right");
      expect(menu.hasAttribute("data-ready")).toBe(true);
    });

    it("下方放不下：翻到按钮上方（间距同样 8px），动画原点跟着翻转", async () => {
      const menu = await openAt({ x: 800, y: 700, width: 26, height: 26 });
      expect(menu.style.top).toBe(`${700 - MENU.height - 8}px`);
      expect(menu.style.transformOrigin).toBe("bottom right");
    });

    it("按钮靠近左边：夹在距边 16px 的位置，不会出到视口外", async () => {
      const menu = await openAt({ x: 10, y: 100, width: 26, height: 26 });
      expect(menu.style.left).toBe(`${MARGIN}px`);
    });

    it("菜单比可用高度还高：限制 max-height 让它自己内部滚动，仍在按钮下方、距下边 16px", async () => {
      setViewport(1000, 600);
      const menu = await openAt({ x: 800, y: 100, width: 26, height: 26 }, { width: 224, height: 900 });
      // 下方空间 600 − 16 − 134 = 450，比上方大：留在下方，限高 450。
      expect(menu.style.top).toBe("134px");
      expect(menu.style.maxHeight).toBe("450px");
      expect(px(menu.style.top) + px(menu.style.maxHeight)).toBeLessThanOrEqual(600 - MARGIN);
    });

    it("避开固定栏：底部输入区（.composer）占着下面的位置时，放不下就翻到按钮上方", async () => {
      const composer = document.createElement("div");
      composer.className = "composer";
      document.body.append(composer);
      rects.set(composer, { x: 0, y: 700, width: 1000, height: 100 });
      // 没有这条栏时：按钮 500..526，菜单放下方 534..734，在 16px 边距之内；有栏后下方只剩到 700 − 16。
      const menu = await openAt({ x: 800, y: 500, width: 26, height: 26 });
      expect(menu.style.top).toBe(`${500 - MENU.height - 8}px`);
      expect(menu.style.transformOrigin).toBe("bottom right");
    });

    it("窗口缩放：菜单不关闭，跟着按钮与窗口重新定位", async () => {
      const menu = await openAt({ x: 800, y: 100, width: 26, height: 26 });
      expect(menu.style.left).toBe("602px");
      setViewport(700, 800);
      rects.set(button(), { x: 680, y: 100, width: 26, height: 26 });
      act(() => void window.dispatchEvent(new Event("resize")));
      await settle();
      expect(menuEl()).toBe(menu);
      expect(menu.hasAttribute("data-leaving")).toBe(false);
      // 按钮移动后仍部分可见，菜单的右缘夹到安全边距。
      expect(menu.style.left).toBe(`${700 - MARGIN - MENU.width}px`);
    });

    it("按钮被固定栏完全盖住：淡出后关闭", async () => {
      const composer = document.createElement("div");
      composer.className = "composer";
      document.body.append(composer);
      rects.set(composer, { x: 0, y: 700, width: 1000, height: 100 });
      const menu = await openAt({ x: 800, y: 720, width: 26, height: 26 });
      expect(menu.hasAttribute("data-leaving")).toBe(true);
      await afterLeave();
      expect(menuEl()).toBeNull();
    });

    it("触发按钮在对话框（.overlay）里：菜单门户进同一个 .overlay，不挂 body", () => {
      const overlay = document.createElement("div");
      overlay.className = "overlay";
      document.body.append(overlay);
      overlay.append(host);
      render(<MenuButton items={items} label="操作" />);
      open();
      expect(menuEl()!.parentElement).toBe(overlay);
    });
  });
});

describe("MenuPopup：指针位置、分组与紧凑行", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    setViewport(originalSize.width, originalSize.height);
  });

  const noop = (): void => undefined;
  const entries = (select: (id: string) => void = noop): MenuEntry[] => [
    { id: "scope", heading: "已选择 3 个节点" },
    {
      id: "align",
      items: [
        { id: "left", label: "左对齐", icon: "alignLeft", onSelect: () => select("left") },
        { id: "center", label: "水平居中", icon: "alignHCenter", onSelect: () => select("center") },
        { id: "right", label: "右对齐", icon: "alignRight", onSelect: () => select("right") },
      ],
    },
    {
      id: "history",
      items: [
        { id: "dist", label: "水平等距分布", icon: "distributeH", disabled: true, disabledReason: "水平等距分布（至少选 3 个）", onSelect: () => select("dist") },
        { id: "undo", label: "撤销（Ctrl+Z）", icon: "undo", separatorAbove: true, onSelect: () => select("undo") },
        { id: "redo", label: "重做（Ctrl+Shift+Z）", icon: "redo", onSelect: () => select("redo") },
      ],
    },
    { id: "clear", label: "取消选择（Esc）", icon: "close", separatorAbove: true, onSelect: () => select("clear") },
    { id: "sessions", heading: "其中 2 个会话" },
    { id: "copy", label: "复制会话 ID（2 个）", icon: "copy", onSelect: () => select("copy") },
    { id: "remove", label: "删除记录（1 个）", icon: "trash", danger: true, onSelect: () => select("remove") },
  ];

  const popup = (props: { entries: MenuEntry[]; anchor: MenuAnchor; onClose?: (restore: boolean) => void; label?: string; key?: number }): void => {
    act(() => root.render(<MenuPopup key={props.key} entries={props.entries} label={props.label ?? "已选择 3 个节点"} anchor={props.anchor} onClose={props.onClose ?? noop} />));
  };

  it("指针锚点：左上角贴着指针；出现之后才可见；起始动画原点在左上", async () => {
    setViewport(1000, 800);
    mockLayout(MENU);
    popup({ entries: entries(), anchor: { kind: "point", x: 300, y: 200 } });
    const menu = menuEl()!;
    expect(menu.hasAttribute("data-ready")).toBe(false);
    await settle();
    expect(menu.style.left).toBe("300px");
    expect(menu.style.top).toBe("200px");
    expect(menu.style.transformOrigin).toBe("top left");
    expect(menu.hasAttribute("data-ready")).toBe(true);
  });

  it("右边放不下：整体翻到指针左边，右缘贴着指针；下边放不下：翻到指针上边，下缘贴着指针", async () => {
    setViewport(1000, 800);
    mockLayout(MENU);
    popup({ entries: entries(), anchor: { kind: "point", x: 900, y: 120 } });
    await settle();
    expect(menuEl()!.style.left).toBe(`${900 - MENU.width}px`);
    expect(menuEl()!.style.top).toBe("120px");
    expect(menuEl()!.style.transformOrigin).toBe("top right");

    popup({ key: 1, entries: entries(), anchor: { kind: "point", x: 100, y: 700 } });
    await settle();
    expect(menuEl()!.style.left).toBe("100px");
    expect(menuEl()!.style.top).toBe(`${700 - MENU.height}px`);
    expect(menuEl()!.style.transformOrigin).toBe("bottom left");
  });

  it("靠近右下角与左上角：翻转并保持 16px 边距；窄视口里也完整落在视口内", async () => {
    setViewport(1000, 800);
    mockLayout({ width: 224, height: 360 });
    popup({ entries: entries(), anchor: { kind: "point", x: 990, y: 790 } });
    await settle();
    let menu = menuEl()!;
    expect(px(menu.style.left) + 224).toBeLessThanOrEqual(1000 - MARGIN);
    expect(px(menu.style.top) + 360).toBeLessThanOrEqual(800 - MARGIN);
    expect(menu.style.transformOrigin).toBe("bottom right");

    popup({ key: 1, entries: entries(), anchor: { kind: "point", x: 1, y: 2 } });
    await settle();
    menu = menuEl()!;
    expect(menu.style.left).toBe(`${MARGIN}px`);
    expect(menu.style.top).toBe(`${MARGIN}px`);

    setViewport(320, 480);
    popup({ key: 2, entries: entries(), anchor: { kind: "point", x: 300, y: 470 } });
    await settle();
    menu = menuEl()!;
    expect(px(menu.style.left)).toBeGreaterThanOrEqual(MARGIN);
    expect(px(menu.style.left) + 224).toBeLessThanOrEqual(320 - MARGIN);
    expect(px(menu.style.top) + 360).toBeLessThanOrEqual(480 - MARGIN);
  });

  it("按布局尺寸而不是动画起点的缩小包围盒摆位置：翻转之后右缘正好贴着指针，夹边之后正好留 16px", async () => {
    setViewport(1000, 800);
    mockLayout({ width: 224, height: 360 });
    popup({ entries: entries(), anchor: { kind: "point", x: 900, y: 600 } });
    await settle();
    expect(px(menuEl()!.style.left) + 224).toBe(900);
    expect(px(menuEl()!.style.top) + 360).toBe(600);

    // 指针贴着右缘：翻到左边之后右缘（995）超出 16px 边距，被夹回到距右缘正好 16px。
    popup({ key: 1, entries: entries(), anchor: { kind: "point", x: 995, y: 100 } });
    await settle();
    expect(px(menuEl()!.style.left) + 224).toBe(1000 - MARGIN);

    popup({ key: 2, entries: entries(), anchor: { kind: "point", x: 5, y: 100 } });
    await settle();
    expect(menuEl()!.style.left).toBe(`${MARGIN}px`);
  });

  it("矮视口里菜单比可用高度还高：顶住上边距、限制 max-height，内部滚动；菜单自己滚动不关闭", async () => {
    setViewport(800, 300);
    mockLayout({ width: 224, height: 520 });
    const onClose = vi.fn();
    popup({ entries: entries(), anchor: { kind: "point", x: 100, y: 150 }, onClose });
    await settle();
    const menu = menuEl()!;
    expect(menu.style.top).toBe(`${MARGIN}px`);
    expect(menu.style.maxHeight).toBe(`${300 - MARGIN * 2}px`);
    act(() => {
      menu.dispatchEvent(new Event("scroll"));
    });
    expect(menu.hasAttribute("data-leaving")).toBe(false);
    await afterLeave();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("不论指针落在哪（含视口之外），菜单整体都在 16px 边距之内", async () => {
    let round = 0;
    for (const size of [MENU, { width: 320, height: 520 }]) {
      for (const viewport of [VIEWPORT, { width: 320, height: 480 }]) {
        setViewport(viewport.width, viewport.height);
        mockLayout(size);
        const xs = [-40, 5, viewport.width / 2, viewport.width - 5, viewport.width + 40];
        const ys = [-30, 5, viewport.height / 2, viewport.height - 5, viewport.height + 40];
        for (const x of xs) {
          for (const y of ys) {
            round += 1;
            popup({ key: round, entries: entries(), anchor: { kind: "point", x, y } });
            await settle();
            const menu = menuEl()!;
            const width = Math.min(size.width, Number.isFinite(px(menu.style.maxWidth)) ? px(menu.style.maxWidth) : size.width);
            const height = Math.min(size.height, Number.isFinite(px(menu.style.maxHeight)) ? px(menu.style.maxHeight) : size.height);
            const where = `${size.width}x${size.height} 在 ${viewport.width}x${viewport.height} 的 (${x}, ${y})`;
            expect(px(menu.style.left), where).toBeGreaterThanOrEqual(MARGIN);
            expect(px(menu.style.top), where).toBeGreaterThanOrEqual(MARGIN);
            expect(px(menu.style.left) + width, where).toBeLessThanOrEqual(viewport.width - MARGIN);
            expect(px(menu.style.top) + height, where).toBeLessThanOrEqual(viewport.height - MARGIN);
          }
        }
      }
    }
  });

  it("点在某一行上的右键：菜单跟着那一行走（行随布局移动，菜单仍指着行内同一处）", async () => {
    setViewport(1000, 800);
    const rects = new Map<Element, DOMRectInit>();
    mockLayout(MENU, rects);
    const row = document.createElement("div");
    document.body.append(row);
    rects.set(row, { x: 100, y: 100, width: 200, height: 40 });
    popup({ entries: entries(), anchor: { kind: "point", x: 150, y: 120, context: row } });
    await settle();
    expect(menuEl()!.style.left).toBe("150px");
    expect(menuEl()!.style.top).toBe("120px");

    // 行被挪走（列表重排、画布节点移动）：点在行内的相对位置不变（四分之一宽、一半高）。
    rects.set(row, { x: 300, y: 200, width: 200, height: 40 });
    act(() => void window.dispatchEvent(new Event("resize")));
    await settle();
    expect(menuEl()!.style.left).toBe("350px");
    expect(menuEl()!.style.top).toBe("220px");
  });

  it("分组标题：每组是一个以标题命名的 group，组与组之间有分隔线", () => {
    popup({ entries: entries(), anchor: { kind: "point", x: 10, y: 10 } });
    const groups = [...document.querySelectorAll<HTMLElement>('[role="group"]')];
    expect(groups).toHaveLength(2);
    const labelOf = (group: HTMLElement): string | undefined => document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent ?? undefined;
    expect(groups.map(labelOf)).toEqual(["已选择 3 个节点", "其中 2 个会话"]);
    expect(groups[0]!.querySelectorAll('[role="menuitem"]')).toHaveLength(3 + 3 + 1);
    expect(groups[1]!.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
    // 两组之间一条横线（在组外）。
    expect(groups[1]!.previousElementSibling?.getAttribute("role")).toBe("separator");
    expect(menuEl()!.getAttribute("aria-label")).toBe("已选择 3 个节点");
  });

  it("紧凑行：每项只画图标，名字就是无障碍名与悬停提示；不可用时名字与提示都是原因；行内竖线只在非首项前", () => {
    popup({ entries: entries(), anchor: { kind: "point", x: 10, y: 10 } });
    const rows = [...document.querySelectorAll<HTMLElement>(".menu-row")];
    expect(rows).toHaveLength(2);
    const first = [...rows[0]!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(first.map((item) => item.getAttribute("aria-label"))).toEqual(["左对齐", "水平居中", "右对齐"]);
    expect(first.map((item) => item.getAttribute("data-tip"))).toEqual(["左对齐", "水平居中", "右对齐"]);
    expect(first[0]!.textContent).toBe("");
    expect(first[0]!.hasAttribute("data-compact")).toBe(true);
    expect(rows[0]!.querySelector('[role="separator"]')).toBeNull();

    const second = [...rows[1]!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(second[0]!.getAttribute("aria-label")).toBe("水平等距分布（至少选 3 个）");
    expect(second[0]!.getAttribute("data-tip")).toBe("水平等距分布（至少选 3 个）");
    expect(second[0]!.getAttribute("aria-disabled")).toBe("true");
    expect(rows[1]!.querySelectorAll('[role="separator"][aria-orientation="vertical"]')).toHaveLength(1);
    expect(second[1]!.previousElementSibling?.getAttribute("role")).toBe("separator");
  });

  it("点击紧凑项：关闭（把焦点还给宿主）并执行；禁用项点了没反应", () => {
    const select = vi.fn();
    const onClose = vi.fn();
    popup({ entries: entries(select), anchor: { kind: "point", x: 10, y: 10 }, onClose });
    const byName = (name: string): HTMLElement => itemEls().find((item) => item.getAttribute("aria-label") === name)!;
    act(() => byName("水平等距分布（至少选 3 个）").click());
    expect(select).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    act(() => byName("水平居中").click());
    expect(onClose).toHaveBeenCalledWith(true);
    expect(select).toHaveBeenCalledWith("center");
  });

  it("键盘：↓↑ 在行与行、行与普通项之间走（一行算一站），←→ 在行内走，Home End 到首尾", () => {
    popup({ entries: entries(), anchor: { kind: "point", x: 10, y: 10 } });
    const label = (): string | null => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? null;
    // 第一个可用项：第一行的第一个。
    expect(label()).toBe("左对齐");
    key(document.activeElement!, "ArrowRight");
    expect(label()).toBe("水平居中");
    key(document.activeElement!, "ArrowRight");
    key(document.activeElement!, "ArrowRight");
    expect(label()).toBe("左对齐");
    key(document.activeElement!, "ArrowLeft");
    expect(label()).toBe("右对齐");
    // 下一站是第二行（禁用的分布被跳过，落在同一列或该行的最后一个可用项）。
    key(document.activeElement!, "ArrowDown");
    expect(["撤销（Ctrl+Z）", "重做（Ctrl+Shift+Z）"]).toContain(label());
    key(document.activeElement!, "ArrowDown");
    expect(label()).toBe("取消选择（Esc）");
    key(document.activeElement!, "ArrowDown");
    expect(label()).toBe("复制会话 ID（2 个）");
    key(document.activeElement!, "ArrowDown");
    expect(label()).toBe("删除记录（1 个）");
    key(document.activeElement!, "ArrowDown");
    expect(label()).toBe("左对齐");
    key(document.activeElement!, "ArrowUp");
    expect(label()).toBe("删除记录（1 个）");
    key(document.activeElement!, "Home");
    expect(label()).toBe("左对齐");
    key(document.activeElement!, "End");
    expect(label()).toBe("删除记录（1 个）");
    // 普通项上 ←→ 什么也不做。
    key(document.activeElement!, "ArrowLeft");
    expect(label()).toBe("删除记录（1 个）");
  });

  it("Esc 与 Tab 归还触发处焦点，点外部立即关；菜单之外的滚轮先淡出再关", async () => {
    const onClose = vi.fn();
    popup({ entries: entries(), anchor: { kind: "point", x: 10, y: 10 }, onClose });
    key(document.activeElement!, "Escape");
    expect(onClose).toHaveBeenLastCalledWith(true);
    act(() => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(onClose).toHaveBeenLastCalledWith(false);
    onClose.mockClear();
    // 画布上的滚轮（含 Ctrl 缩放）不产生 scroll 事件：先打上 data-leaving，淡出结束后才通知宿主关闭。
    act(() => {
      document.body.dispatchEvent(new WheelEvent("wheel", { bubbles: true, ctrlKey: true, deltaY: -30 }));
    });
    expect(menuEl()!.hasAttribute("data-leaving")).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    await afterLeave();
    expect(onClose).toHaveBeenCalledWith(false);
    // Tab 先回到触发处，交给浏览器继续走相邻焦点。
    for (const shiftKey of [false, true]) {
      expect(key(document.activeElement!, "Tab", { shiftKey }).defaultPrevented).toBe(false);
      expect(onClose).toHaveBeenLastCalledWith(true);
    }
  });

  it("宿主每次渲染换新的回调和锚点，不会让监听重绑、也不会重新抢焦点", () => {
    const first = vi.fn();
    popup({ entries: entries(), anchor: { kind: "point", x: 10, y: 10 }, onClose: first });
    key(document.activeElement!, "ArrowDown");
    const focused = document.activeElement;
    const second = vi.fn();
    popup({ entries: entries(), anchor: { kind: "point", x: 10, y: 10 }, onClose: second });
    expect(document.activeElement).toBe(focused);
    act(() => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith(false);
  });

  it("再打开一个弹层时，先收起已经打开的那个", () => {
    const closed = vi.fn();
    popup({ entries: entries(), anchor: { kind: "point", x: 10, y: 10 }, onClose: closed });
    const other = document.createElement("div");
    document.body.append(other);
    const otherRoot = createRoot(other);
    act(() => otherRoot.render(<MenuPopup entries={entries()} label="另一个" anchor={{ kind: "point", x: 50, y: 50 }} onClose={noop} />));
    expect(closed).toHaveBeenCalledWith(false);
    act(() => otherRoot.unmount());
  });
});
