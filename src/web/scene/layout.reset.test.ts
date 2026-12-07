import { describe, expect, it } from "vitest";
import { holdScale, layoutScene, type SceneLayout } from "./layout";
import { crossingsOf } from "./layout.crossings.fixtures";
import { inDir, node, overlapsOf, session } from "./layout.fixtures";
import { goldenCases } from "./layout.golden.fixtures";

const area = { w: 1120, h: 650 };
const options = { area, grid: true, hideContextNodes: true, zoom: 1 };
const reset = { ...options, rearrange: true };
const zoom = (layout: SceneLayout) => holdScale(layout.bounds, area, 1);

describe("重新排列全部节点", () => {
  it.each([3, 5, 7, 14, 20])("%i 个独立会话：减少穿卡、顺序稳定、缩放不退", (count) => {
    const sessions = Array.from({ length: count }, (_, i) => session(String(i), "one", i));
    const before = layoutScene(sessions, options);
    const after = layoutScene(sessions, reset);
    for (const layout of [before, after]) {
      const origin = node(layout, "origin:one");
      for (const agent of layout.nodes.filter((n) => n.kind === "agent")) expect(agent.x).toBeGreaterThan(origin.x + origin.w);
    }
    expect(crossingsOf(after).length).toBeLessThan(crossingsOf(before).length);
    if (count <= 7) expect(crossingsOf(after)).toEqual([]);
    expect(zoom(after)).toBeGreaterThanOrEqual(zoom(before));
    const readingOrder = after.nodes.filter((n) => n.kind === "agent").sort((a, b) => a.y - b.y || a.x - b.x);
    expect(readingOrder.map((n) => n.id)).toEqual(sessions.map((s) => `agent:${s.id}`));
    expect(layoutScene([...sessions].reverse(), reset).nodes).toEqual(after.nodes);
  });

  it("同时考虑两个上游，把交错的两组验收分支分开", () => {
    const sessions = ["a", "b", "c", "d"].map((id, i) => session(id, "one", i));
    sessions.push(session("j", "one", 4, { parentSessionId: "a", parentSessionIds: ["a", "d"] }),
      session("k", "one", 5, { parentSessionId: "b", parentSessionIds: ["b", "c"] }));
    const after = layoutScene(sessions, reset);
    const y = (id: string) => node(after, "agent:" + id).y;
    expect(Math.max(y("a"), y("d"))).toBeLessThan(Math.min(y("b"), y("c")));
    expect(y("j")).toBe((y("a") + y("d")) / 2);
    expect(y("k")).toBe((y("b") + y("c")) / 2);
    expect(crossingsOf(after)).toEqual([]);
  });

  it("跨来源的验收会话落在两个上游右侧，连同后续会话一起避开其他卡片", () => {
    const sessions = [session("a", "one", 0), session("b", "two", 1),
      session("p", "two", 2, { parentSessionId: "b" }),
      session("join", "one", 3, { parentSessionId: "a", parentSessionIds: ["a", "p"] }),
      session("next", "one", 4, { parentSessionId: "join" })];
    const after = layoutScene(sessions, reset);
    const at = (id: string) => node(after, "agent:" + id);
    for (const p of ["a", "p"]) expect(at("join").x).toBeGreaterThan(at(p).x + at(p).w);
    expect(at("next").x).toBeGreaterThan(at("join").x + at("join").w);
    expect(overlapsOf(after)).toEqual([]);
    expect(after.edges).toEqual(layoutScene(sessions, options).edges);
  });

  it("跨多个工作区时整组放置，目录、Git 与来源卡的锚点仍指向实际位置", () => {
    const sessions = [0, 1, 2, 3, 4, 5].flatMap((i) => [0, 1, 2].map((j) =>
      inDir(`s${i}-${j}`, `origin${i}`, i * 3 + j, "/repo/" + i)));
    const git = new Map(sessions.map((s) => [s.origin.key, "/repo"]));
    const layout = layoutScene(sessions, { ...reset, hideContextNodes: false, git });
    const context = layout.nodes.filter((n) => n.kind === "folder" || n.kind === "git");
    expect(context.length).toBeGreaterThan(0);
    for (const n of context) {
      const reference = node(layout, n.anchor!.id);
      expect([n.x - reference.x, n.y - reference.y]).toEqual([n.anchor!.dx, n.anchor!.dy]);
    }
    expect(overlapsOf(layout)).toEqual([]);
  });

  it("既有场景的节点、关系、整数坐标与无重叠约束在重排后仍成立", () => {
    for (const sample of goldenCases().filter((c) => c.options.grid && c.options.area)) {
      const before = layoutScene(sample.sessions, sample.options);
      const after = layoutScene(sample.sessions, { ...sample.options, rearrange: true });
      expect(after.edges, sample.name).toEqual(before.edges);
      expect(after.nodes.map((n) => n.id)).toEqual(before.nodes.map((n) => n.id));
      const byId = new Map(after.nodes.map((n) => [n.id, n]));
      for (const edge of after.edges) {
        const from = byId.get(edge.from)!;
        const to = byId.get(edge.to)!;
        if (from.kind === "origin" && to.kind === "agent") expect(to.x, sample.name).toBeGreaterThan(from.x + from.w);
      }
      expect(after.nodes.every((n) => Number.isInteger(n.x) && Number.isInteger(n.y))).toBe(true);
      expect(overlapsOf(after), sample.name).toEqual([]);
      const room = sample.options.area!;
      const cap = sample.options.zoom ?? 1;
      expect(holdScale(after.bounds, room, cap), sample.name).toBeGreaterThanOrEqual(holdScale(before.bounds, room, cap) - 1e-8);
      expect(crossingsOf(after).length, sample.name).toBeLessThanOrEqual(crossingsOf(before).length);
    }
  });
});
