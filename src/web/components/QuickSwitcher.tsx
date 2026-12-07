import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { sliceHead } from "@shared/safe-slice";
import type { SessionSummary } from "@shared/types";
import { closeSwitcher, navigate, selectWorkspace, store } from "../lib/app";
import { FLOAT_GAP, createLeaver, trackFloating, watchOutsideScroll } from "../lib/floating";
import { originHostLabel } from "../lib/originText";
import { useStore } from "../lib/store";
import { dateMinute, isActivePhase, pathName } from "../lib/text";
import { useLang, useT } from "../lib/useT";
import {
  buildSwitcherEntries,
  type SwitcherEntry,
  type WorkspaceItem,
  type WorkspaceScope,
} from "../lib/workspaces";
import { Icon } from "./Icons";
import { Modal } from "./Modal";

type SwitcherFilter = "all" | "workspaces" | "sessions";

/** 紧凑相对时间（参考图 2 右栏风格：now / 12m / 2h / 3d / 11mo / 1y）。 */
function compactAge(iso: string, now: number, lang: "zh" | "en"): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const seconds = Math.max(0, Math.floor((now - ts) / 1000));
  if (seconds < 60) return lang === "zh" ? "刚刚" : "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo`;
  return `${Math.floor(days / 365)}y`;
}

const SCOPE_OPTIONS = ["all", "workspaces", "sessions"] as const;

interface ScopeMenuProps {
  /** 范围按钮：菜单锚在它下面，并门户进它所在对话框的 .overlay（不在面板里，不被面板的 overflow: hidden 裁掉）。 */
  button: HTMLElement;
  /** 当前选中的范围（单选）。 */
  filter: SwitcherFilter;
  onPick: (value: SwitcherFilter) => void;
  /** 全局视图直达：由调用方关掉整个切换器并切换空间。 */
  onGlobal: (kind: "active" | "all") => void;
  /** 收起菜单；`restoreFocus` 为真时把焦点还给范围按钮。 */
  onClose: (restoreFocus: boolean) => void;
}

/**
 * 左上角范围下拉：门户到对话框的 `.overlay`，由 lib/floating.ts 按按钮与菜单的真实尺寸定位（间距 8、距可见视口四边 ≥ 16、放不下翻到上方、
 * 仍放不下就限高并在菜单内部滚动），打开期间跟随窗口与按钮的变化。
 * 键盘：↑ ↓ Home End 在五项之间移动；Esc 只收起菜单并把焦点还给范围按钮（不冒泡，整个切换器不关）；Tab 收起并还焦点。
 * 点菜单之外的地方立即收起；菜单之外的列表等处发生滚动时淡出收起，菜单自己内部滚动保持打开；范围按钮被滚出可见区时同样淡出收起。
 */
function ScopeMenu({ button, filter, onPick, onGlobal, onClose }: ScopeMenuProps): ReactNode {
  const t = useT();
  const menuRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const leaver = useMemo(() => createLeaver(() => menuRef.current, () => closeRef.current(false)), []);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    let first = true;
    return trackFloating({
      reference: button,
      floating: menu,
      placement: "bottom-start",
      gap: FLOAT_GAP,
      onPosition: ({ hidden }) => {
        if (hidden) {
          leaver.leave();
          return;
        }
        menu.setAttribute("data-ready", "");
        // 限高之后选中的那一项可能落在滚动区之外：第一次落定时把焦点所在的那一项带进可见范围。
        if (first) {
          first = false;
          const focused = document.activeElement;
          if (focused instanceof HTMLElement && menu.contains(focused)) focused.scrollIntoView({ block: "nearest" });
        }
      },
    });
  }, [button, leaver]);

  // 打开就把焦点交给当前选中的那一项（没有就第一项）：键盘从这里接着走。
  useEffect(() => {
    const menu = menuRef.current;
    const target = menu?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu?.querySelector<HTMLElement>('[role^="menuitem"]');
    target?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      // 点范围按钮自己交给按钮的点击去切换；点别处立即收起。
      if (menuRef.current?.contains(target) || button.contains(target)) return;
      closeRef.current(false);
    };
    const onBlur = (): void => closeRef.current(false);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onBlur);
    const stopScroll = watchOutsideScroll(() => menuRef.current, () => leaver.leave());
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onBlur);
      stopScroll();
      leaver.cancel();
    };
  }, [button, leaver]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    if (items.length === 0) return;
    const at = items.findIndex((item) => item === document.activeElement);
    let next: number;
    if (event.key === "ArrowDown") next = at < 0 ? 0 : (at + 1) % items.length;
    else if (event.key === "ArrowUp") next = at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else return;
    event.preventDefault();
    event.stopPropagation();
    items[next]?.focus();
  };

  const labels: Record<SwitcherFilter, string> = {
    all: t("switcher.scopeAll"),
    workspaces: t("switcher.scopeWorkspaces"),
    sessions: t("switcher.scopeSessions"),
  };

  return createPortal(
    <div ref={menuRef} className="switcher-scope-menu" role="menu" onKeyDown={onKeyDown}>
      {SCOPE_OPTIONS.map((value) => (
        <button
          key={value}
          type="button"
          role="menuitemradio"
          aria-checked={filter === value}
          className="switcher-scope-option"
          data-active={filter === value ? "" : undefined}
          onClick={() => onPick(value)}
        >
          <span>{labels[value]}</span>
          {filter === value ? <Icon name="check" size={12} /> : null}
        </button>
      ))}
      <div className="switcher-scope-sep" role="separator" />
      <button type="button" role="menuitem" className="switcher-scope-option" onClick={() => onGlobal("active")}>
        <span>{t("rail.active")}</span>
      </button>
      <button type="button" role="menuitem" className="switcher-scope-option" onClick={() => onGlobal("all")}>
        <span>{t("rail.all")}</span>
      </button>
    </div>,
    button.closest<HTMLElement>(".overlay") ?? document.body,
  );
}

export interface QuickSwitcherProps {
  workspaces: readonly WorkspaceItem[];
  sessions: readonly SessionSummary[];
  currentScope: WorkspaceScope;
  /** 每个 Main Agent 对应的真实 Git 分支名（用于搜索匹配）。 */
  branches?: ReadonlyMap<string, string>;
}

/**
 * 参考用户提供设计稿重构的极简 Ctrl+K / ⌘K 快速切换器：
 * - 顶部单行栏：左侧轻灰范围下拉芯片（全部 / Main Agent / 会话 + 全局视图直达）+ 中间无框搜索 + 右侧仅活跃过滤图标；
 * - 列表主体为极度干净的单行横向布局：主标题 + 紧跟右侧的极细目录名 + 靠右紧凑相对时间；
 * - 纯粹浅灰直角实底选中态，无分组大标题噪音、无厚重底栏。
 */
export function QuickSwitcher({ workspaces, sessions, currentScope, branches }: QuickSwitcherProps): ReactNode {
  const t = useT();
  const lang = useLang();
  const open = useStore(store, (s) => s.switcherOpen);
  const recentOrigins = useStore(store, (s) => s.recentOrigins);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SwitcherFilter>("all");
  const [activeOnly, setActiveOnly] = useState(false);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [openedAt, setOpenedAt] = useState(() => Date.now());
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // 范围按钮用状态存（回调 ref）：菜单要拿它当锚点，并按它找到所在的 .overlay。
  const [scopeButton, setScopeButton] = useState<HTMLButtonElement | null>(null);
  const scopeOpenRef = useRef(false);
  scopeOpenRef.current = scopeMenuOpen;

  useEffect(() => {
    // 打开与关闭都收起范围菜单：它门户在 .overlay 里，不随面板淡出，关闭的退出动画期间不能留着它。
    setScopeMenuOpen(false);
    if (open) {
      setQuery("");
      setFilter("all");
      setActiveOnly(false);
      setActiveIndex(0);
      setOpenedAt(Date.now());
    }
  }, [open]);

  const closeScope = useCallback(
    (restoreFocus: boolean): void => {
      setScopeMenuOpen(false);
      if (restoreFocus) scopeButton?.focus();
    },
    [scopeButton],
  );

  const rawEntries = useMemo(
    () =>
      buildSwitcherEntries({
        query,
        workspaces,
        sessions,
        currentScope,
        recentOrigins,
        ...(branches ? { branches } : {}),
        t,
        lang,
      }),
    [query, workspaces, sessions, currentScope, recentOrigins, branches, t, lang],
  );

  const entries = useMemo(() => {
    // 主列表只放纯粹的 Main Agent 与会话条目（全局视图「全部活跃 / 全部空间」收在左上角范围菜单里，保持极简单行体验）。
    let items: SwitcherEntry[];
    if (filter === "sessions") {
      // 用户主动切到「会话」范围时，无搜索词也列出最近会话（最多 20 条）方便浏览。
      const q = query.trim().toLowerCase();
      const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
      const sorted = [...sessions].sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
      items = sorted
        .filter((s) => {
          if (tokens.length === 0) return true;
          const hay = [s.title, s.id, s.harness, s.cwd, s.model?.label, s.model?.resolved].filter(Boolean).join(" ").toLowerCase();
          return tokens.every((tok) => hay.includes(tok));
        })
        .slice(0, 24)
        .map((session) => ({ kind: "session" as const, id: `ses:${session.id}`, session }));
    } else if (filter === "workspaces") {
      items = rawEntries.filter((entry) => entry.kind === "workspace");
    } else {
      items = rawEntries.filter((entry) => entry.kind !== "view");
    }

    if (!activeOnly) return items;
    return items.filter((entry) => {
      if (entry.kind === "workspace") return entry.item.working > 0 || entry.item.attention > 0;
      if (entry.kind === "session") return isActivePhase(entry.session.phase) || entry.session.phase === "ready" || (entry.session.attention?.length ?? 0) > 0;
      return false;
    });
  }, [rawEntries, filter, activeOnly, query, sessions]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, filter, activeOnly]);

  const clampedIndex = entries.length === 0 ? -1 : Math.min(activeIndex, entries.length - 1);

  useEffect(() => {
    // 范围菜单开着时不滚列表：滚动会被当成“菜单之外的滚动”而把菜单淡出收起。
    if (!open || clampedIndex < 0 || scopeOpenRef.current) return;
    const item = listRef.current?.querySelector<HTMLElement>(`[data-sw-index="${clampedIndex}"]`);
    item?.scrollIntoView({ block: "nearest" });
  }, [open, clampedIndex]);

  const activate = (entry: SwitcherEntry): void => {
    closeSwitcher();
    if (entry.kind === "workspace") {
      selectWorkspace({ kind: "origin", key: entry.item.key });
    } else if (entry.kind === "view") {
      selectWorkspace(entry.scope);
    } else {
      navigate({ kind: "session", id: entry.session.id });
    }
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (entries.length > 0) setActiveIndex((i) => (i + 1) % entries.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (entries.length > 0) setActiveIndex((i) => (i - 1 + entries.length) % entries.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const chosen = clampedIndex >= 0 ? entries[clampedIndex] : undefined;
      if (chosen) activate(chosen);
    }
  };

  const filterLabel =
    filter === "workspaces"
      ? t("switcher.scopeWorkspaces")
      : filter === "sessions"
        ? t("switcher.scopeSessions")
        : t("switcher.scopeAll");

  const activeEntry = clampedIndex >= 0 ? entries[clampedIndex] : undefined;

  return (
    <Modal open={open} onClose={closeSwitcher} label={t("switcher.title")} width={620} initialFocus=".switcher-input">
      <div
        className="switcher"
        onKeyDown={(event) => {
          // 焦点还在范围按钮（或别处）而菜单开着时的 Esc：同样只收起菜单、焦点回范围按钮，不关整个切换器。
          if (event.key === "Escape" && scopeMenuOpen && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            event.preventDefault();
            closeScope(true);
          }
        }}
      >
        <div className="switcher-bar">
          <div className="switcher-scope-wrap">
            <button
              ref={setScopeButton}
              type="button"
              className="switcher-scope"
              aria-haspopup="menu"
              aria-expanded={scopeMenuOpen}
              onClick={() => setScopeMenuOpen((v) => !v)}
              onKeyDown={(event) => {
                if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !scopeMenuOpen && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  setScopeMenuOpen(true);
                }
              }}
            >
              <span>{filterLabel}</span>
              <Icon name="chevronDown" size={12} strokeWidth={2} />
            </button>
            {scopeMenuOpen && scopeButton ? (
              <ScopeMenu
                button={scopeButton}
                filter={filter}
                onPick={(value) => {
                  setFilter(value);
                  setScopeMenuOpen(false);
                  inputRef.current?.focus();
                }}
                onGlobal={(kind) => {
                  closeSwitcher();
                  selectWorkspace({ kind });
                }}
                onClose={closeScope}
              />
            ) : null}
          </div>

          <input
            ref={inputRef}
            type="text"
            className="switcher-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder={t("switcher.placeholder")}
            aria-label={t("switcher.title")}
            role="combobox"
            aria-expanded="true"
            aria-controls="ensemble-switcher-list"
            aria-activedescendant={activeEntry ? `sw-${activeEntry.id}` : undefined}
            autoComplete="off"
            spellCheck={false}
          />

          <button
            type="button"
            className="switcher-filter-btn"
            aria-label={t("switcher.activeOnly")}
            aria-pressed={activeOnly}
            data-active={activeOnly ? "" : undefined}
            data-tip={t("switcher.activeOnly")}
            onClick={() => setActiveOnly((v) => !v)}
          >
            <Icon name="filterLines" size={15} />
          </button>
        </div>

        <div id="ensemble-switcher-list" ref={listRef} className="switcher-list" role="listbox" aria-label={t("switcher.title")}>
          {entries.length === 0 ? (
            <div className="switcher-empty">{t("switcher.empty")}</div>
          ) : (
            entries.map((entry, index) => {
              const selected = index === clampedIndex;
              if (entry.kind === "workspace") {
                const { item } = entry;
                // 单行列表右侧已紧跟目录名：无宿主标题时改用“宿主 · 短会话标识或首次委派时刻”，避免同目录多个历史对话全部重名且重复目录名。
                const hostName = originHostLabel(item.origin);
                const title = item.hostTitle
                  ? item.hostTitle
                  : item.origin.kind === "user"
                    ? `${t("origin.user")} · ${dateMinute(item.startedAt, lang, true)}`
                    : item.origin.sessionRef?.id
                      ? `${hostName} · ${sliceHead(item.origin.sessionRef.id, 8)}`
                      : `${hostName} · ${dateMinute(item.startedAt, lang, true)}`;
                const dir = item.workspace ? pathName(item.workspace) : undefined;
                const age = compactAge(item.latestAt, openedAt, lang);
                return (
                  <button
                    key={entry.id}
                    id={`sw-${entry.id}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-active={selected ? "" : undefined}
                    data-sw-index={index}
                    className="switcher-item"
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => activate(entry)}
                  >
                    {item.running > 0 ? <i className="a-run switcher-live-dot" aria-hidden="true" /> : null}
                    <span className="switcher-primary">{title}</span>
                    {dir ? (
                      <span className="switcher-dir">
                        <Icon name="folder" size={12.5} className="switcher-dir-ico" />
                        <span>{dir}</span>
                      </span>
                    ) : null}
                    <span className="switcher-age num">{age}</span>
                  </button>
                );
              }

              if (entry.kind === "session") {
                const { session } = entry;
                const dir = session.cwd ? pathName(session.cwd) : entry.workspaceTitle;
                const age = compactAge(session.updatedAt || session.createdAt, openedAt, lang);
                const running = isActivePhase(session.phase);
                return (
                  <button
                    key={entry.id}
                    id={`sw-${entry.id}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-active={selected ? "" : undefined}
                    data-sw-index={index}
                    className="switcher-item"
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => activate(entry)}
                  >
                    {running ? <i className="a-run switcher-live-dot" aria-hidden="true" /> : null}
                    <span className="switcher-primary">{session.title}</span>
                    {dir ? (
                      <span className="switcher-dir">
                        <Icon name="folder" size={12.5} className="switcher-dir-ico" />
                        <span>{dir}</span>
                      </span>
                    ) : null}
                    <span className="switcher-age num">{age}</span>
                  </button>
                );
              }

              return null;
            })
          )}
        </div>
      </div>
    </Modal>
  );
}
