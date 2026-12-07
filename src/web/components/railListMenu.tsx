import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject, type SetStateAction } from "react";
import type { SessionId, SessionSummary } from "@shared/types";
import { navigate, store } from "../lib/app";
import { archiveUi } from "../lib/archive";
import { useStore } from "../lib/store";
import { useT } from "../lib/useT";
import { MENU_KEYBOARD_INSET, MenuPopup, type MenuEntry } from "./Menu";
import { originMenuEntries } from "./originMenu";
import { nodeMenuItems, sessionMenuItems } from "./sessionActions";

/**
 * 侧栏里每个 Main Agent 的右键菜单，也是键盘上 ContextMenu 键 / Shift+F10 的菜单。三种位置，菜单内容按被指的对象来：
 * - 会话行：这个会话自己的菜单，与画布节点的“···”和右键是同一份（`nodeMenuItems`）；聚焦页里正看着的那个会话用聚焦页头部菜单的那一份
 *   （`sessionMenuItems`，没有“打开会话”，删除后退回概览）。
 * - Main Agent 自己那一项：它的来源菜单，与画布上来源卡的右键是同一份（`originMenuEntries`）。
 * - “另有 N 个会话”那一行：只有列表级的一项。
 * 被指对象的动作在前；列表级的“展开 / 收起”在后，用分隔线隔开，只在有可展开的内容时出现。
 * 每一行都有真实的菜单，所以总是接管右键（浏览器的原生菜单对这些行没有用处）。
 * 聚焦空间默认露出一小段，其余条目默认收起；“展开”列出全部，“收起”回到默认露出的行数。
 * 展开状态只存在页面内存里（按 Main Agent 记），不改任何会话，也不写进浏览器偏好：刷新后回到默认露出的一小段。
 */

/** 菜单是在哪一行上打开的：Main Agent 自己那一项、“另有 N 个会话”那一行，或某个会话行（`session:<id>`）。 */
export type RailRow = "entry" | "more" | `session:${string}`;

export const sessionRow = (id: string): RailRow => `session:${id}`;

const SESSION_PREFIX = "session:";
const sessionIdOfRow = (row: RailRow): SessionId | undefined => (row.startsWith(SESSION_PREFIX) ? row.slice(SESSION_PREFIX.length) : undefined);

/** 由页面持有，即使侧栏暂时卸载也保留各 Main Agent 的展开状态。 */
export interface RailListExpansion {
  expanded: ReadonlySet<string>;
  setExpanded: Dispatch<SetStateAction<ReadonlySet<string>>>;
}

export interface RailListMenuInput extends RailListExpansion {
  workspaces: ReadonlyMap<string, { total: number }>;
  /** 侧栏正在显示的全部会话：会话行的菜单按 id 找摘要，来源菜单数它名下的会话。 */
  sessions: readonly SessionSummary[];
  sessionsById: ReadonlyMap<SessionId, SessionSummary>;
  focusedScope: string | undefined;
  focusedSessionId: string | undefined;
  focusedLimit: number;
}

interface OpenMenu {
  seq: number;
  scope: string;
  row: RailRow;
  /** 打开时有没有“展开 / 收起”这一项；之后有无变了（会话数跨过了露出的行数），菜单就收起，不在手底下换掉一项。 */
  toggle: boolean;
  /** 打开时被指的对象有没有自己的菜单项；之后没了（会话被删、来源没了会话），菜单就收起。 */
  subject: boolean;
  /** 菜单左上角想贴的位置（视口坐标）；放不下时由弹层翻转、夹取。 */
  at: { x: number; y: number };
  /** 点所在的行：弹层让点按它在行里的相对位置跟着走，并据此判断行是否被滚出侧栏的滚动区。行中途被重挂时，弹层退回按下去那一刻的点。 */
  el: HTMLElement;
}

/**
 * 选了一项之后盯着触发的那一行：归档、删除可能让它消失（立即的，或确认框关上之后才到的推送），
 * 那时焦点会落到 body 上；这里把它交给同一列表里的邻行。用户自己把焦点或指针挪到别处就不再管。
 */
interface Watch {
  scope: string;
  row: RailRow;
  el: HTMLElement | undefined;
  /** 侧栏里所有行（按文档顺序）的标识，最近一次触发行还在时记下：它消失后靠这个找邻行。 */
  rows: Array<{ scope: string; row: RailRow }>;
}

// 条目会在「进行中 / 最近 / 更早」之间重挂；以 Main Agent 和行标识在当前侧栏内找回触发位置。
function mountedEntry(rail: HTMLElement | null, scope: string): HTMLElement | undefined {
  return [...(rail?.querySelectorAll<HTMLElement>(".rail-entry") ?? [])]
    .find((entry) => entry.dataset.railOrigin === scope);
}

function mountedTrigger(entry: HTMLElement | undefined, row: RailRow): HTMLElement | undefined {
  return [...(entry?.querySelectorAll<HTMLElement>("[data-rail-row]") ?? [])]
    .find((element) => element.dataset.railRow === row);
}

function fallbackRow(entry: HTMLElement | undefined): HTMLElement | undefined {
  return entry?.querySelector<HTMLElement>('.rail-sibling[aria-current="page"]') ?? mountedTrigger(entry, "entry");
}

function railRows(rail: HTMLElement | null): Array<{ scope: string; row: RailRow }> {
  const rows: Array<{ scope: string; row: RailRow }> = [];
  for (const element of rail?.querySelectorAll<HTMLElement>(".rail-entry [data-rail-row]") ?? []) {
    const scope = element.closest<HTMLElement>(".rail-entry")?.dataset.railOrigin;
    if (scope !== undefined) rows.push({ scope, row: element.dataset.railRow as RailRow });
  }
  return rows;
}

/** 触发行没了：先找同一个 Main Agent 里它后面、再前面（含条目自己）的行，再找别的 Main Agent 的，最后是栏里的第一项。 */
function neighbourOf(rail: HTMLElement | null, watch: Watch): HTMLElement | undefined {
  const index = watch.rows.findIndex((entry) => entry.scope === watch.scope && entry.row === watch.row);
  const after = index < 0 ? [] : watch.rows.slice(index + 1);
  const before = index < 0 ? [] : watch.rows.slice(0, index).reverse();
  const same = (entry: { scope: string }): boolean => entry.scope === watch.scope;
  const order = [...after.filter(same), ...before.filter(same), ...after.filter((entry) => !same(entry)), ...before.filter((entry) => !same(entry))];
  for (const candidate of order) {
    const found = mountedTrigger(mountedEntry(rail, candidate.scope), candidate.row);
    if (found) return found;
  }
  return rail?.querySelector<HTMLElement>(".rail-item") ?? undefined;
}

/** 焦点无处可去：落在 body 上、指着已经摘下来的元素，或还在一个正在退场的对话框里（它马上也会被摘下）。 */
function focusLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected || active.closest(".overlay[data-closing]") !== null;
}

export interface RailRowHandlers {
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  onPointerDown: () => void;
  "aria-haspopup": "menu";
  "data-rail-row": RailRow;
  /** 菜单为这一行开着：与悬停同一个外观，免得菜单一开、被指的那一行反而暗下去。 */
  "data-menu-open": "" | undefined;
}

export interface RailListMenu {
  rail: RefObject<HTMLElement | null>;
  /** 挂在列表里的一行（或这个 Main Agent 的条目）上，让它能打开菜单，并在菜单开着时保持悬停外观。 */
  rowHandlers: (scope: string, row: RailRow) => RailRowHandlers;
  /** 菜单本体与读屏播报；放在侧栏里任何地方（菜单自己渲染到 body）。 */
  overlay: ReactNode;
}

export function useRailListMenu({ workspaces, sessions, sessionsById, focusedScope, focusedSessionId, focusedLimit, expanded, setExpanded }: RailListMenuInput): RailListMenu {
  const t = useT();
  const rail = useRef<HTMLElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<OpenMenu | undefined>(undefined);
  const [announcement, setAnnouncement] = useState("");
  // 与画布上来源卡的菜单取同样的状态；“在途的归档”与确认框订阅进来，只为让开着的菜单项与焦点照看跟着它们实时更新。
  const collapsedOrigins = useStore(store, (state) => state.collapsedOrigins);
  const archiveSupported = useStore(store, (state) => state.archivedCount !== undefined);
  const dialogOpen = useStore(store, (state) => state.confirm !== undefined);
  useStore(archiveUi, (state) => state.busy > 0);
  const sequence = useRef(0);
  const current = useRef<OpenMenu | undefined>(undefined);
  current.current = menu;
  // 刚按下的是 ContextMenu 键或 Shift+F10：紧随其后的 contextmenu 事件来自键盘，坐标不可信（有的浏览器给 (0,0)）。
  const keyboard = useRef(false);
  const settle = useRef<OpenMenu | undefined>(undefined);
  const watch = useRef<Watch | undefined>(undefined);
  const lastShown = useRef<{ seq: number; entries: MenuEntry[]; label: string } | undefined>(undefined);
  const previousFocus = useRef({ scope: focusedScope, sessionId: focusedSessionId });

  const totalFor = (scope: string): number => workspaces.get(scope)?.total ?? 0;
  const collapsedLimit = (scope: string): number => scope === focusedScope ? focusedLimit : 0;
  const canToggle = (scope: string): boolean => totalFor(scope) > collapsedLimit(scope);

  /** 被指对象自己的菜单（不含列表级的“展开 / 收起”）与菜单的读屏名字。 */
  const subjectMenu = (scope: string, row: RailRow): { entries: MenuEntry[]; label: string } => {
    if (row === "more") return { entries: [], label: t("rail.menu") };
    if (row === "entry") {
      const entries = originMenuEntries({ key: scope, sessions, collapsed: collapsedOrigins, t, announce: setAnnouncement, archiveSupported }) ?? [];
      return { entries, label: t("origin.menu") };
    }
    const id = sessionIdOfRow(row);
    const summary = id === undefined ? undefined : sessionsById.get(id);
    if (!summary) return { entries: [], label: t("node.menu") };
    // 聚焦页里正在看的这个会话：“打开会话”没有意义，删除后像聚焦页头部菜单那样退回概览（侧栏里没有已归档的会话，不必分支）。
    const entries = summary.id === focusedSessionId ? sessionMenuItems(summary, t, { afterRemove: () => navigate({ kind: "overview" }) }) : nodeMenuItems(summary, t);
    return { entries, label: t("node.menu") };
  };

  const closeMenu = (target: OpenMenu, restoreFocus: boolean): void => {
    // 已经被新的菜单替换、或已经关过：不处理，免得误关新开的那个。
    if (current.current?.seq !== target.seq) return;
    current.current = undefined;
    setMenu(undefined);
    if (restoreFocus) {
      const entry = mountedEntry(rail.current, target.scope);
      (mountedTrigger(entry, target.row) ?? fallbackRow(entry))?.focus({ preventScroll: true });
    }
  };

  const openSubject = menu ? subjectMenu(menu.scope, menu.row) : undefined;
  const openToggle = menu !== undefined && canToggle(menu.scope);
  // 菜单所指的东西没了，或“展开 / 收起”出现或消失了：收起来（不在用户手底下抽掉一项）。
  const stale = menu !== undefined && (openToggle !== menu.toggle || ((openSubject?.entries.length ?? 0) > 0) !== menu.subject);

  // 归档或导航可能让列表消失，也可能只移走触发的那一行（例如六行窗口移动）。提交 DOM 后按行标识判断，容许同一行重挂。
  useLayoutEffect(() => {
    const previous = previousFocus.current;
    previousFocus.current = { scope: focusedScope, sessionId: focusedSessionId };
    if (!menu) return;
    const lostWindow = menu.scope === previous.scope && menu.scope !== focusedScope && !expanded.has(menu.scope);
    const trigger = mountedTrigger(mountedEntry(rail.current, menu.scope), menu.row);
    if (stale || lostWindow || !trigger) {
      // 实时更新使菜单失效时，只有菜单还拿着焦点、且用户没换页，才归还焦点。
      const navigated = previous.scope !== focusedScope || previous.sessionId !== focusedSessionId;
      const restore = !navigated && (popupRef.current?.contains(document.activeElement) ?? false);
      closeMenu(menu, restore);
    }
  });

  // 展开 / 收起后，聚焦空间继续照顾当前会话，其余空间把条目留在视野里。收起移走了触发行时，也在那里恢复焦点。
  useLayoutEffect(() => {
    const job = settle.current;
    settle.current = undefined;
    if (!job) return;
    const entry = mountedEntry(rail.current, job.scope);
    const anchor = fallbackRow(entry);
    anchor?.scrollIntoView?.({ block: "nearest" });
    // 焦点随被点的那一行一起消失了：落到 body，或（个别环境里）还指着已经摘下来的元素。
    const focused = document.activeElement;
    const lost = !focused?.isConnected || focused === document.body;
    if (lost) (mountedTrigger(entry, job.row) ?? anchor)?.focus({ preventScroll: true });
  }, [expanded]);

  // 选了一项之后的焦点照看（见 Watch）。放在被动副作用里：确认框关闭的那一次提交中，对话框先试着把焦点还给记下的行，这里随后检查。
  useEffect(() => {
    const job = watch.current;
    if (!job) return;
    const entry = mountedEntry(rail.current, job.scope);
    const trigger = job.el?.isConnected ? job.el : mountedTrigger(entry, job.row);
    if (trigger) {
      job.el = trigger;
      job.rows = railRows(rail.current);
    }
    // 对话框开着：焦点在它里面，关上时它自己先还；等它关了再看。
    if (dialogOpen) return;
    const active = document.activeElement;
    if (!focusLost()) {
      if (active !== job.el) watch.current = undefined;
      return;
    }
    watch.current = undefined;
    (trigger ?? neighbourOf(rail.current, job))?.focus({ preventScroll: true });
  });

  // 用户自己把焦点或指针挪到别处（对话框与菜单里面不算）：不再照看。
  useEffect(() => {
    const release = (event: Event): void => {
      const job = watch.current;
      if (!job) return;
      const target = event.target;
      if (target instanceof Element && (target === job.el || target.closest('[role="dialog"], [role="menu"], .overlay'))) return;
      watch.current = undefined;
    };
    document.addEventListener("pointerdown", release, true);
    document.addEventListener("focusin", release, true);
    return () => {
      document.removeEventListener("pointerdown", release, true);
      document.removeEventListener("focusin", release, true);
    };
  }, []);

  const openMenu = (event: MouseEvent<HTMLElement>, forScope: string, row: RailRow): void => {
    const fromKeyboard = keyboard.current || (event.button === 0 && event.clientX === 0 && event.clientY === 0);
    keyboard.current = false;
    if (event.defaultPrevented) return;
    const toggle = canToggle(forScope);
    const subject = subjectMenu(forScope, row).entries.length > 0;
    // 每一行都有被指对象自己的菜单；万一一项也没有（所指的东西刚好不在了），不凭空开一个空菜单。
    if (!toggle && !subject) return;
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    event.preventDefault();
    sequence.current += 1;
    watch.current = undefined;
    setAnnouncement("");
    setMenu({
      seq: sequence.current,
      scope: forScope,
      row,
      toggle,
      subject,
      at: fromKeyboard ? { x: rect.left + MENU_KEYBOARD_INSET, y: rect.top + MENU_KEYBOARD_INSET } : { x: event.clientX, y: event.clientY },
      el,
    });
  };

  const toggle = (target: OpenMenu, expand: boolean, total: number, shown: number): void => {
    settle.current = target;
    setExpanded((previous) => {
      const next = new Set(previous);
      if (expand) next.add(target.scope);
      else next.delete(target.scope);
      return next;
    });
    setAnnouncement(expand ? t("rail.doneExpand", { n: total }) : t("rail.doneCollapse", { n: shown }));
  };

  /** 菜单选了一项、焦点已经同步还给触发行之后：记下这一行，再执行动作。 */
  const watched = (target: OpenMenu, entry: MenuEntry): MenuEntry => {
    if (!("onSelect" in entry)) return entry;
    return {
      ...entry,
      onSelect: () => {
        const el = document.activeElement instanceof HTMLElement && rail.current?.contains(document.activeElement) ? document.activeElement : undefined;
        watch.current = { scope: target.scope, row: target.row, el, rows: railRows(rail.current) };
        entry.onSelect();
      },
    };
  };

  // 失效的这一次提交里照旧画出上一次的菜单（同样的项、同样的键）：焦点若在菜单里就还在原处，随后的检查据此决定要不要把焦点还给触发行。
  let shown: { entries: MenuEntry[]; label: string } | undefined;
  if (menu && openSubject && !stale) {
    const entries: MenuEntry[] = openSubject.entries.map((entry) => watched(menu, entry));
    if (openToggle) {
      const expand = !expanded.has(menu.scope);
      const total = totalFor(menu.scope);
      const shownRows = collapsedLimit(menu.scope);
      entries.push({
        id: "rail-list-toggle",
        label: expand ? t(shownRows > 0 ? "rail.menuExpand" : "rail.menuExpandAll", { n: total - shownRows }) : t("rail.menuCollapse", { n: shownRows }),
        icon: expand ? "chevronDown" : "chevronUp",
        // 列表级的项排在被指对象的动作之后，用分隔线隔开；菜单里只有它时不留分隔线。
        separatorAbove: entries.length > 0 || undefined,
        onSelect: () => toggle(menu, expand, total, shownRows),
      });
    }
    shown = { entries, label: openSubject.label };
    lastShown.current = { seq: menu.seq, ...shown };
  } else if (menu && lastShown.current?.seq === menu.seq) {
    shown = lastShown.current;
  }

  let popup: ReactNode = null;
  if (menu && shown) {
    popup = (
      <MenuPopup
        key={menu.seq}
        popupRef={popupRef}
        entries={shown.entries}
        label={shown.label}
        anchor={{ kind: "point", x: menu.at.x, y: menu.at.y, context: menu.el }}
        onClose={(restoreFocus) => closeMenu(menu, restoreFocus)}
      />
    );
  }

  return {
    rail,
    rowHandlers: (forScope, row) => ({
      onContextMenu: (event) => openMenu(event, forScope, row),
      onKeyDown: (event) => {
        keyboard.current = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
      },
      onPointerDown: () => {
        keyboard.current = false;
      },
      "aria-haspopup": "menu",
      "data-rail-row": row,
      "data-menu-open": !stale && menu?.scope === forScope && menu.row === row ? "" : undefined,
    }),
    overlay: (
      <>
        {popup}
        <span className="sr-only" aria-live="polite">
          {announcement}
        </span>
      </>
    ),
  };
}
