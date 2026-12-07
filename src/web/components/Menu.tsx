import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { FLOAT_GAP, SCENE_WORLD, createLeaver, originOf, pointReference, trackFloating, watchOutsideScroll } from "../lib/floating";
import { Icon, type IconName } from "./Icons";

export interface MenuItem {
  id: string;
  label: string;
  icon?: IconName;
  danger?: boolean;
  disabled?: boolean;
  /** 禁用时给出原因（悬停提示）。 */
  disabledReason?: string;
  separatorAbove?: boolean;
  onSelect: () => void;
}

/**
 * 分组标题：不可操作，它开启一个新的分组。组与组之间自动画一条分隔线；
 * 组内的项在无障碍树里属于这个标题命名的 `group`，读屏软件能读出“这一组是对什么操作”。
 */
export interface MenuHeading {
  id: string;
  heading: string;
}

/**
 * 一行紧凑的图标项：只画图标，`label` 是无障碍名称，悬停与聚焦时提示 `label`（不可用时提示 `disabledReason`）。
 * 行内某一项的 `separatorAbove` 表示“这一项前面画一道竖线”，用来把行内的两类操作分开。
 * 键盘：↑↓ 在行与行（以及普通项）之间走，←→ 在行内走。
 */
export interface MenuRow {
  id: string;
  items: MenuItem[];
}

export type MenuEntry = MenuItem | MenuHeading | MenuRow;

// ───────────────────────── 定位 ─────────────────────────
// 几何全部交给 lib/floating.ts（Floating UI）：按钮菜单与按钮右对齐、先下后上、间距 8；右键菜单的左上角贴着指针，放不下就整体翻到指针的左边 / 上边；
// 四边都距可见视口与固定栏 16；放不下的高度由菜单自己内部滚动。

/** 键盘（ContextMenu 键、Shift+F10）打开时没有可靠的指针位置：菜单放在触发元素左上角往里各缩进这么多。画布节点与侧栏共用这一个数。 */
export const MENU_KEYBOARD_INSET = 14;

// ───────────────────────── 弹层 ─────────────────────────

/**
 * 菜单的锚点：
 * - `button`：触发按钮；
 * - `point`：右键或键盘 ContextMenu 的点。`context` 是点所在的行或节点：点按它在 `context` 里的相对位置跟着走，
 *   也据此判断滚动裁剪与固定栏的遮挡、决定该监听哪些滚动祖先。
 */
export type MenuAnchor =
  | { kind: "button"; el: HTMLElement }
  | { kind: "point"; x: number; y: number; context?: Element | undefined };

export interface MenuPopupProps {
  entries: MenuEntry[];
  label: string;
  anchor: MenuAnchor;
  popupRef?: RefObject<HTMLDivElement | null>;
  /** 菜单挂在哪个节点下。缺省：触发元素在对话框（`.overlay`）里就挂进那个对话框——留在它的 inert 豁免与焦点管理范围内——否则挂在 body。 */
  container?: HTMLElement | null;
  /** 逐帧核对触发元素的位置（画布相机的缩放平移是 transform，没有滚动或尺寸事件）。缺省：触发元素在画布的变换层里就开。 */
  followFrames?: boolean;
  /** 弹层要关闭了。`restoreFocus` 为 true 时，宿主应同步把焦点还给触发元素。 */
  onClose: (restoreFocus: boolean) => void;
}

const ENABLED_ITEM = '[role="menuitem"]:not([aria-disabled="true"])';

/** 同一时刻只有一个菜单：新的菜单打开时，先把已经打开的收起来（比如 ··· 菜单开着时在节点上点右键）。 */
const openPopups = new Set<(restoreIfFocused: boolean) => void>();

/** 对话框接管前，先还回菜单占用的焦点，让对话框记住仍在页面里的触发处。 */
export function dismissMenusForDialog(): void {
  for (const close of [...openPopups]) close(true);
}

/** 键盘的“停靠点”：一行紧凑项算一个停靠点，其余每项各算一个。 */
function stopsOf(menu: HTMLElement): HTMLElement[][] {
  const stops: HTMLElement[][] = [];
  let lastRow: Element | null = null;
  for (const node of menu.querySelectorAll<HTMLElement>(ENABLED_ITEM)) {
    const row = node.closest(".menu-row");
    const last = stops[stops.length - 1];
    if (row && row === lastRow && last) last.push(node);
    else stops.push([node]);
    lastRow = row;
  }
  return stops;
}

interface Block {
  heading: MenuHeading | undefined;
  entries: (MenuItem | MenuRow)[];
}

function toBlocks(entries: readonly MenuEntry[]): Block[] {
  const blocks: Block[] = [];
  for (const entry of entries) {
    if ("heading" in entry) {
      blocks.push({ heading: entry, entries: [] });
      continue;
    }
    let block = blocks[blocks.length - 1];
    if (!block) {
      block = { heading: undefined, entries: [] };
      blocks.push(block);
    }
    block.entries.push(entry);
  }
  return blocks;
}

/**
 * 菜单弹层：门户渲染（不受画布缩放影响），支持键盘（↑↓ ←→ Home End Enter 空格 Esc）。
 * 关闭：点击外部、窗口失焦、Tab 立刻关；菜单之外发生滚动或滚轮（含画布平移）、触发元素被固定栏盖住或滚出裁剪区，先淡出再关；
 * 菜单自己内部的滚动与滚轮不关。窗口缩放、菜单尺寸变化、画布缩放不关，菜单跟着重新定位（见 lib/floating.ts）。
 * “按钮触发”（`MenuButton`）与“指针位置触发”（画布上的右键菜单）共用这一份实现，只有定位的锚点不同。
 * 弹层只负责呈现与交互；关闭之后焦点交给谁，由宿主在 `onClose` 里决定。
 */
export function MenuPopup({ entries, label, anchor, popupRef, container, followFrames, onClose }: MenuPopupProps): ReactNode {
  const internalRef = useRef<HTMLDivElement>(null);
  const menuRef = popupRef ?? internalRef;
  const idBase = useId();
  // 事件监听只在挂载时绑定一次；回调和锚点放进 ref，宿主每次渲染换新对象也不会让监听重绑、更不会重新聚焦。
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const followRef = useRef(followFrames);
  followRef.current = followFrames;
  // 淡出再关：菜单外的滚动、触发元素被遮住都走这里。
  const leaver = useMemo(() => createLeaver(() => menuRef.current, () => closeRef.current(false)), [menuRef]);
  useEffect(() => () => leaver.cancel(), [leaver]);

  // 定位异步完成，结果直接写进菜单的 style（left / top / maxHeight / transformOrigin）并打上 data-ready；
  // 菜单在第一次定位落定之前是透明的。
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const at = anchorRef.current;
    const isPoint = at.kind === "point";
    const trigger = at.kind === "button" ? at.el : at.context;
    return trackFloating({
      reference: at.kind === "button" ? at.el : pointReference(at.x, at.y, at.context),
      floating: menu,
      placement: isPoint ? "bottom-start" : "bottom-end",
      gap: isPoint ? 0 : FLOAT_GAP,
      flipCrossAxis: isPoint,
      slide: isPoint,
      animationFrame: followRef.current ?? (trigger?.closest(SCENE_WORLD) != null),
      onPosition: ({ placement, hidden }) => {
        menu.style.transformOrigin = originOf(placement);
        menu.setAttribute("data-ready", "");
        if (hidden) leaver.leave();
      },
    });
  }, [menuRef, leaver]);

  useEffect(() => {
    menuRef.current?.querySelector<HTMLElement>(ENABLED_ITEM)?.focus();
    const self = (restoreIfFocused: boolean): void => {
      const ownsFocus = menuRef.current?.contains(document.activeElement) ?? false;
      closeRef.current(restoreIfFocused && ownsFocus);
    };
    for (const other of [...openPopups]) other(false);
    openPopups.add(self);
    return () => {
      openPopups.delete(self);
    };
  }, []);

  useEffect(() => {
    const dismiss = (): void => closeRef.current(false);
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && (menuRef.current?.contains(event.target) ?? false)) return;
      const at = anchorRef.current;
      // 触发按钮自己的点击负责开合，这里不抢。
      if (at.kind === "button" && event.target instanceof Node && at.el.contains(event.target)) return;
      dismiss();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", dismiss);
    // 菜单之外的滚动淡出收起；画布上的滚轮会平移、缩放，不产生 scroll 事件，也算（菜单自己内部的滚动与滚轮不算）。
    const stopWatching = watchOutsideScroll(() => menuRef.current, () => leaver.leave(), { wheel: true });
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", dismiss);
      stopWatching();
    };
  }, [menuRef, leaver]);

  const choose = (item: MenuItem): void => {
    if (item.disabled) return;
    closeRef.current(true);
    item.onSelect();
  };
  const onItemKeyDown = (event: React.KeyboardEvent, item: MenuItem): void => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(item);
    }
  };

  const onMenuKeyDown = (event: React.KeyboardEvent): void => {
    const menu = menuRef.current;
    if (!menu) return;
    const stops = stopsOf(menu);
    const active = document.activeElement as HTMLElement | null;
    const stopIndex = stops.findIndex((stop) => active !== null && stop.includes(active));
    const column = stopIndex >= 0 ? (stops[stopIndex]?.indexOf(active as HTMLElement) ?? 0) : 0;
    const focusStop = (next: number, at = 0): void => {
      const stop = stops[(next + stops.length) % stops.length];
      stop?.[Math.min(at, stop.length - 1)]?.focus();
    };
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusStop(stopIndex + 1, column);
        break;
      case "ArrowUp":
        event.preventDefault();
        focusStop(stopIndex < 0 ? stops.length - 1 : stopIndex - 1, column);
        break;
      case "ArrowLeft":
      case "ArrowRight": {
        const row = stops[stopIndex];
        if (!row || row.length < 2) break;
        event.preventDefault();
        row[(column + (event.key === "ArrowRight" ? 1 : -1) + row.length) % row.length]?.focus();
        break;
      }
      case "Home":
        event.preventDefault();
        focusStop(0);
        break;
      case "End":
        event.preventDefault();
        stops[stops.length - 1]?.at(-1)?.focus();
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        closeRef.current(true);
        break;
      case "Tab":
        // 同步回到触发位置，浏览器从这里继续正向或反向 Tab。
        closeRef.current(true);
        break;
    }
  };

  const renderItem = (item: MenuItem): ReactNode => (
    <div key={item.id}>
      {item.separatorAbove ? <div className="menu-sep" role="separator" /> : null}
      <div
        role="menuitem"
        tabIndex={-1}
        className="menu-item"
        data-danger={item.danger ? "" : undefined}
        aria-disabled={item.disabled || undefined}
        data-tip={item.disabled ? item.disabledReason : undefined}
        onClick={() => choose(item)}
        onKeyDown={(event) => onItemKeyDown(event, item)}
      >
        {item.icon ? <Icon name={item.icon} size={15} /> : <span className="menu-icon-gap" />}
        <span>{item.label}</span>
      </div>
    </div>
  );

  const renderRow = (row: MenuRow): ReactNode => (
    <div key={row.id} className="menu-row">
      {row.items.map((item, index) => {
        // 不可用时，原因就是它的名字和提示：读屏与悬停都能知道为什么。
        const name = item.disabled && item.disabledReason ? item.disabledReason : item.label;
        return (
          <Fragment key={item.id}>
            {index > 0 && item.separatorAbove ? <div className="menu-vsep" role="separator" aria-orientation="vertical" /> : null}
            <div
              role="menuitem"
              tabIndex={-1}
              className="menu-item"
              data-compact=""
              data-danger={item.danger ? "" : undefined}
              aria-label={name}
              aria-disabled={item.disabled || undefined}
              data-tip={name}
              onClick={() => choose(item)}
              onKeyDown={(event) => onItemKeyDown(event, item)}
            >
              {item.icon ? <Icon name={item.icon} size={15} /> : <span>{item.label}</span>}
            </div>
          </Fragment>
        );
      })}
    </div>
  );

  const renderEntry = (entry: MenuItem | MenuRow): ReactNode => ("items" in entry ? renderRow(entry) : renderItem(entry));

  // 触发元素在对话框里：菜单挂进那个对话框，留在 Modal 的 inert 豁免与焦点管理范围内；否则挂在 body。
  const trigger = anchor.kind === "button" ? anchor.el : anchor.context;
  const host = container ?? trigger?.closest<HTMLElement>(".overlay") ?? document.body;

  // 位置与可见性（left / top / maxHeight / transformOrigin / data-ready / data-leaving）由 trackFloating 与 createLeaver 直接写在元素上，
  // 这里不放 style 与这些 data 属性：React 重新渲染时不会把它们冲掉。
  return createPortal(
    <div
      ref={menuRef}
      className="menu"
      role="menu"
      aria-label={label}
      onKeyDown={onMenuKeyDown}
      onClick={(event) => event.stopPropagation()}
      // 菜单上再点右键不该叠出浏览器的原生菜单。
      onContextMenu={(event) => event.preventDefault()}
    >
      {toBlocks(entries).map((block, index) => {
        const heading = block.heading;
        const labelId = heading ? `${idBase}-${heading.id}` : undefined;
        return (
          <Fragment key={heading?.id ?? `plain-${index}`}>
            {index > 0 ? <div className="menu-sep" role="separator" /> : null}
            <div role={heading ? "group" : undefined} aria-labelledby={labelId}>
              {heading ? (
                <div className="menu-label" id={labelId}>
                  {heading.heading}
                </div>
              ) : null}
              {block.entries.map(renderEntry)}
            </div>
          </Fragment>
        );
      })}
    </div>,
    host,
  );
}

// ───────────────────────── 按钮触发 ─────────────────────────

interface MenuButtonProps {
  /**
   * 菜单项。给一个函数就在菜单打开时才现算：项的可用状态依赖别处的状态时（例如“归档”要看整棵子树里有没有会话还在工作），
   * 父组件不会因为下级的变化重绘，预先算好的数组就可能是过期的。
   */
  items: MenuItem[] | (() => MenuItem[]);
  label: string;
  icon?: IconName;
  /** 替换触发按钮里的图标（节点头部用三个会“呼吸”的点）。 */
  glyph?: ReactNode;
  className?: string;
  /** 打开/关闭时通知宿主（节点据此在菜单打开期间保持“悬停”样式）。 */
  onOpenChange?: (open: boolean) => void;
}

/**
 * 轻量下拉菜单：弹层见 `MenuPopup`；这里只管触发按钮——点击或在按钮上按 ↓ 打开，关闭后焦点回到按钮。
 */
export function MenuButton({ items, label, icon = "more", glyph, className, onOpenChange }: MenuButtonProps): ReactNode {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const close = useCallback(
    (restoreFocus: boolean) => {
      setOpen(false);
      onOpenChange?.(false);
      if (restoreFocus) buttonRef.current?.focus();
    },
    [onOpenChange],
  );

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`icon-btn${className ? ` ${className}` : ""}`}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip={open ? undefined : label}
        data-open={open ? "" : undefined}
        onClick={(event) => {
          event.stopPropagation();
          const next = !open;
          setOpen(next);
          onOpenChange?.(next);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
            onOpenChange?.(true);
          }
        }}
      >
        {glyph ?? <Icon name={icon} size={16} />}
      </button>
      {open && buttonRef.current ? (
        <MenuPopup entries={typeof items === "function" ? items() : items} label={label} anchor={{ kind: "button", el: buttonRef.current }} onClose={close} />
      ) : null}
    </>
  );
}
