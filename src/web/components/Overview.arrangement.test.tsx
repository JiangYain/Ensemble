import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replay, toSummary } from "@shared/projection";
import { EventLog, testOrigin } from "@shared/testing";
import type { SessionSummary } from "@shared/types";
import { setLang, setViewMode, store } from "../lib/app";
import { buildWorkspaces, scopeKey } from "../lib/workspaces";
import { SceneEngine } from "../scene/engine";
import { fitArea, layoutScene } from "../scene/layout";
import { Overview } from "./Overview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * “重置节点布局”常驻右下角比例尺（用户的决定）：只要比例尺在（概览是画布、不是空画布），它就在、始终可点，
 * 不看有没有拖过节点、现在的排布有没有偏离规划——比例尺的结构与宽度因此恒定，不会随拖动、会话到达或重排伸缩。
 * 已有的卡原地不动之后（LAYOUT2 · W4），整体重排只能靠它：现在的排布与全新规划不同时，即使从没拖过节点，点它也要把全部卡整体排回规划；
 * 没有东西可排时点它同样无妨（Overview.workspace.test.tsx 管“缩小之后从网格回到树形”）。
 * 聚焦页与概览之间切换时画布会卸载再挂载（引擎与它持有的排布不随之重置），按钮与排布都要原样回来，不能被新挂载的组件状态吃掉。
 * 卡片位置读的是节点元素的 `translate`（弹簧落定之后），与同一个窗口里这批会话的全新规划逐卡比较（做法同 Overview.window.test.tsx）。
 */

const REPO = "C:\\Users\\alice\\Desktop\\Ensemble";
const ORIGIN = "cursor:grow";
/** 这块画布所属的空间：引擎按它记各空间的相机、手动位置与“重置节点布局”记下的排布缩放。 */
const SPACE = scopeKey({ kind: "origin", key: ORIGIN });
/** 这个空间的手动位置存在 localStorage 的哪一项（见 scene/positions.ts）。 */
const POSITIONS_KEY = `ensemble.canvas.positions.v2:${SPACE}`;
/** 测试里每个元素的 `clientWidth` / `clientHeight`（`.scene` 的取景区域由它扣掉留白得来）。 */
const VIEW = { w: 1280, h: 800 };

/** Overview 自己的算法：视口扣掉留白、再量化到 16px。 */
const AREA = (() => {
  const next = fitArea(VIEW.w, VIEW.h);
  return { w: Math.round(next.w / 16) * 16, h: Math.round(next.h / 16) * 16 };
})();

function makeSession(id: string, title: string): SessionSummary {
  const log = new EventLog(id);
  log.created({
    id,
    title,
    harness: "cursor",
    origin: testOrigin({ key: ORIGIN, host: "cursor", hostLabel: "Cursor", workspace: REPO, hostTitle: "批量改造" }),
  });
  return toSummary(replay(log.events)!);
}

/** 画布上现在有 `count` 个根会话（会话 1 ~ count，创建先后同编号）。 */
const sessionsOf = (count: number): SessionSummary[] => Array.from({ length: count }, (_, idx) => makeSession(`ses_s${idx + 1}`, `子任务 ${idx + 1}`));

/**
 * 刷新页面时这批会话会得到的排布（同样的取景区域，全新规划）；给了 `zoom` 就是点“重置节点布局”之后的规划：
 * 引擎记下重置那一刻的缩放（`engine.getFill`），Overview 以它为缩放上限重新规划（layoutScene 的 `zoom`）。
 */
const freshSpots = (list: readonly SessionSummary[], zoom?: number): Record<string, string> =>
  Object.fromEntries(
    layoutScene(list, { area: AREA, grid: true, hideContextNodes: true, ...(zoom !== undefined ? { zoom, rearrange: true } : {}) })
      .nodes.filter((n) => n.kind === "agent")
      .map((n) => [n.id, `${n.x},${n.y}`]),
  );

describe("Overview · “重置节点布局”常驻比例尺：已有的卡原地不动之后整体重排只能靠它", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let previous: ReturnType<typeof store.get>;

  beforeEach(() => {
    previous = store.get();
    localStorage.clear();
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => VIEW.w });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => VIEW.h });
    setLang("zh");
    setViewMode("canvas");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)["clientWidth"];
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)["clientHeight"];
    vi.useRealTimers();
    store.set(previous);
    localStorage.clear();
  });

  /** 画布上现在有 `count` 个根会话；返回这批会话。`onPositions` 是组件对外的手动位置通知（不关心就不给）。 */
  const render = (engine: SceneEngine, count: number, onPositions?: (custom: boolean) => void): SessionSummary[] => {
    const list = sessionsOf(count);
    act(() => {
      store.set({ sessions: Object.fromEntries(list.map((s) => [s.id, s])) });
      root.render(
        <Overview
          engine={engine}
          scope={{ kind: "origin", key: ORIGIN }}
          workspaces={buildWorkspaces(list)}
          gitState={{ pending: false, tracked: new Set(), entries: new Map() }}
          onPositions={onPositions}
        />,
      );
    });
    return list;
  };
  const resetButton = (): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>('.canvas-scale button[aria-label="重置节点布局"]');
  /** “适应”按钮是比例尺里唯一带 `data-active` 的：相机归用户时亮起。 */
  const fitLit = (): boolean => host.querySelector('.canvas-scale button[aria-label^="适应画布"]')?.hasAttribute("data-active") === true;
  /** 比例尺的结构恒定：四个按钮（缩小、放大、适应画布、重置节点布局），重置在其中、没有被禁用，也不带“适应”那样的高亮。 */
  const expectPersistent = (when: string): void => {
    expect(host.querySelectorAll(".canvas-scale button"), `${when}：比例尺里恒为四个按钮`).toHaveLength(4);
    const button = resetButton();
    expect(button, `${when}：“重置节点布局”在比例尺里`).not.toBeNull();
    expect(button!.disabled, `${when}：它始终可点`).toBe(false);
    expect(button!.hasAttribute("data-active"), `${when}：它不带高亮，亮起的只会是“适应”`).toBe(false);
  };
  /** 聚焦页接管整块区域：概览整个卸载；回到概览时用同一个引擎重新挂载。 */
  const leaveAndReturn = (): void => {
    act(() => root.unmount());
    root = createRoot(host);
  };
  /** 让节点与相机的弹簧落定（远超弹簧自己落定所需的时间）。 */
  const settle = (): void => {
    act(() => {
      vi.advanceTimersByTime(4000);
    });
  };
  /** 用户眼前每张会话卡的位置（节点元素的 `translate`）。 */
  const spots = (): Record<string, string> =>
    Object.fromEntries(
      [...host.querySelectorAll<HTMLElement>(".node.agent[data-node-id]")].map((el) => {
        const [x, y] = el.style.translate.split(" ").map((part) => Number.parseFloat(part));
        return [el.dataset["nodeId"] as string, `${x},${y}`];
      }),
    );

  it("再次点击保持坐标，随后新到的会话也不移动旧卡", () => {
    const engine = new SceneEngine();
    const list = render(engine, 20);
    settle();
    act(() => resetButton()!.click());
    settle();
    const placed = spots();
    expect(placed).toEqual(freshSpots(list, engine.getFill(SPACE)));
    act(() => resetButton()!.click());
    settle();
    expect(spots()).toEqual(placed);
    render(engine, 21);
    settle();
    expect(spots()).toMatchObject(placed);
  });

  it("没拖过节点：刚排好、会话一个个到达（排布与全新规划不同）、点它之后，比例尺里都有它；点它把偏离规划的卡片整体排回全新规划", () => {
    const engine = new SceneEngine();
    let list = render(engine, 8);
    settle();
    expect(host.querySelector(".scene")?.hasAttribute("data-grid")).toBe(true);
    expect(spots(), "前提：刚排好的画布就是全新规划，没有东西可重排").toEqual(freshSpots(list));
    expectPersistent("刚排好的画布");

    for (let count = 9; count <= 40; count++) {
      list = render(engine, count);
      expectPersistent(`第 ${count} 个会话到达之后`);
    }
    settle();
    expect(localStorage.getItem(POSITIONS_KEY), "前提：没有拖过任何节点").toBeNull();
    expect(host.querySelectorAll(".node.agent")).toHaveLength(40);
    const drifted = spots();
    expect(drifted, "前提：已有的卡原地不动，现在的排布与全新规划不同：要靠这个按钮把它整体重排").not.toEqual(freshSpots(list));

    act(() => resetButton()?.click());
    settle();
    const fill = engine.getFill(SPACE);
    expect(fill, "点它就是“重置节点布局”：引擎记下了重置那一刻的缩放").toBeDefined();
    expect(spots(), "整体重排：每张卡都落在全新规划（带着重置记下的缩放）给的位置上").toEqual(freshSpots(list, fill));
    expect(spots(), "卡片确实被重排过").not.toEqual(drifted);
    expect(host.querySelectorAll(".node.agent")).toHaveLength(40);
    expectPersistent("点过它之后");
  });

  it("聚焦页回到概览（卸载再挂载，引擎沿用持有的排布）：排布就是规划本身时，入口仍在，卡片原样不动", () => {
    const engine = new SceneEngine();
    const list = render(engine, 8);
    settle();
    const before = spots();
    expect(before, "前提：排布就是规划本身").toEqual(freshSpots(list));
    expectPersistent("离开概览之前");

    leaveAndReturn();
    render(engine, 8);
    settle();
    expectPersistent("回到概览");
    expect(spots(), "回到概览：卡片一张没动").toEqual(before);
  });

  it("聚焦页回到概览：排布偏离规划时，已有的卡原地不动、入口仍在；点它同样把卡片整体排回全新规划", () => {
    const engine = new SceneEngine();
    let list = render(engine, 8);
    for (let count = 9; count <= 40; count++) list = render(engine, count);
    settle();
    const drifted = spots();
    expect(drifted, "前提：已有的卡原地不动，排布与全新规划不同").not.toEqual(freshSpots(list));
    expectPersistent("离开概览之前");

    // 卸载时这个组件的状态没了；按钮与排布都要靠引擎挂载时重放的东西回来，而不是等到下一个会话到达。
    leaveAndReturn();
    list = render(engine, 40);
    settle();
    expectPersistent("回到概览");
    expect(spots(), "回到概览：已有的卡原地不动，排布仍与规划不同").toEqual(drifted);

    act(() => resetButton()?.click());
    settle();
    expect(spots(), "回来之后点它：每张卡都落在全新规划（带着重置记下的缩放）给的位置上").toEqual(freshSpots(list, engine.getFill(SPACE)));
    expect(spots(), "卡片确实被重排过").not.toEqual(drifted);
    expectPersistent("点过它之后");
  });

  it("拖过节点（方向键微调同样算）：比例尺仍是同样的四个按钮，只有“适应”亮起；点它清掉手动位置、卡片回到全新规划，对外的 onPositions 照常通知", () => {
    const heard: boolean[] = [];
    const onPositions = (custom: boolean): void => {
      heard.push(custom);
    };
    const engine = new SceneEngine();
    const list = render(engine, 8, onPositions);
    settle();
    const home = spots();
    expect(heard.at(-1), "前提：没有手动位置").toBe(false);
    expect(fitLit(), "前提：相机还没被用户动过").toBe(false);
    expectPersistent("没拖过节点");

    act(() => engine.moveNode("agent:ses_s1", 48, 0));
    settle();
    const moved = spots();
    expect(moved["agent:ses_s1"], "ses_s1 被挪走了").not.toBe(home["agent:ses_s1"]);
    for (const [id, at] of Object.entries(home)) if (id !== "agent:ses_s1") expect(moved[id], `${id} 没动`).toBe(at);
    expect(localStorage.getItem(POSITIONS_KEY), "手动位置存下了").not.toBeNull();
    expect(heard.at(-1), "对外通知：现在有手动位置").toBe(true);
    expect(fitLit(), "相机归用户，“适应”亮起").toBe(true);
    expectPersistent("拖过节点之后");

    act(() => resetButton()?.click());
    settle();
    expect(localStorage.getItem(POSITIONS_KEY), "手动位置清掉了").toBeNull();
    expect(heard.at(-1), "对外通知：手动位置清掉了").toBe(false);
    expect(fitLit(), "重置之后相机回到自动取景，“适应”不再亮").toBe(false);
    expect(spots(), "卡片回到全新规划（带着重置记下的缩放）给的位置").toEqual(freshSpots(list, engine.getFill(SPACE)));
    expectPersistent("点过它之后");
  });
});
