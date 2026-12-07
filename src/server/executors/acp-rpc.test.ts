import { afterEach, describe, expect, it, vi } from "vitest";
import { AcpRpc, AcpRpcError, NO_TIMEOUT_MS, type AcpRpcHandlers, type RpcId } from "./acp-rpc";
import type { Json } from "./common";
import { DshRpc, DshRpcError, NO_TIMEOUT_MS as DSH_NO_TIMEOUT_MS } from "./dsh-rpc";
import type { ExitInfo, JsonlProcess } from "./process";

/** 只模拟 JsonlProcess 的消息收发与退出，不起任何进程。 */
function fakeProc() {
  const sent: unknown[] = [];
  let onMessage: ((message: unknown) => void) | undefined;
  let onExit: ((info: ExitInfo) => void) | undefined;
  let accepting = true;
  const proc = {
    pid: 1,
    exited: false,
    send: (message: unknown): boolean => {
      if (!accepting) return false;
      sent.push(message);
      return true;
    },
    onMessage: (listener: (message: unknown) => void): void => {
      onMessage = listener;
    },
    onExit: (listener: (info: ExitInfo) => void): void => {
      onExit = listener;
    },
    stderrTail: (): string => "",
    kill: async (): Promise<void> => undefined,
  } as unknown as JsonlProcess;
  return {
    proc,
    sent,
    receive: (message: unknown): void => onMessage?.(message),
    exit: (info: Partial<ExitInfo>): void => onExit?.({ code: null, signal: null, stderrTail: "", ...info } as ExitInfo),
    refuse: (): void => {
      accepting = false;
    },
  };
}

function handlers() {
  const notifications: Array<{ method: string; params: Json }> = [];
  const requests: Array<{ id: RpcId; method: string; params: Json }> = [];
  const value: AcpRpcHandlers = {
    onNotification: (method, params) => notifications.push({ method, params }),
    onServerRequest: (id, method, params) => requests.push({ id, method, params }),
  };
  return { value, notifications, requests };
}

function rig(peer = "agy") {
  const fake = fakeProc();
  const h = handlers();
  const rpc = new AcpRpc(fake.proc, h.value, peer);
  return { rpc, ...fake, ...h };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("AcpRpc：请求与响应", () => {
  it("请求带 jsonrpc 与递增编号；响应按编号交回结果", async () => {
    const { rpc, sent, receive } = rig();
    const first = rpc.request("session/new", { cwd: "x" });
    const second = rpc.request("session/list");
    expect(sent[0]).toEqual({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: "x" } });
    expect(sent[1]).toEqual({ jsonrpc: "2.0", id: 2, method: "session/list" });
    expect("params" in (sent[1] as object)).toBe(false);
    receive({ jsonrpc: "2.0", id: 2, result: { ok: 2 } });
    receive({ jsonrpc: "2.0", id: 1, result: { sessionId: "s" } });
    await expect(first).resolves.toEqual({ sessionId: "s" });
    await expect(second).resolves.toEqual({ ok: 2 });
  });

  it("重复的响应、已经没人等的编号、字符串编号都被忽略", async () => {
    const { rpc, receive } = rig();
    const pending = rpc.request("a");
    receive({ jsonrpc: "2.0", id: "1", result: "string id is not ours" });
    receive({ jsonrpc: "2.0", id: 99, result: "nobody waits" });
    receive({ jsonrpc: "2.0", id: 1, result: "first" });
    receive({ jsonrpc: "2.0", id: 1, result: "second" });
    await expect(pending).resolves.toBe("first");
  });

  it("对端的 JSON-RPC error 变成 AcpRpcError，带上对端名与原始说明", async () => {
    const { rpc, receive } = rig("agy");
    const pending = rpc.request("session/prompt");
    const caught = pending.catch((error: unknown) => error);
    receive({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Invalid params", data: { field: "prompt" } } });
    const error = await caught;
    expect(error).toBeInstanceOf(AcpRpcError);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: "AcpRpcError",
      message: 'agy rejected "session/prompt": Invalid params',
      method: "session/prompt",
      code: -32602,
      reason: "Invalid params",
      peer: "agy",
      data: { field: "prompt" },
    });
  });

  it("error 里缺 code 或 message 时用默认值", async () => {
    const { rpc, receive } = rig();
    const pending = rpc.request("x").catch((error: unknown) => error);
    receive({ jsonrpc: "2.0", id: 1, error: {} });
    expect(await pending).toMatchObject({ code: -32000, reason: "unknown error", message: 'agy rejected "x": unknown error' });
  });

  it("没指定对端名时 AcpRpcError 用通用名", () => {
    const error = new AcpRpcError("m", 1, "r");
    expect(error.message).toBe('ACP agent rejected "m": r');
    expect(error.peer).toBe("ACP agent");
  });
});

describe("AcpRpc：通知与对端发来的请求", () => {
  it("有 method 无 id 是通知；有 method 有 id 是对端的请求（数字或字符串编号）；缺 params 当空对象", () => {
    const { receive, notifications, requests } = rig();
    receive({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "plan" } } });
    receive({ jsonrpc: "2.0", method: "bare" });
    receive({ jsonrpc: "2.0", id: 7, method: "session/request_permission", params: { x: 1 } });
    receive({ jsonrpc: "2.0", id: "abc", method: "fs/read_text_file" });
    expect(notifications).toEqual([
      { method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "plan" } } },
      { method: "bare", params: {} },
    ]);
    expect(requests).toEqual([
      { id: 7, method: "session/request_permission", params: { x: 1 } },
      { id: "abc", method: "fs/read_text_file", params: {} },
    ]);
  });

  it("不是对象的消息忽略", () => {
    const { receive, notifications, requests } = rig();
    receive(5);
    receive(null);
    receive("text");
    receive([1]);
    expect(notifications).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("notify / respond / respondError 的消息形状，以及进程不接收时返回 false", () => {
    const { rpc, sent, refuse } = rig();
    expect(rpc.notify("session/cancel", { sessionId: "s" })).toBe(true);
    expect(rpc.notify("ping")).toBe(true);
    expect(rpc.respond(7, { outcome: { outcome: "cancelled" } })).toBe(true);
    expect(rpc.respondError("abc", -32601, "nope")).toBe(true);
    expect(sent).toEqual([
      { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s" } },
      { jsonrpc: "2.0", method: "ping" },
      { jsonrpc: "2.0", id: 7, result: { outcome: { outcome: "cancelled" } } },
      { jsonrpc: "2.0", id: "abc", error: { code: -32601, message: "nope" } },
    ]);
    refuse();
    expect(rpc.notify("x")).toBe(false);
    expect(rpc.respond(1, {})).toBe(false);
    expect(rpc.respondError(1, 1, "m")).toBe(false);
  });
});

describe("AcpRpc：传输层失败", () => {
  it("进程没在运行：请求立刻失败，是普通 Error", async () => {
    const { rpc, refuse } = rig();
    refuse();
    const error = await rpc.request("session/new").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(AcpRpcError);
    expect((error as Error).message).toBe('agy is not running (cannot send "session/new")');
  });

  it("超时：说明对端名、方法与秒数", async () => {
    vi.useFakeTimers();
    const { rpc } = rig();
    const pending = rpc.request("initialize", {}, 5_000);
    const assertion = expect(pending).rejects.toThrow('agy did not answer "initialize" within 5s');
    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
  });

  it("NO_TIMEOUT_MS 是 setTimeout 的上限，等再久也不超时；之后照常收到响应", async () => {
    expect(NO_TIMEOUT_MS).toBe(2_147_483_647);
    expect(DSH_NO_TIMEOUT_MS).toBe(NO_TIMEOUT_MS);
    vi.useFakeTimers();
    const { rpc, receive } = rig();
    let settled = false;
    const pending = rpc.request("session/prompt", {}, NO_TIMEOUT_MS).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
    expect(settled).toBe(false);
    receive({ jsonrpc: "2.0", id: 1, result: { stopReason: "end_turn" } });
    await expect(pending).resolves.toEqual({ stopReason: "end_turn" });
  });

  it("进程退出：所有等待项一起失败，文字说明退出码、信号或启动失败", async () => {
    const byCode = rig();
    const a = byCode.rpc.request("a").catch((error: unknown) => (error as Error).message);
    const b = byCode.rpc.request("b").catch((error: unknown) => (error as Error).message);
    byCode.exit({ code: 1 });
    expect(await Promise.all([a, b])).toEqual(["agy exited (code 1)", "agy exited (code 1)"]);

    const bySignal = rig();
    const c = bySignal.rpc.request("c").catch((error: unknown) => (error as Error).message);
    bySignal.exit({ signal: "SIGKILL" });
    expect(await c).toBe("agy exited (signal SIGKILL)");

    const byError = rig();
    const d = byError.rpc.request("d").catch((error: unknown) => (error as Error).message);
    byError.exit({ error: new Error("spawn ENOENT") });
    expect(await d).toBe("Failed to run agy: spawn ENOENT");
  });

  it("failAll 让所有等待项带同一个错误失败", async () => {
    const { rpc } = rig();
    const results = Promise.allSettled([rpc.request("a"), rpc.request("b")]);
    const reason = new Error("closed");
    rpc.failAll(reason);
    expect(await results).toEqual([
      { status: "rejected", reason },
      { status: "rejected", reason },
    ]);
  });
});

describe("DshRpc：沿用既有的名字与行为", () => {
  function dshRig() {
    const fake = fakeProc();
    const h = handlers();
    const rpc = new DshRpc(fake.proc, h.value);
    return { rpc, ...fake, ...h };
  }

  it("DshRpc 是 AcpRpc；协议消息与通用实现一致", async () => {
    const { rpc, sent, receive } = dshRig();
    expect(rpc).toBeInstanceOf(AcpRpc);
    const pending = rpc.request("initialize", { protocolVersion: 1 });
    expect(sent[0]).toEqual({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } });
    receive({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } });
    await expect(pending).resolves.toEqual({ protocolVersion: 1 });
  });

  it("拒绝请求时抛 DshRpcError：名字、文字与字段不变，同时也是 AcpRpcError", async () => {
    const { rpc, receive } = dshRig();
    const caught = rpc.request("session/prompt").catch((error: unknown) => error);
    receive({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "Internal error: turn failed: 401: bad key", data: { a: 1 } } });
    const error = await caught;
    expect(error).toBeInstanceOf(DshRpcError);
    expect(error).toBeInstanceOf(AcpRpcError);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: "DshRpcError",
      message: 'DSH rejected "session/prompt": Internal error: turn failed: 401: bad key',
      method: "session/prompt",
      code: -32603,
      reason: "Internal error: turn failed: 401: bad key",
      peer: "DSH",
      data: { a: 1 },
    });
  });

  it("DshRpcError 可以直接构造（既有测试与适配器这样用）", () => {
    const error = new DshRpcError("session/prompt", -32603, "boom", { x: 1 });
    expect(error).toBeInstanceOf(AcpRpcError);
    expect(error.name).toBe("DshRpcError");
    expect(error.message).toBe('DSH rejected "session/prompt": boom');
    expect(error.reason).toBe("boom");
    expect(error.data).toEqual({ x: 1 });
  });

  it("传输层失败的文字仍以 DSH 开头，且不是 DshRpcError", async () => {
    const exited = dshRig();
    const pending = exited.rpc.request("a").catch((error: unknown) => error);
    exited.exit({ code: 0 });
    const error = await pending;
    expect((error as Error).message).toBe("DSH exited (code 0)");
    expect(error).not.toBeInstanceOf(AcpRpcError);

    const refused = dshRig();
    refused.refuse();
    await expect(refused.rpc.request("session/new")).rejects.toThrow('DSH is not running (cannot send "session/new")');
  });
});
