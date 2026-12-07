import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { AcpRunEvents, acpBlockText, acpPlanOf, acpPromptUsage, acpToolCategory, type AcpRunEventsOptions } from "./acp-events";
import type { Json } from "./common";
import type { ExecutorDraft } from "./types";

// 样例按 ACP v1 的 schema 写成（session/update 的 update 对象），不是某一家实现的抓包。

const CWD = join(tmpdir(), "acp-events-proj");
const file = (...parts: string[]): string => join(CWD, ...parts);

function rig(options: AcpRunEventsOptions = {}) {
  const events: ExecutorDraft[] = [];
  let tick = 0;
  const now = (): string => new Date(Date.UTC(2026, 10, 30, 1, 0, tick++)).toISOString();
  const run = new AcpRunEvents("run_1", CWD, (draft) => events.push(draft), { now, ...options });
  const feed = (...updates: Json[]): void => {
    for (const update of updates) run.update(update);
  };
  const kinds = (): string[] => events.map((event) => event.kind);
  return { run, events, feed, kinds };
}

type Payloads = { [Event in ExecutorDraft as Event["kind"]]: Event["data"] };

function data<K extends keyof Payloads>(events: readonly ExecutorDraft[], kind: K): Payloads[K][] {
  return events.filter((event) => event.kind === kind).map((event) => event.data as Payloads[K]);
}

const msg = (text: string, extra: Json = {}): Json => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text }, ...extra });
const thought = (text: string, extra: Json = {}): Json => ({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text }, ...extra });
const call = (id: string, extra: Json = {}): Json => ({ sessionUpdate: "tool_call", toolCallId: id, ...extra });
const upd = (id: string, extra: Json = {}): Json => ({ sessionUpdate: "tool_call_update", toolCallId: id, ...extra });
const textContent = (text: string): Json => ({ type: "content", content: { type: "text", text } });
const diff = (path: string, oldText: string | null, newText: string): Json => ({ type: "diff", path, oldText, newText });
const usage = (extra: Json): Json => ({ sessionUpdate: "usage_update", ...extra });

describe("文字与推理", () => {
  it("连续的 agent_message_chunk 合成一个块：逐块 delta，收尾时带全文；事件都盖着运行号", () => {
    const { feed, events, kinds } = rig();
    feed(msg("Hel"), msg("lo "), msg("world"), call("t1", { title: "Read" }));
    expect(kinds()).toEqual(["assistant.delta", "assistant.delta", "assistant.delta", "assistant.completed", "tool.updated"]);
    expect(data(events, "assistant.delta")).toEqual([
      { itemId: "run_1:a1", text: "Hel" },
      { itemId: "run_1:a1", text: "lo " },
      { itemId: "run_1:a1", text: "world" },
    ]);
    expect(data(events, "assistant.completed")).toEqual([{ itemId: "run_1:a1", text: "Hello world" }]);
    expect(events.every((event) => event.runId === "run_1")).toBe(true);
  });

  it("推理与文字交替：各自收尾，各有自己的序号", () => {
    const { feed, events, kinds, run } = rig();
    feed(thought("a"), thought("b"), msg("x"), thought("c"), msg("y"));
    run.finish(false);
    expect(kinds()).toEqual([
      "reasoning.delta",
      "reasoning.delta",
      "reasoning.completed",
      "assistant.delta",
      "assistant.completed",
      "reasoning.delta",
      "reasoning.completed",
      "assistant.delta",
      "assistant.completed",
    ]);
    expect(data(events, "reasoning.delta").map((entry) => entry.itemId)).toEqual(["run_1:r1", "run_1:r1", "run_1:r2"]);
    expect(data(events, "reasoning.completed").map((entry) => entry.itemId)).toEqual(["run_1:r1", "run_1:r2"]);
    expect(data(events, "assistant.completed")).toEqual([
      { itemId: "run_1:a1", text: "x" },
      { itemId: "run_1:a2", text: "y" },
    ]);
  });

  it("messageId 变了就是新的一条；同一个 messageId、或这一段没带，都接着写", () => {
    const { feed, events, run } = rig();
    feed(msg("a", { messageId: "m1" }), msg("b", { messageId: "m1" }), msg("c"), msg("d", { messageId: "m2" }));
    run.finish(false);
    expect(data(events, "assistant.delta").map((entry) => entry.itemId)).toEqual(["run_1:a1", "run_1:a1", "run_1:a1", "run_1:a2"]);
    expect(data(events, "assistant.completed")).toEqual([
      { itemId: "run_1:a1", text: "abc" },
      { itemId: "run_1:a2", text: "d" },
    ]);
  });

  it("空块和没有内容的更新忽略；只有空白的块照常保留，但不算回答", () => {
    const { feed, events, kinds, run } = rig();
    feed(msg(""), { sessionUpdate: "agent_message_chunk" }, msg("\n"));
    expect(data(events, "assistant.delta")).toEqual([{ itemId: "run_1:a1", text: "\n" }]);
    run.finish(true);
    // 空白块收尾时带全文，但没有“最终回答 / 过程说明”的标记。
    expect(kinds()).toEqual(["assistant.delta", "assistant.completed"]);
  });

  it("非文字块只记有这么一块，不编造内容", () => {
    const { feed, events } = rig();
    feed({ sessionUpdate: "agent_message_chunk", content: { type: "image", data: "AAAA", mimeType: "image/png" } });
    expect(data(events, "assistant.delta")).toEqual([{ itemId: "run_1:a1", text: "[image]" }]);
    expect(acpBlockText({ type: "audio", data: "AAAA", mimeType: "audio/wav" })).toBe("[audio]");
    expect(acpBlockText({ type: "resource_link", uri: "file:///a.md", name: "a.md" })).toBe("[a.md](file:///a.md)");
    expect(acpBlockText({ type: "resource_link", uri: "file:///a.md" })).toBe("file:///a.md");
    expect(acpBlockText({ type: "resource", resource: { uri: "file:///a.md", text: "hello" } })).toBe("hello");
    expect(acpBlockText({ type: "resource", resource: { uri: "file:///a.bin", blob: "AAAA" } })).toBe("[resource: file:///a.bin]");
    expect(acpBlockText({ type: "text", text: "" })).toBe("");
    expect(acpBlockText({ type: "mystery" })).toBeUndefined();
    expect(acpBlockText(undefined)).toBeUndefined();
  });

  it("与时间线无关的更新不产生事件（用户消息回显、命令、模式、配置、标题）", () => {
    const { feed, events } = rig();
    feed(
      { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } },
      { sessionUpdate: "available_commands_update", availableCommands: [] },
      { sessionUpdate: "current_mode_update", currentModeId: "code" },
      { sessionUpdate: "config_option_update", configOptions: [] },
      { sessionUpdate: "session_info_update", title: "x" },
      { sessionUpdate: "something_new" },
      {},
    );
    expect(events).toEqual([]);
  });
});

describe("工具调用", () => {
  it("一次完整的调用：pending → in_progress → completed，只发有变化的字段", () => {
    const { feed, events } = rig();
    feed(call("c1", { title: "Run tests", kind: "execute", status: "pending" }));
    feed(upd("c1", { status: "in_progress", rawInput: { command: "npm test", cwd: "x" } }));
    feed(upd("c1", { status: "in_progress" }));
    feed(upd("c1", { status: "completed", content: [textContent("ok\n3 passed")], rawOutput: { exit_code: 0 } }));
    const updates = data(events, "tool.updated");
    expect(updates).toHaveLength(3);
    expect(updates[0]).toMatchObject({ callId: "c1", name: "execute", category: "shell", title: "Run tests", status: "running" });
    expect(updates[0]?.startedAt).toBeDefined();
    expect(updates[0]?.input).toBeUndefined();
    expect(updates[1]).toMatchObject({ callId: "c1", input: { text: "npm test", format: "text" } });
    expect(updates[1]?.status).toBeUndefined();
    expect(updates[2]).toMatchObject({ callId: "c1", status: "completed", exitCode: 0, output: { text: "ok\n3 passed" } });
    expect(updates[2]?.endedAt).toBeDefined();
    expect(data(events, "file.changed")).toEqual([]);
  });

  it("直接带结果到达的调用，以及没见过开始就来的 update：补一条开始，按能拿到的信息展示", () => {
    const { feed, events } = rig();
    feed(upd("u1", { title: "Search", kind: "search", status: "completed", content: [textContent("3 hits")] }));
    const [only] = data(events, "tool.updated");
    expect(only).toMatchObject({ callId: "u1", name: "search", category: "search", title: "Search", status: "completed", output: { text: "3 hits" } });
    expect(only?.startedAt).toBeDefined();
    expect(only?.endedAt).toBeDefined();
    // 没有 toolCallId 的更新没法对上任何调用，忽略。
    feed({ sessionUpdate: "tool_call", title: "x" }, { sessionUpdate: "tool_call_update", status: "completed" });
    expect(data(events, "tool.updated")).toHaveLength(1);
  });

  it("类别取自 kind；kind 缺失或为 other 时才按标题；不认识的 kind 当 other", () => {
    expect(acpToolCategory("read", "x")).toBe("read");
    expect(acpToolCategory("edit", "x")).toBe("edit");
    expect(acpToolCategory("delete", "x")).toBe("edit");
    expect(acpToolCategory("move", "x")).toBe("edit");
    expect(acpToolCategory("search", "x")).toBe("search");
    expect(acpToolCategory("execute", "x")).toBe("shell");
    expect(acpToolCategory("fetch", "x")).toBe("web");
    expect(acpToolCategory("switch_mode", "x")).toBe("plan");
    expect(acpToolCategory("think", "todo_write")).toBe("other");
    expect(acpToolCategory(undefined, "todo_write")).toBe("plan");
    expect(acpToolCategory("other", "mcp__fs__read")).toBe("mcp");
    expect(acpToolCategory(undefined, "Reading a file")).toBe("other");
    expect(acpToolCategory(undefined, undefined)).toBe("other");

    const { feed, events } = rig();
    feed(call("k", { title: "todo_write", kind: "teleport" }));
    expect(data(events, "tool.updated")[0]).toMatchObject({ name: "todo_write", category: "plan", title: "todo_write" });
  });

  it("文件类工具的标题里没提到路径就补上位置；标题已经提到、或不是文件类时不补", () => {
    const { feed, events } = rig();
    feed(
      call("r1", { title: "Reading file", kind: "read", locations: [{ path: file("src", "a.ts"), line: 3 }] }),
      call("r2", { title: "Read src/b.ts", kind: "read", locations: [{ path: file("src", "b.ts") }] }),
      call("r3", { title: "Edit a.ts", kind: "edit", locations: [{ path: file("src", "a.ts") }] }),
      call("r4", { title: "Reading files", kind: "read", locations: [{ path: "x/1.txt" }, { path: "x/2.txt" }] }),
      call("r5", { title: "Run ls", kind: "execute", locations: [{ path: CWD }] }),
      call("r6", { kind: "read", locations: [{ path: file("src", "c.ts") }] }),
      call("r7", {}),
    );
    expect(data(events, "tool.updated").map((entry) => entry.title)).toEqual([
      "Reading file — src/a.ts",
      "Read src/b.ts",
      "Edit a.ts",
      "Reading files — x/1.txt (+1)",
      "Run ls",
      "src/c.ts",
      "tool",
    ]);
  });

  it("标题折成一行；输入预览：execute 取命令（字符串或数组），其余是 JSON；空输入不显示", () => {
    const { feed, events } = rig();
    feed(
      call("i1", { title: "Run\n  the   thing", kind: "execute", rawInput: { command: ["bash", "-lc", "exit 3"] } }),
      call("i2", { title: "Fetch", kind: "fetch", rawInput: { url: "http://127.0.0.1:1/" } }),
      call("i3", { title: "Nothing", rawInput: {} }),
    );
    const [first, second, third] = data(events, "tool.updated");
    expect(first).toMatchObject({ title: "Run the thing", input: { text: "bash -lc exit 3", format: "text" } });
    expect(second?.input?.format).toBe("json");
    expect(second?.input?.text).toContain("http://127.0.0.1:1/");
    expect(third?.input).toBeUndefined();
  });

  it("迟到的“进行中”不会让已结束的调用退回；结束后的字段变化仍并入", () => {
    const { feed, events, run } = rig();
    feed(call("l1", { title: "T", kind: "read", status: "completed" }));
    feed(upd("l1", { status: "in_progress" }));
    expect(data(events, "tool.updated")).toHaveLength(1);
    expect(run.activeTools()).toEqual([]);
    feed(upd("l1", { title: "T2" }));
    const updates = data(events, "tool.updated");
    expect(updates).toHaveLength(2);
    expect(updates[1]).toEqual({ callId: "l1", title: "T2" });
  });

  it("输出取 content 里的文字；没有文字才用 rawOutput；terminal 引用不当作输出；diff 与文字并存时取文字", () => {
    const { feed, events } = rig();
    feed(
      call("o1", { title: "A", status: "completed", content: [{ type: "terminal", terminalId: "t1" }] }),
      call("o2", { title: "B", status: "completed", content: [diff(file("a.txt"), "x", "y"), textContent("applied")] }),
      call("o3", { title: "C", status: "completed", rawOutput: { rows: 3 } }),
      call("o4", { title: "D", status: "completed", content: [textContent("from content")], rawOutput: "ignored" }),
    );
    const [one, two, three, four] = data(events, "tool.updated");
    expect(one?.output).toBeUndefined();
    expect(two?.output?.text).toBe("applied");
    expect(three?.output?.format).toBe("json");
    expect(three?.output?.text).toContain('"rows": 3');
    expect(four?.output?.text).toBe("from content");
  });

  it("失败：错误取文字的首行（去掉 Error: 前缀），其次 rawOutput 的 error，都没有就是 Tool failed", () => {
    const { feed, events } = rig();
    feed(
      call("f1", { title: "A", status: "failed", content: [textContent("Error: old text not found\nsecond line")] }),
      call("f2", { title: "B", status: "failed", rawOutput: { error: "disk full" } }),
      call("f3", { title: "C", status: "failed" }),
    );
    expect(data(events, "tool.updated").map((entry) => [entry.status, entry.error])).toEqual([
      ["failed", "old text not found"],
      ["failed", "disk full"],
      ["failed", "Tool failed"],
    ]);
  });

  it("execute：只认 rawOutput 里明确给出的退出码；非零记为失败，没有就不去文字里猜", () => {
    const { feed, events } = rig();
    feed(
      call("x1", { title: "Run", kind: "execute", rawInput: { command: "exit 3" } }),
      upd("x1", { status: "completed", rawOutput: { exit_code: 3, output: "boom" } }),
      call("x2", { title: "Run", kind: "execute", status: "completed", content: [textContent("done\n[exit code: 3]")] }),
      call("x3", { title: "Read", kind: "read", status: "completed", rawOutput: { exit_code: 3 } }),
    );
    const updates = data(events, "tool.updated");
    expect(updates[1]).toMatchObject({ callId: "x1", status: "failed", exitCode: 3, error: "Exit code 3" });
    expect(updates[1]?.output?.text).toContain("boom");
    expect(updates[2]).toMatchObject({ callId: "x2", status: "completed" });
    expect(updates[2]?.exitCode).toBeUndefined();
    expect(updates[3]).toMatchObject({ callId: "x3", status: "completed" });
    expect(updates[3]?.exitCode).toBeUndefined();
  });

  it("仍在进行的调用：给出标识、名字、类别、协议状态与开始时间；结束后不再列出", () => {
    const { feed, run } = rig();
    feed(
      call("a", { title: "Reading file", kind: "read", status: "in_progress", locations: [{ path: file("a.ts") }] }),
      call("b", { title: "Run", kind: "execute" }),
    );
    expect(run.activeTools()).toEqual([
      { callId: "a", name: "read", category: "read", title: "Reading file — a.ts", kind: "read", status: "in_progress", startedAt: expect.any(String) },
      { callId: "b", name: "execute", category: "shell", title: "Run", kind: "execute", status: "pending", startedAt: expect.any(String) },
    ]);
    feed(upd("a", { status: "completed" }));
    expect(run.activeTools().map((tool) => tool.callId)).toEqual(["b"]);
  });
});

describe("文件变更", () => {
  it("pending 的 diff 不算；completed 才记，沿用先前给的 content；行数只数真正变了的行", () => {
    const { feed, events } = rig();
    feed(
      call("e1", {
        title: "Edit a.ts",
        kind: "edit",
        status: "pending",
        content: [diff(file("a.ts"), "one\ntwo\nthree", "one\nTWO\nthree")],
        locations: [{ path: file("a.ts") }],
      }),
    );
    expect(data(events, "file.changed")).toEqual([]);
    // 没有文字、没有 rawOutput 时，工具的输出就是它给出的 diff。
    expect(data(events, "tool.updated")[0]?.output).toMatchObject({ text: "@@ a.ts @@\n-two\n+TWO", format: "diff" });
    feed(upd("e1", { status: "in_progress" }));
    expect(data(events, "file.changed")).toEqual([]);
    feed(upd("e1", { status: "completed" }));
    expect(events.slice(-2).map((event) => event.kind)).toEqual(["tool.updated", "file.changed"]);
    expect(data(events, "file.changed")).toEqual([
      {
        callId: "e1",
        files: [{ path: "a.ts", change: "modified", addedLines: 1, removedLines: 1, diff: { text: "-two\n+TWO", truncated: false, chars: 9, format: "diff" } }],
      },
    ]);
  });

  it("新建文件（oldText 为 null）→ created，行数取新内容；重复的 completed 不重复记", () => {
    const { feed, events } = rig();
    feed(call("n1", { title: "Write", kind: "edit", status: "completed", content: [diff(file("new.txt"), null, "a\nb\nc\n")] }));
    feed(upd("n1", { status: "completed", title: "Write new.txt" }));
    expect(data(events, "file.changed")).toEqual([{ callId: "n1", files: [{ path: "new.txt", change: "created", addedLines: 3 }] }]);
  });

  it("新旧文本相同不算改动，也不会被 locations 补成“已修改”", () => {
    const { feed, events } = rig();
    feed(call("s1", { title: "Edit", kind: "edit", status: "completed", content: [diff(file("same.txt"), "same", "same")], locations: [{ path: file("same.txt") }] }));
    expect(data(events, "file.changed")).toEqual([]);
  });

  it("同一路径的多个 diff 合并：行数相加，diff 依次拼接", () => {
    const { feed, events } = rig();
    feed(call("m1", { title: "Edit", kind: "edit", status: "completed", content: [diff(file("m.txt"), "a\nb", "a\nB"), diff(file("m.txt"), "c\nd", "c\nD")] }));
    expect(data(events, "file.changed")).toEqual([
      {
        callId: "m1",
        files: [{ path: "m.txt", change: "modified", addedLines: 2, removedLines: 2, diff: expect.objectContaining({ text: "-b\n+B\n-d\n+D", format: "diff" }) }],
      },
    ]);
  });

  it("失败的写入、只读类 kind 里的 diff 都不产生文件变更", () => {
    const { feed, events } = rig();
    feed(
      call("f1", { title: "Edit", kind: "edit", content: [diff(file("a.txt"), "x", "y")] }),
      upd("f1", { status: "failed", content: [textContent("Error: old text not found")] }),
      call("f2", { title: "Read", kind: "read", status: "completed", content: [diff(file("b.txt"), "x", "y")] }),
      call("f3", { title: "Search", kind: "search", status: "completed", content: [diff(file("c.txt"), null, "y")] }),
    );
    expect(data(events, "file.changed")).toEqual([]);
    expect(data(events, "tool.updated").find((entry) => entry.callId === "f1" && entry.status === "failed")).toMatchObject({ error: "old text not found" });
  });

  it("单凭工具的导航位置不会登记文件变更", () => {
    const { feed, events } = rig();
    feed(
      call("p1", { title: "Edit", kind: "edit", status: "completed", locations: [{ path: file("x.ts") }] }),
      call("p2", { title: "Delete", kind: "delete", status: "completed", locations: [{ path: file("old.ts") }] }),
      call("p3", { title: "Move", kind: "move", status: "completed", locations: [{ path: file("a.ts") }, { path: file("b.ts") }] }),
      call("p4", { title: "Run", kind: "execute", status: "completed", locations: [{ path: file("y.ts") }] }),
      call("p5", { title: "Edit", kind: "edit", status: "in_progress", locations: [{ path: file("z.ts") }] }),
      call("p6", { title: "Edit", kind: "edit", status: "failed", locations: [{ path: file("w.ts") }] }),
    );
    expect(data(events, "file.changed")).toEqual([]);
  });

  it("只记录 diff 给出的改动路径和行数", () => {
    const { feed, events } = rig();
    feed(call("q1", { title: "Edit", kind: "edit", status: "completed", content: [diff(file("a.txt"), "x", "y")], locations: [{ path: file("a.txt") }, { path: file("b.txt") }] }));
    const [changed] = data(events, "file.changed");
    expect(changed?.files.map((entry) => [entry.path, entry.change, entry.addedLines])).toEqual([
      ["a.txt", "modified", 1],
    ]);
  });

  it("normalizes file URIs and Windows drive pathnames from agy diffs", () => {
    const { feed, events } = rig();
    const target = pathToFileURL(file("receipt.txt"));
    const rawPaths = process.platform === "win32" ? [target.href, target.pathname] : [target.href];
    rawPaths.forEach((raw, index) => feed(call(String(index), { kind: "edit", status: "completed", content: [diff(raw, null, "OK")] })));
    expect(data(events, "file.changed").map((entry) => entry.files[0]?.path)).toEqual(rawPaths.map(() => "receipt.txt"));
  });
});

describe("收尾与取消", () => {
  const busy = () => {
    const r = rig();
    r.feed(call("a", { title: "Run", kind: "execute", status: "in_progress" }), call("b", { title: "Read", kind: "read", status: "completed" }));
    return r;
  };

  it("失败或中断：不替没有结束事件的工具补“完成”，也不说成“已取消”", () => {
    const { run, events } = busy();
    const before = events.length;
    run.finish(false);
    expect(events).toHaveLength(before);
    expect(run.activeTools().map((tool) => tool.callId)).toEqual(["a"]);
  });

  it("正常结束时仍在进行的工具同样不会被记成完成", () => {
    const { run, events } = busy();
    const before = events.length;
    run.finish(true);
    expect(events.slice(before).filter((event) => event.kind === "tool.updated")).toEqual([]);
  });

  it("调用方确认取消后：仍在进行的工具记为 cancelled，已结束的不动", () => {
    const { run, events } = busy();
    const before = events.length;
    run.finish(false, { cancelled: true });
    const tail = events.slice(before);
    expect(tail).toHaveLength(1);
    expect(tail[0]).toMatchObject({ kind: "tool.updated", runId: "run_1", data: { callId: "a", status: "cancelled" } });
    expect(data(tail, "tool.updated")[0]?.endedAt).toBeDefined();
    expect(run.activeTools()).toEqual([]);
  });

  it("取消时没写完的文字块也收尾，且不补 final / commentary", () => {
    const { feed, run, events, kinds } = rig();
    feed(msg("partial"));
    run.finish(true, { cancelled: true });
    expect(kinds()).toEqual(["assistant.delta", "assistant.completed"]);
    expect(data(events, "assistant.completed")).toEqual([{ itemId: "run_1:a1", text: "partial" }]);
  });

  it("正常结束补阶段：写在最后一次工具调用之后的最后一段是 final，更早的是 commentary", () => {
    const { feed, run, events } = rig();
    feed(msg("Let me look."), call("t", { title: "Read", kind: "read", status: "completed" }), msg("All "), msg("done."));
    run.finish(true);
    expect(data(events, "assistant.completed")).toEqual([
      { itemId: "run_1:a1", text: "Let me look." },
      { itemId: "run_1:a2", text: "All done." },
      { itemId: "run_1:a1", phase: "commentary" },
      { itemId: "run_1:a2", phase: "final" },
    ]);
  });

  it("没有工具调用时，多段文字里只有最后一段是 final", () => {
    const { feed, run, events } = rig();
    feed(msg("first", { messageId: "m1" }), msg("second", { messageId: "m2" }));
    run.finish(true);
    expect(data(events, "assistant.completed").slice(-2)).toEqual([
      { itemId: "run_1:a1", phase: "commentary" },
      { itemId: "run_1:a2", phase: "final" },
    ]);
  });

  it("文字之后又跟了工具调用、之后再没写过文字：都是 commentary，不凭空指定最终回答", () => {
    const { feed, run, events } = rig();
    feed(msg("Checking."), call("t", { title: "Run", kind: "execute", status: "in_progress" }));
    run.finish(true);
    expect(data(events, "assistant.completed")).toEqual([
      { itemId: "run_1:a1", text: "Checking." },
      { itemId: "run_1:a1", phase: "commentary" },
    ]);
  });

  it("没有正常结束（completed 为 false）就不给文字标阶段", () => {
    const { feed, run, events } = rig();
    feed(msg("x"));
    run.finish(false);
    expect(data(events, "assistant.completed")).toEqual([{ itemId: "run_1:a1", text: "x" }]);
  });

  it("finish 之后到达的更新不再产生事件；重复 finish 无效", () => {
    const { feed, run, events } = rig();
    feed(msg("a"));
    run.finish(false);
    const count = events.length;
    feed(msg("b"), call("z", { title: "t" }), { sessionUpdate: "plan", entries: [{ content: "p", status: "pending" }] }, usage({ used: 1 }));
    run.finish(true, { cancelled: true });
    expect(events).toHaveLength(count);
  });
});

describe("计划", () => {
  it("整份替换：字段映射、未知状态当 pending、空条目跳过；整份原样重发不重复记", () => {
    const { feed, events } = rig();
    const entries = [
      { content: "A", priority: "high", status: "completed" },
      { content: "B", priority: "medium", status: "in_progress" },
      { content: "C", priority: "low", status: "weird" },
      { content: "  ", priority: "low", status: "pending" },
    ];
    feed({ sessionUpdate: "plan", entries });
    feed({ sessionUpdate: "plan", entries });
    expect(data(events, "plan.updated")).toEqual([
      {
        entries: [
          { text: "A", status: "completed" },
          { text: "B", status: "in_progress" },
          { text: "C", status: "pending" },
        ],
      },
    ]);
    feed({ sessionUpdate: "plan", entries: [{ content: "A", priority: "high", status: "completed" }] });
    expect(data(events, "plan.updated")).toHaveLength(2);
  });

  it("没有 entries、或条目全不可用的更新不是“清空计划”；明确给出的空清单才是", () => {
    const { feed, events } = rig();
    feed({ sessionUpdate: "plan" }, { sessionUpdate: "plan", entries: "nope" }, { sessionUpdate: "plan", entries: [{ content: "", status: "pending" }, 7] });
    expect(events).toEqual([]);
    feed({ sessionUpdate: "plan", entries: [] });
    expect(data(events, "plan.updated")).toEqual([{ entries: [] }]);
    expect(acpPlanOf(undefined)).toBeUndefined();
  });
});

describe("用量", () => {
  it("usage_update 只报 used / size；没有的不估算；没变的不重复记", () => {
    const { feed, events } = rig();
    feed(usage({ used: 7170, size: 1_000_000 }), usage({ used: 7170, size: 1_000_000 }));
    feed(usage({ used: 5 }));
    feed(usage({}), usage({ used: -1, size: "big" }), usage({ used: Number.NaN }));
    expect(data(events, "usage.updated")).toEqual([
      { usage: { contextTokens: 7170, contextWindow: 1_000_000 } },
      { usage: { contextTokens: 5 } },
    ]);
  });

  it("没给费用基准就不上报花费（cost 是整个会话的累计值），但 sessionCost 如实留给调用方", () => {
    const { feed, events, run } = rig();
    expect(run.sessionCost).toBeUndefined();
    feed(usage({ used: 5, size: 10, cost: { amount: 0.5, currency: "USD" } }));
    expect(data(events, "usage.updated")).toEqual([{ usage: { contextTokens: 5, contextWindow: 10 } }]);
    expect(run.sessionCost).toEqual({ amount: 0.5, currency: "USD" });
  });

  it("给了基准且币种是 USD：上报这一轮的花费；别的币种、低于基准都不报", () => {
    const usd = rig({ costBaselineUsd: 0.25 });
    usd.feed(usage({ used: 1, size: 2, cost: { amount: 0.75, currency: "usd" } }));
    expect(data(usd.events, "usage.updated")).toEqual([{ usage: { contextTokens: 1, contextWindow: 2, costUsd: 0.5 } }]);

    const cny = rig({ costBaselineUsd: 0 });
    cny.feed(usage({ used: 1, size: 2, cost: { amount: 3, currency: "CNY" } }));
    expect(data(cny.events, "usage.updated")).toEqual([{ usage: { contextTokens: 1, contextWindow: 2 } }]);

    const reset = rig({ costBaselineUsd: 1 });
    reset.feed(usage({ used: 1, size: 2, cost: { amount: 0.1, currency: "USD" } }));
    expect(data(reset.events, "usage.updated")).toEqual([{ usage: { contextTokens: 1, contextWindow: 2 } }]);
    // 只有费用、没有 used / size：基准内的费用也可以单独上报。
    const only = rig({ costBaselineUsd: 0 });
    only.feed(usage({ cost: { amount: 0.5, currency: "USD" } }));
    expect(data(only.events, "usage.updated")).toEqual([{ usage: { costUsd: 0.5 } }]);
  });
});

describe("session/prompt 响应里的 usage", () => {
  it("逐字段照搬：thoughtTokens 记为 reasoningTokens，不再加进 outputTokens", () => {
    expect(acpPromptUsage({ inputTokens: 1200, outputTokens: 300, cachedReadTokens: 1000, thoughtTokens: 120, totalTokens: 1500 })).toEqual({
      inputTokens: 1200,
      outputTokens: 300,
      cachedTokens: 1000,
      reasoningTokens: 120,
      totalTokens: 1500,
    });
  });

  it("缺的数字不补：没有 totalTokens 就不用输入加输出凑一个", () => {
    expect(acpPromptUsage({ inputTokens: 10, outputTokens: 5 })).toEqual({ inputTokens: 10, outputTokens: 5 });
    expect(acpPromptUsage({ totalTokens: 9 })).toEqual({ totalTokens: 9 });
    expect(acpPromptUsage({ thoughtTokens: 7 })).toEqual({ reasoningTokens: 7 });
    expect(acpPromptUsage({ cachedReadTokens: 3 })).toEqual({ cachedTokens: 3 });
  });

  it("上报的 0 就是 0，保留", () => {
    expect(acpPromptUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 })).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  });

  it("缓存大于输入、推理大于输出时与子集口径矛盾：不上报那一项，其余数字不改", () => {
    expect(acpPromptUsage({ inputTokens: 10, cachedReadTokens: 20, outputTokens: 5, thoughtTokens: 8 })).toEqual({ inputTokens: 10, outputTokens: 5 });
  });

  it("不是对象、没有可用字段、字段不是非负数字：返回 undefined", () => {
    expect(acpPromptUsage(undefined)).toBeUndefined();
    expect(acpPromptUsage(null)).toBeUndefined();
    expect(acpPromptUsage("12")).toBeUndefined();
    expect(acpPromptUsage([1, 2])).toBeUndefined();
    expect(acpPromptUsage({})).toBeUndefined();
    expect(acpPromptUsage({ cachedWriteTokens: 4 })).toBeUndefined();
    expect(acpPromptUsage({ inputTokens: "12", outputTokens: -1, totalTokens: Number.NaN, thoughtTokens: Number.POSITIVE_INFINITY })).toBeUndefined();
  });
});
