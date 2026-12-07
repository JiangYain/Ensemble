import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import type { SessionSummary } from "@shared/types";
import { store } from "../lib/app";
import { useStore } from "../lib/store";
import { phaseLabel } from "../lib/text";
import { useT } from "../lib/useT";
import type { SceneEngine } from "../scene/engine";
import { agentNodeId } from "../scene/layout";
import type { Edge } from "../scene/offscreen";
import { Icon, type IconName } from "./Icons";

const ARROW: Record<Edge, IconName> = { top: "arrowUp", right: "arrowRight", bottom: "arrowDown", left: "arrowLeft" };
const DIRECTION = { top: "edgeHint.top", right: "edgeHint.right", bottom: "edgeHint.bottom", left: "edgeHint.left" } as const;

/** 悬停提示里最多列几个会话，再多的写“另有 N 个”。 */
const MAX_ROWS = 4;
/** “在这里”的光晕停留多久：与 scene.css 里 `.node[data-landed]::after` 的动画时长（1.6s）一致。 */
const LANDED_MS = 1600;

// ───────────────────────── 避开页头、比例尺与对齐条 ─────────────────────────

/** 提示与邻近的页头、比例尺、对齐条、浮动的连接状态之间至少隔开多少（像素）；也是提示离画布边缘的最小距离。 */
export const EDGE_GAP = 16;
/** 没有 Dock 一摞可参照时底部提示的离底距离：与 scene.css 里 `--edge-stack` 的回退值一致。 */
const BOTTOM_FALLBACK = 18;
/** 比较位置时容忍的浮点误差。 */
const EPS = 0.01;
/** 组件自己写在提示上的行内变量：每次重排前先清掉，量到的才是样式给出的自然位置。 */
const OWN_VARS = ["--edge-top", "--edge-x", "--edge-y", "--edge-stack"] as const;

/** 相对画布左上角的矩形（像素）。 */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Size {
  width: number;
  height: number;
}

/**
 * 底边提示在同一条水平线上的横向位置：中心尽量留在画布正中，被挡住就沿边平移到最近的、与每个挡路的矩形都相距 EDGE_GAP 的空白处，
 * 左右也各留 EDGE_GAP。放不下返回 undefined。row 是与这条水平线同高的矩形。
 */
function alongRow(width: number, span: number, row: readonly Box[]): number | undefined {
  const half = width / 2;
  const lo = EDGE_GAP + half;
  const hi = span - EDGE_GAP - half;
  if (lo > hi) return undefined;
  const mid = span / 2;
  const clear = (center: number): boolean => row.every((box) => center + half <= box.left - EDGE_GAP + EPS || center - half >= box.right + EDGE_GAP - EPS);
  return [mid, ...row.flatMap((box) => [box.left - EDGE_GAP - half, box.right + EDGE_GAP + half])]
    .map((center) => Math.min(hi, Math.max(lo, center)))
    .filter(clear)
    .sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))[0];
}

/**
 * 底边的提示放哪儿：先在 base（离画布底边的距离）这条水平线上，沿边平移到不碰任何挡路矩形的空白处（相距 EDGE_GAP）；
 * 画布太窄、水平放不下，就整体上移到这一行挡路矩形最高的上沿之上 EDGE_GAP，再按同样的办法看一遍。
 * center 是提示中心的横坐标，undefined 表示留在正中（样式默认）。
 */
export function placeBottom(hint: Size, area: Size, blockers: readonly Box[], base: number): { bottom: number; center: number | undefined } {
  let bottom = base;
  for (let pass = 0; pass <= blockers.length; pass++) {
    const top = area.height - bottom - hint.height;
    const row = blockers.filter((box) => box.top - EDGE_GAP < top + hint.height && box.bottom + EDGE_GAP > top);
    if (row.length === 0) return { bottom, center: undefined };
    const center = alongRow(hint.width, area.width, row);
    if (center !== undefined) return { bottom, center: Math.abs(center - area.width / 2) < 0.5 ? undefined : center };
    // 抬到这一行最高的上沿之上：这些矩形此后都不再与提示同高，循环至多 blockers.length 次。
    bottom = area.height - Math.min(...row.map((box) => box.top)) + EDGE_GAP;
  }
  return { bottom, center: undefined };
}

/**
 * 左、右提示的竖直位置：中心尽量留在画布正中，夹在页头下沿（header，没有页头是 0）之下 EDGE_GAP、
 * 与它在水平方向上相邻的挡路矩形（比例尺、对齐条、连接状态）之上 EDGE_GAP 之间。undefined 表示留在正中（样式默认）。
 */
export function placeBeside(hint: Size, area: Size, span: { left: number; right: number }, header: number, blockers: readonly Box[]): number | undefined {
  const half = hint.height / 2;
  const ceiling = Math.min(
    area.height - EDGE_GAP,
    ...blockers.filter((box) => box.left - EDGE_GAP < span.right && box.right + EDGE_GAP > span.left).map((box) => box.top - EDGE_GAP),
  );
  const lo = Math.max(0, header) + EDGE_GAP + half;
  const hi = ceiling - half;
  const mid = area.height / 2;
  const center = hi < lo ? lo : Math.min(hi, Math.max(lo, mid));
  return Math.abs(center - mid) < 0.5 ? undefined : center;
}

interface Surroundings {
  /** 页头（画布页头、窄屏顶栏）下沿离画布上沿的距离；没有页头是 0。 */
  header: number;
  /** 占着底边附近的矩形：比例尺、多选对齐条、左下角浮动的连接状态。 */
  blockers: Box[];
  /** 量过的元素：它们尺寸变了，提示要重新排。 */
  watch: Element[];
}

/** 实测画布里挡路的东西：同一个 .scene 里的页头、比例尺、对齐条，以及 .app 里浮动的连接状态与窄屏顶栏。看不见（没有尺寸、不在画布范围里）的不算。 */
function survey(root: HTMLElement, origin: DOMRect, scene: Element | null): Surroundings {
  const doc = root.ownerDocument;
  const watch: Element[] = [];
  const boxes = (elements: readonly Element[]): Box[] =>
    elements.flatMap((el) => {
      watch.push(el);
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return [];
      const box = { left: rect.left - origin.left, top: rect.top - origin.top, right: rect.right - origin.left, bottom: rect.bottom - origin.top };
      return box.right > 0 && box.left < origin.width && box.bottom > 0 && box.top < origin.height ? [box] : [];
    });
  const heads = [...(scene?.querySelectorAll(".ws-head") ?? []), ...doc.querySelectorAll(".ws-topbar")];
  const floors = [...(scene?.querySelectorAll(".canvas-scale, .arrange") ?? []), ...doc.querySelectorAll('.status-notices[data-place="floating"]')];
  return { header: Math.max(0, ...boxes(heads).map((box) => box.bottom)), blockers: boxes(floors), watch };
}

/**
 * 重新排一遍所有提示，返回这次量过的元素（尺寸变了要再排）。位置写成行内的 CSS 变量，scene.css 里的规则读它们：
 * - `--edge-stack`（根上）：底部提示抬到 Dock 一摞（对齐条容器）的上方，没有一摞时不写，样式回退到贴着底边；
 * - `--edge-top`（上提示）：顶边落在画布页头下沿之下 EDGE_GAP；
 * - `--edge-x` / `--edge-stack`（下提示）：沿底边平移到比例尺、对齐条、连接状态之外的空白处，放不下再整体上移；
 * - `--edge-y`（左、右提示）：竖直位置夹在页头与底部的挡路矩形之间。
 * 没有排版（尺寸为 0）时只写根上的 `--edge-stack`，不做避让。
 */
function layoutHints(root: HTMLElement): Element[] {
  const scene = root.closest(".scene");
  const stack = scene?.querySelector<HTMLElement>(".arrange-wrap") ?? root.ownerDocument.querySelector<HTMLElement>(".dock-wrap");
  const origin = root.getBoundingClientRect();
  let base: number | undefined;
  if (stack) {
    const gap = Number.parseFloat(getComputedStyle(stack).rowGap) || 0;
    const lift = origin.bottom - stack.getBoundingClientRect().top;
    base = Math.max(0, lift) + gap;
    root.style.setProperty("--edge-stack", `${base}px`);
  } else {
    root.style.removeProperty("--edge-stack");
  }

  const hints = [...root.querySelectorAll<HTMLElement>(".edge-hint")];
  for (const hint of hints) for (const name of OWN_VARS) hint.style.removeProperty(name);
  const watch: Element[] = stack ? [root, stack] : [root];
  if (hints.length === 0 || origin.width <= 0 || origin.height <= 0) return watch;

  const around = survey(root, origin, scene);
  watch.push(...around.watch);
  const sceneTop = Number.parseFloat(getComputedStyle(root).getPropertyValue("--scene-top")) || 0;
  for (const hint of hints) {
    const rect = hint.getBoundingClientRect();
    const size = { width: rect.width, height: rect.height || 32 };
    const edge = hint.dataset["edge"];
    if (edge === "top") {
      const top = around.header + EDGE_GAP;
      if (around.header > 0 && top > sceneTop) hint.style.setProperty("--edge-top", `${top}px`);
    } else if (edge === "bottom") {
      const from = base ?? BOTTOM_FALLBACK;
      const placed = placeBottom(size, origin, around.blockers, from);
      if (placed.bottom !== from) hint.style.setProperty("--edge-stack", `${placed.bottom}px`);
      if (placed.center !== undefined) hint.style.setProperty("--edge-x", `${placed.center}px`);
    } else {
      const center = placeBeside(size, origin, { left: rect.left - origin.left, right: rect.right - origin.left }, around.header, around.blockers);
      if (center !== undefined) hint.style.setProperty("--edge-y", `${center}px`);
    }
  }
  return watch;
}

/**
 * 画布边缘的“新会话在视口之外”提示：新到的会话落在用户看不见的地方时，在它所在的那条边给一枚小方标，
 * 点一下相机平移过去（只平移，不改缩放）。相机始终归用户：这里从不自动移动它。
 * 什么算“新到”、何时消失、点了去哪个，都在 scene/arrivals.ts；这里只负责呈现与点击。
 *
 * 一个箭头，多于一个时再加数量；悬停或聚焦时读标题与状态（来自真实的会话数据，随状态更新）。
 * 点击不选中节点、不改选择、不抢焦点：只给被带过去的节点一圈短暂的光晕，免得在一屏节点里找不到“是哪一个”；
 * 例外是键盘触发——按钮随即消失，焦点若还留在上面就丢回页首，所以把焦点交给被带过去的节点（preventScroll：容器靠 transform 取景，不能被滚动）。
 *
 * 位置：层级在画布页头与比例尺之上（scene.css），再按它们的真实矩形让位，保证四个方向的 32px 方标完整露出、点得到——
 * 上：顶边落在画布页头下沿之下 16px；下：沿底边平移到比例尺、对齐条、浮动的连接状态之外的空白处（相距 16px），放不下整体上移；
 * 左右：竖直夹在页头与底部浮层之间。窗口、画布与这些浮层的尺寸变化、增删，都会重新排。
 */
export function EdgeHints({ engine }: { engine: SceneEngine }): ReactNode {
  const t = useT();
  const hints = useSyncExternalStore(engine.arrivals.subscribe, engine.arrivals.getHints);
  const sessions = useStore(store, (s) => s.sessions);
  const rootRef = useRef<HTMLDivElement>(null);
  const relayout = useRef<(() => void) | undefined>(undefined);
  const landed = useRef(new Map<HTMLElement, ReturnType<typeof setTimeout>>());
  const [announcement, setAnnouncement] = useState("");

  // 提示避开页头、比例尺、底部的对齐条与连接状态：选中两个以上节点、对齐条冒出来时，提示跟着抬高或挪开而不是被盖住。
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const resize = new ResizeObserver(() => run());
    const mutations = new MutationObserver(() => run());
    let watched: Element[] = [];
    const run = (): void => {
      const next = layoutHints(root);
      // 观察的对象随浮层的增删而变：对不上上一次的清单才重新登记（登记会再通知一次，清单没变就不会循环）。
      if (next.length === watched.length && next.every((el, index) => el === watched[index])) return;
      // 先记下清单再登记：观察器若在登记时同步通知，重入时清单已经对得上，不会无限递归。
      watched = next;
      resize.disconnect();
      mutations.disconnect();
      for (const el of next) resize.observe(el);
      const scene = root.closest(".scene");
      if (scene) mutations.observe(scene, { childList: true });
      const app = root.closest(".app");
      if (app) mutations.observe(app, { childList: true });
      for (const el of next) {
        // 浮动的连接状态自己会为避让比例尺而挪位置（改的是行内样式，不改尺寸），也要跟着重排。
        if (el.matches(".arrange-wrap")) mutations.observe(el, { childList: true });
        else if (el.matches(".status-notices")) mutations.observe(el, { attributes: true, attributeFilter: ["style"] });
      }
    };
    relayout.current = run;
    run();
    window.addEventListener("resize", run);
    return () => {
      relayout.current = undefined;
      window.removeEventListener("resize", run);
      resize.disconnect();
      mutations.disconnect();
    };
  }, []);

  // 卸载时收掉还没到点的光晕。
  useEffect(() => {
    const timers = landed.current;
    return () => {
      for (const [el, timer] of timers) {
        clearTimeout(timer);
        el.removeAttribute("data-landed");
      }
      timers.clear();
    };
  }, []);

  const byNode = new Map<string, SessionSummary>();
  for (const summary of Object.values(sessions)) byNode.set(agentNodeId(summary.id), summary);
  const shown = hints.flatMap((hint) => {
    const entries = hint.ids.flatMap((id) => byNode.get(id) ?? []);
    const nearest = entries[0];
    if (!nearest) return [];
    const dir = t(DIRECTION[hint.edge]);
    const label = entries.length === 1 ? t("edgeHint.one", { dir, title: nearest.title }) : t("edgeHint.many", { dir, n: entries.length, title: nearest.title });
    const rows = entries.slice(0, MAX_ROWS).map((entry) => `${entry.title} · ${phaseLabel(entry.phase, t)}`);
    if (entries.length > MAX_ROWS) rows.push(t("edgeHint.more", { n: entries.length - MAX_ROWS }));
    rows.push(t(entries.length === 1 ? "edgeHint.goOne" : "edgeHint.goNearest"));
    return [{ edge: hint.edge, count: entries.length, label, tip: rows.join("\n") }];
  });

  // 出现、消失的是哪几个方向、数量的位数变没变（决定按钮多宽），才需要重排；会话状态的其他变化不动位置。
  const layoutKey = shown.map((hint) => `${hint.edge}:${hint.count > 99 ? "99+" : hint.count}`).join(",");
  useLayoutEffect(() => {
    relayout.current?.();
  }, [layoutKey]);

  // 读屏：新出现（或又多了一个）时读一遍，全部消失后清空，下一次相同的文字才会再读。
  const total = shown.reduce((sum, hint) => sum + hint.count, 0);
  const announced = useRef(0);
  const labels = shown.map((hint) => hint.label).join(". ");
  useEffect(() => {
    if (total > announced.current) setAnnouncement(labels);
    else if (total === 0) setAnnouncement("");
    announced.current = total;
  }, [total, labels]);

  const go = (edge: Edge, event: MouseEvent<HTMLButtonElement>): void => {
    const id = engine.arrivals.go(edge);
    const scene = rootRef.current?.closest(".scene");
    const el = id === undefined ? undefined : [...(scene?.querySelectorAll<HTMLElement>("[data-node-id]") ?? [])].find((candidate) => candidate.dataset["nodeId"] === id);
    if (!el) return;
    clearTimeout(landed.current.get(el));
    el.setAttribute("data-landed", "");
    landed.current.set(el, setTimeout(() => {
      el.removeAttribute("data-landed");
      landed.current.delete(el);
    }, LANDED_MS));
    // 键盘触发的点击 detail 为 0。
    if (event.detail === 0) el.focus({ preventScroll: true });
  };

  return (
    <div className="edge-hints" ref={rootRef}>
      {shown.map((hint) => (
        <button key={hint.edge} type="button" className="edge-hint" data-edge={hint.edge} data-multi={hint.count > 1 ? "" : undefined}
          aria-label={hint.label} aria-description={hint.tip} data-tip={hint.tip} onClick={(event) => go(hint.edge, event)}>
          <Icon name={ARROW[hint.edge]} size={15} />
          {hint.count > 1 ? <span className="edge-hint-count num" aria-hidden="true">{hint.count > 99 ? "99+" : hint.count}</span> : null}
        </button>
      ))}
      <span className="sr-only" aria-live="polite">{announcement}</span>
    </div>
  );
}
