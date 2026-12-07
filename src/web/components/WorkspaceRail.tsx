import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { SessionId, SessionSummary } from "@shared/types";
import {
  navigate,
  openSettings,
  openSwitcher,
  selectWorkspace,
  setRailCollapsed,
  store,
} from "../lib/app";
import { flattenSessions, placeWindow, sameWindowMemory, type RowWindow, type WindowMemory } from "../lib/sessionOrder";
import { useStore } from "../lib/store";
import { useLang, useT } from "../lib/useT";
import {
  isActiveWorkspace,
  sameScope,
  workspaceDisplayTitle,
  workspaceSubtitle,
  type WorkspaceItem,
  type WorkspaceScope,
} from "../lib/workspaces";
import { shortcutModifier } from "./arrangeDefs";
import { Icon } from "./Icons";
import { HostMark } from "./OriginNode";
import { useRailGlide } from "./railGlide";
import { sessionRow, useRailListMenu, type RailListExpansion } from "./railListMenu";

const RECENT_VISIBLE_LIMIT = 5;
const SIBLING_VISIBLE_LIMIT = 6;

/** 浮动的连接状态与同屏其他浮层之间至少隔开多少，也是它离窗口左、底、右边的最小距离（样式在 dock.css）。 */
const NOTICE_GAP = 16;
/** 浮动的连接状态要避开的浮层：画布右下角的比例尺、多选时底部居中的对齐条。 */
const NOTICE_BLOCKERS = ".canvas-scale, .arrange";

/**
 * 浮动的连接状态在窄屏左下角会与同一高度的比例尺、对齐条相撞（280px 宽时状态条右缘 108.5px，比例尺左缘 107px）。
 * 按它们的真实矩形判断：水平方向相距不到 NOTICE_GAP、竖直方向又同高的，就把状态条整体抬到它们的上沿之上再留 NOTICE_GAP；
 * 水平错得开的（390px 宽时两者远隔）保持原位。抬高写在 `--status-lift`（dock.css 里的 translate 读它），不碰 bottom：
 * 聚焦页为它留出 56px（editorial.css）。
 * 比例尺与对齐条随路由、选中状态挂上或摘下，所以除了窗口与元素尺寸，还看 `.app` 里的增删。
 */
function useClearOfFloaters(ref: RefObject<HTMLDivElement | null>, active: boolean): void {
  useLayoutEffect(() => {
    const el = ref.current;
    const app = el?.closest<HTMLElement>(".app");
    if (!active || !el || !app) return;

    const measure = (): void => {
      const lifted = Number.parseFloat(el.style.getPropertyValue("--status-lift")) || 0;
      const own = el.getBoundingClientRect();
      const frame = app.getBoundingClientRect();
      // 还没排版（隐藏、尚未挂载完）：没有依据，不动。
      if (own.width === 0 || own.height === 0 || frame.height === 0) return;
      // 自然位置：已经抬高了多少，量出来的矩形就高了多少。
      const natural = frame.bottom - (own.bottom + lifted);
      const boxes = [...app.querySelectorAll<HTMLElement>(NOTICE_BLOCKERS)]
        .map((blocker) => blocker.getBoundingClientRect())
        .filter((box) => box.width > 0 && box.height > 0 && own.left < box.right + NOTICE_GAP && own.right + NOTICE_GAP > box.left);
      let rise = natural;
      for (let pass = 0; pass <= boxes.length; pass++) {
        // 竖直方向上与状态条（连同留白）有交集：抬到这个浮层的上沿之上；抬过一个就不会再撞它，最多循环 boxes.length 次。
        const hit = boxes.find((box) => rise < frame.bottom - box.top + NOTICE_GAP && rise + own.height + NOTICE_GAP > frame.bottom - box.bottom);
        if (!hit) break;
        rise = frame.bottom - hit.top + NOTICE_GAP;
      }
      const next = rise - natural;
      if (Math.abs(next - lifted) < 0.5) return;
      if (next > 0.5) el.style.setProperty("--status-lift", `${next}px`);
      else el.style.removeProperty("--status-lift");
    };

    // 观察的对象随浮层的增删而变：对不上上一次的清单才重新登记（登记会再触发一次通知，清单没变就不会循环）。
    let watched: Element[] = [];
    const resize = new ResizeObserver(() => refresh());
    const refresh = (): void => {
      const next = [el, app, ...app.querySelectorAll(NOTICE_BLOCKERS)];
      if (next.length !== watched.length || next.some((node, index) => node !== watched[index])) {
        resize.disconnect();
        for (const node of next) resize.observe(node);
        watched = next;
      }
      measure();
    };
    let pending = 0;
    const later = (): void => {
      if (pending === 0) {
        pending = requestAnimationFrame(() => {
          pending = 0;
          refresh();
        });
      }
    };
    const mutations = new MutationObserver(later);
    mutations.observe(app, { childList: true, subtree: true });
    window.addEventListener("resize", refresh);
    refresh();
    return () => {
      window.removeEventListener("resize", refresh);
      mutations.disconnect();
      resize.disconnect();
      if (pending !== 0) cancelAnimationFrame(pending);
    };
  }, [ref, active]);
}

/** 连接异常状态提示（连接正常时不渲染）：在左侧栏底部为内联行，在无侧栏的聚焦页 / 窄屏下为克制的边角细条（无大药丸），并避开同屏的比例尺与对齐条。 */
export function StatusNotices({ variant = "floating" }: { variant?: "inline" | "floating" }): ReactNode {
  const t = useT();
  const conn = useStore(store, (s) => s.conn);
  const ref = useRef<HTMLDivElement>(null);
  useClearOfFloaters(ref, variant === "floating" && conn !== "live");
  if (conn === "live") return null;

  return (
    <div ref={ref} className="status-notices" data-place={variant} aria-live="polite" data-modal-inert={variant === "floating" ? "" : undefined}>
      <span className="status-note" data-conn={conn}>
        <i aria-hidden="true" />
        {t(`conn.${conn}`)}
      </span>
    </div>
  );
}

export interface WorkspaceRailProps extends RailListExpansion {
  workspaces: readonly WorkspaceItem[];
  sessions: readonly SessionSummary[];
  currentScope: WorkspaceScope;
  /** 聚焦页当前打开的会话 id（用于在所属 Main Agent 下展开兄弟会话快捷跳转）。 */
  focusedSessionId?: SessionId;
  /** 聚焦页当前会话所属的 Main Agent key。 */
  focusedOriginKey?: string;
  /** 每个 Main Agent 对应的真实 Git 分支名（有才显示）。 */
  branches?: ReadonlyMap<string, string>;
}

interface SiblingWindowState {
  /** 这份六行窗口属于哪个 Main Agent；离开聚焦页时是 undefined。 */
  scope: string | undefined;
  memory: WindowMemory | undefined;
}

/**
 * 兄弟会话的可见窗口（规则见 lib/sessionOrder.ts 的 placeWindow）。窗口要记得自己在哪儿，所以位置存在 state 里；
 * 渲染时发现当前会话落到了窗口之外，就在同一次渲染里把新位置记下来（React 允许渲染中更新自己的 state，不会先画出一帧没有当前会话的列表）。
 * state 放在整个侧栏这一层，而不是某个 Main Agent 的条目里：条目会因为“进行中 / 最近”的分段变化被换到另一段、整个重新挂载，
 * 那时窗口不该跟着复位。换了 Main Agent、或离开聚焦页（scope 变成 undefined）就忘掉，下次从最上面重新开始——窗口位置不跨空间、不跨页面带着走。
 */
function useSiblingWindow(
  ordered: readonly SessionSummary[],
  currentId: SessionId | undefined,
  scope: string | undefined,
): RowWindow<SessionSummary> {
  const [held, setHeld] = useState<SiblingWindowState>({ scope, memory: undefined });
  const placed = placeWindow(ordered, currentId, held.scope === scope ? held.memory : undefined, SIBLING_VISIBLE_LIMIT);
  if (held.scope !== scope || !sameWindowMemory(held.memory, placed.memory)) setHeld({ scope, memory: placed.memory });
  return placed;
}

/** 直接使用 buildWorkspaces 算好的根来源归属，与 sessionsInScope 的范围一致。 */
function orderedWorkspaceSessions(item: WorkspaceItem, byId: ReadonlyMap<SessionId, SessionSummary>): SessionSummary[] {
  const members: SessionSummary[] = [];
  for (const id of item.sessionIds) {
    const session = byId.get(id);
    if (session) members.push(session);
  }
  return flattenSessions(members).map(({ session }) => session);
}

/**
 * 方案 A 宽屏左侧栏（Workspace Rail）：
 * - 按 Main Agent 隔离画布，分「进行中 / 最近 / 更早」三段呈现，一眼锁定活跃任务；
 * - 底部收纳「设置」，彻底告别浮在画布中央的胶囊 Dock；
 * - 进入聚焦页时，在所属 Main Agent 下展开同空间会话，无需退回画布即可横跳兄弟会话。
 */
export function WorkspaceRail({
  workspaces,
  sessions,
  currentScope,
  focusedSessionId,
  focusedOriginKey,
  branches,
  expanded,
  setExpanded,
}: WorkspaceRailProps): ReactNode {
  const t = useT();
  const lang = useLang();
  const [earlierOpen, setEarlierOpen] = useState(false);
  const mod = shortcutModifier();
  const toggleKeys = mod === "⌘" ? "⌘B" : "Ctrl+B";

  const activeWorkspaces = useMemo(
    () => workspaces.filter(isActiveWorkspace),
    [workspaces],
  );
  const idleWorkspaces = useMemo(
    () => workspaces.filter((item) => !isActiveWorkspace(item)),
    [workspaces],
  );
  const recentItems = idleWorkspaces.slice(0, RECENT_VISIBLE_LIMIT);
  const earlierItems = idleWorkspaces.slice(RECENT_VISIBLE_LIMIT);

  const selectedOriginKey = focusedOriginKey ?? (currentScope.kind === "origin" ? currentScope.key : undefined);
  const selectedInEarlier = earlierItems.some((item) => item.key === selectedOriginKey);
  const showEarlier = earlierOpen || selectedInEarlier;

  const totalWorking = useMemo(() => workspaces.reduce((sum, item) => sum + item.working, 0), [workspaces]);
  const totalRunning = useMemo(() => workspaces.reduce((sum, item) => sum + item.running, 0), [workspaces]);

  const workspacesByKey = useMemo(() => new Map(workspaces.map((item) => [item.key, item])), [workspaces]);
  const sessionsById = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions]);
  const siblingScope = focusedSessionId ? focusedOriginKey : undefined;
  const listMenu = useRailListMenu({
    workspaces: workspacesByKey,
    sessions,
    sessionsById,
    focusedScope: siblingScope,
    focusedSessionId,
    focusedLimit: SIBLING_VISIBLE_LIMIT,
    expanded,
    setExpanded,
  });
  // 选中行的实色底是栏里共用的滑块（见 railGlide.ts）；放在右键菜单的 hook 之后，让它的“滚入视野”先于量取。
  const glide = useRailGlide();
  const expandedRows = useMemo(() => {
    const rows = new Map<string, SessionSummary[]>();
    for (const key of expanded) {
      const item = workspacesByKey.get(key);
      if (item) rows.set(key, orderedWorkspaceSessions(item, sessionsById));
    }
    return rows;
  }, [expanded, workspacesByKey, sessionsById]);

  // 聚焦空间还需要同一顺序来放置六行窗口；切换同空间的当前会话只更新窗口和高亮。
  const focusedItem = siblingScope === undefined ? undefined : workspacesByKey.get(siblingScope);
  const expandedSiblings = siblingScope === undefined ? undefined : expandedRows.get(siblingScope);
  const siblings = useMemo(
    () => expandedSiblings ?? (focusedItem ? orderedWorkspaceSessions(focusedItem, sessionsById) : []),
    [expandedSiblings, focusedItem, sessionsById],
  );
  const siblingWindow = useSiblingWindow(siblings, focusedSessionId, siblingScope);

  // 侧栏的“进行中 / 全部 / 某个 Main Agent”只在概览页才高亮当前所在：聚焦页由兄弟会话与所属空间表达。
  const onOverview = !focusedSessionId;

  const renderOriginItem = (item: WorkspaceItem): ReactNode => {
    const title = workspaceDisplayTitle(item, t);
    const active = onOverview && currentScope.kind === "origin" && currentScope.key === item.key;
    const focusedParent = siblingScope === item.key;
    const branch = branches?.get(item.key);
    const meta = workspaceSubtitle(item, lang, branch);
    const fullList = expandedRows.get(item.key);
    const visibleSiblings = fullList ?? (focusedParent ? siblingWindow.rows : []);
    const hiddenSiblings = focusedParent && !fullList ? siblingWindow.hidden : 0;

    return (
      <div key={item.key} className="rail-entry" data-rail-origin={item.key} data-focused-parent={focusedParent ? "" : undefined}>
        <button
          type="button"
          className="rail-item"
          aria-current={active ? "page" : undefined}
          data-active={active || focusedParent ? "" : undefined}
          data-live={item.running > 0 ? "" : undefined}
          onClick={() => selectWorkspace({ kind: "origin", key: item.key })}
          {...listMenu.rowHandlers(item.key, "entry")}
        >
          <span className="rail-item-ico">
            <HostMark host={item.origin.host} label={item.origin.hostLabel} size={12.5} fit />
          </span>
          <span className="rail-item-body">
            <span className="rail-item-top">
              <span className="rail-item-title">{title}</span>
              <span className="rail-item-badges">
                {item.attention > 0 ? (
                  <span className="rail-att" role="img" aria-label={t("attention.title")}>
                    <Icon name="alert" size={10.5} />
                  </span>
                ) : null}
                {item.running > 0 ? (
                  <span className="rail-live num">
                    <i className="a-run" aria-hidden="true" />
                    {item.running}
                  </span>
                ) : (
                  <span className="rail-count num">{item.total}</span>
                )}
              </span>
            </span>
            {meta ? <span className="rail-item-sub">{meta}</span> : null}
          </span>
        </button>

        {visibleSiblings.length > 0 ? (
          <div className="rail-siblings" role="group" aria-label={t("rail.siblings")}>
            {visibleSiblings.map((sibling) => {
              const current = focusedParent && sibling.id === focusedSessionId;
              return (
                <button
                  key={sibling.id}
                  type="button"
                  className="rail-sibling"
                  aria-current={current ? "page" : undefined}
                  data-active={current ? "" : undefined}
                  data-phase={sibling.phase}
                  onClick={() => navigate({ kind: "session", id: sibling.id })}
                  {...listMenu.rowHandlers(item.key, sessionRow(sibling.id))}
                >
                  <i className="rail-sibling-dot" data-phase={sibling.phase} aria-hidden="true" />
                  <span className="rail-sibling-title">{sibling.title}</span>
                </button>
              );
            })}
            {hiddenSiblings > 0 ? (
              <button
                type="button"
                className="rail-sibling rail-sibling--more"
                aria-description={t("rail.moreTip")}
                onClick={() => selectWorkspace({ kind: "origin", key: item.key })}
                {...listMenu.rowHandlers(item.key, "more")}
              >
                {t("rail.moreSessions", { n: hiddenSiblings })}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <aside ref={listMenu.rail} className="rail-panel" aria-label={t("rail.label")} data-modal-inert>
      <div className="rail-brand">
        <button
          type="button"
          className="rail-logo"
          onClick={() => selectWorkspace(workspaces[0] ? { kind: "origin", key: workspaces[0].key } : { kind: "all" })}
        >
          Ensemble
        </button>
        <button
          type="button"
          className="rail-ico-btn"
          aria-label={t("rail.collapse", { keys: toggleKeys })}
          onClick={() => setRailCollapsed(true)}
        >
          <Icon name="sidebar" size={14} />
        </button>
      </div>

      <nav ref={glide.nav} className="rail-nav">
        <div className="rail-glide-host" aria-hidden="true">
          <span ref={glide.trail} className="rail-glide" />
        </div>
        <div className="rail-views">
          <button
            type="button"
            className="rail-item rail-item--view"
            data-rail-view="active"
            aria-current={onOverview && sameScope(currentScope, { kind: "active" }) ? "page" : undefined}
            data-active={onOverview && sameScope(currentScope, { kind: "active" }) ? "" : undefined}
            onClick={() => selectWorkspace({ kind: "active" })}
          >
            <span className="rail-item-ico">
              <Icon name="zap" size={12.5} />
            </span>
            <span className="rail-item-body">
              <span className="rail-item-top">
                <span className="rail-item-title">{t("rail.active")}</span>
                <span className="rail-item-badges">
                  {totalRunning > 0 ? (
                    <span className="rail-live num">
                      <i className="a-run" aria-hidden="true" />
                      {totalWorking}
                    </span>
                  ) : (
                    <span className="rail-count num">{totalWorking}</span>
                  )}
                </span>
              </span>
            </span>
          </button>

          <button
            type="button"
            className="rail-item rail-item--view"
            data-rail-view="all"
            aria-current={onOverview && sameScope(currentScope, { kind: "all" }) ? "page" : undefined}
            data-active={onOverview && sameScope(currentScope, { kind: "all" }) ? "" : undefined}
            onClick={() => selectWorkspace({ kind: "all" })}
          >
            <span className="rail-item-ico">
              <Icon name="layers" size={12.5} />
            </span>
            <span className="rail-item-body">
              <span className="rail-item-top">
                <span className="rail-item-title">{t("rail.all")}</span>
                <span className="rail-item-badges">
                  <span className="rail-count num">{sessions.length}</span>
                </span>
              </span>
            </span>
          </button>
        </div>

        <div ref={glide.scroll} className="rail-scroll">
          <div className="rail-glide-host" aria-hidden="true">
            <span ref={glide.item} className="rail-glide" />
            <span ref={glide.sibling} className="rail-glide" data-kind="sibling" />
          </div>
          {workspaces.length === 0 ? (
            <div className="rail-empty">{t("rail.empty")}</div>
          ) : (
            <>
              {activeWorkspaces.length > 0 ? (
                <div className="rail-section">
                  <div className="rail-section-label">{t("rail.sectionActive")}</div>
                  {activeWorkspaces.map(renderOriginItem)}
                </div>
              ) : null}

              {recentItems.length > 0 ? (
                <div className="rail-section">
                  <div className="rail-section-label">{t("rail.sectionRecent")}</div>
                  {recentItems.map(renderOriginItem)}
                </div>
              ) : null}

              {earlierItems.length > 0 ? (
                <div className="rail-section">
                  <button
                    type="button"
                    className="rail-section-toggle"
                    aria-expanded={showEarlier}
                    onClick={() => setEarlierOpen((v) => !v)}
                  >
                    <Icon name={showEarlier ? "chevronDown" : "chevronRight"} size={11} strokeWidth={2.2} />
                    <span>{t("rail.sectionEarlier", { n: earlierItems.length })}</span>
                  </button>
                  {showEarlier ? earlierItems.map(renderOriginItem) : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      </nav>

      <footer className="rail-foot">
        <StatusNotices variant="inline" />
        <div className="rail-foot-actions">
          <button
            type="button"
            className="rail-settings"
            aria-label={t("topbar.settings")}
            onClick={() => openSettings()}
          >
            <Icon name="settings" size={15} />
          </button>
        </div>
      </footer>
      {listMenu.overlay}
    </aside>
  );
}

/**
 * 宽屏下用户收起左侧栏之后，页面上唯一留下的控件：一个只有图标的“展开侧栏”按钮。
 * 图标与外观都和侧栏头部的“收起”按钮一样（同一个开关的两个方向）；它浮在左上角、不占文档流，所以收起只带来横向的变化，
 * 不会多出顶栏或别的东西。位置与各页标头为它让出的位置见 workspace.css 的“收起侧栏后的展开按钮”一节。
 * 只在宽屏渲染（由 App 判断）：窄屏本来就没有侧栏可展开。收起后切换工作空间用 Ctrl/⌘+K，设置要展开侧栏后从底部进入。
 */
export function RailExpandButton(): ReactNode {
  const t = useT();
  const toggleKeys = shortcutModifier() === "⌘" ? "⌘B" : "Ctrl+B";
  const label = t("rail.expand", { keys: toggleKeys });

  return (
    <button
      type="button"
      className="rail-ico-btn rail-expand"
      aria-label={label}
      data-modal-inert
      onClick={() => setRailCollapsed(false)}
    >
      <Icon name="sidebar" size={14} />
    </button>
  );
}

export interface WorkspaceTopBarProps {
  currentScope: WorkspaceScope;
  currentWorkspace?: WorkspaceItem;
}

/**
 * 窄屏（< 860px，没有侧栏）的 44px 极简顶栏，是窄屏唯一的工作空间切换与设置入口：
 * 左为品牌字样与当前空间快切入口，右为设置。宽屏收起侧栏之后不会换成它（那里只留一个展开按钮，见 RailExpandButton）。
 */
export function WorkspaceTopBar({ currentScope, currentWorkspace }: WorkspaceTopBarProps): ReactNode {
  const t = useT();
  const mod = shortcutModifier();
  const kbd = mod === "⌘" ? "⌘K" : "Ctrl K";

  const label =
    currentScope.kind === "origin" && currentWorkspace
      ? workspaceDisplayTitle(currentWorkspace, t)
      : currentScope.kind === "active"
        ? t("rail.active")
        : t("rail.all");

  return (
    <header className="ws-topbar" data-modal-inert>
      <div className="ws-topbar-left">
        <span className="ws-topbar-brand">Ensemble</span>

        <button
          type="button"
          className="ws-topbar-switch"
          aria-label={t("rail.switchTip", { keys: kbd })}
          data-tip={t("rail.switchTip", { keys: kbd })}
          onClick={() => openSwitcher()}
        >
          {currentScope.kind === "origin" && currentWorkspace ? (
            <HostMark host={currentWorkspace.origin.host} label={currentWorkspace.origin.hostLabel} size={12.5} fit />
          ) : (
            <Icon name={currentScope.kind === "active" ? "zap" : "layers"} size={12.5} />
          )}
          <span className="ws-topbar-name">{label}</span>
          <Icon name="chevronDown" size={12} className="ws-topbar-chev" />
        </button>
      </div>

      <div className="ws-topbar-right">
        <button
          type="button"
          className="rail-ico-btn"
          aria-label={t("topbar.settings")}
          data-tip={t("topbar.settings")}
          onClick={() => openSettings()}
        >
          <Icon name="settings" size={15} />
        </button>
      </div>
    </header>
  );
}
