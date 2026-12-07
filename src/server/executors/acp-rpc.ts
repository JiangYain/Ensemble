import { asRecord, str, type Json } from "./common";
import type { JsonlProcess } from "./process";
import { exitMessage, PendingRequests } from "./rpc";

/**
 * ACP（Agent Client Protocol，协议版本 1）的服务端连接：stdio 上每行一个 JSON 的 JSON-RPC 2.0。
 * DSH、agy 等原生 ACP 执行端共用这一份。与 Codex 的区别：消息带 `jsonrpc: "2.0"`；
 * `session/prompt` 的响应就是这一轮的结束（可能要几十分钟），所以它的等待不能设超时（用 NO_TIMEOUT_MS）。
 * 这里只管传输：编号、等待项、超时、进程退出时一并失败；握手、会话与事件含义由各执行端决定。
 */

/** “不设超时”：setTimeout 的最大值（再大会被 Node 当成 1ms 立刻触发）。 */
export const NO_TIMEOUT_MS = 2_147_483_647;

export type RpcId = number | string;

/**
 * 对端明确拒绝了某个请求（JSON-RPC error）。进程退出、超时等传输层失败是普通 Error，不是它。
 * `peer` 是对端的名字，只用于错误信息（`DSH rejected "session/prompt": …`）。
 */
export class AcpRpcError extends Error {
  readonly method: string;
  readonly code: number;
  readonly data: unknown;
  /** 对端给出的原始说明，不含 Ensemble 加的前缀；错误归类与展示用它。 */
  readonly reason: string;
  readonly peer: string;

  constructor(method: string, code: number, reason: string, data?: unknown, peer = "ACP agent") {
    super(`${peer} rejected "${method}": ${reason}`);
    this.name = "AcpRpcError";
    this.method = method;
    this.code = code;
    this.data = data;
    this.reason = reason;
    this.peer = peer;
  }
}

export interface AcpRpcHandlers {
  onNotification(method: string, params: Json): void;
  /** 对端发来的请求（例如 session/request_permission）：处理方必须调用 respond / respondError。 */
  onServerRequest(id: RpcId, method: string, params: Json): void;
}

export class AcpRpc {
  private seq = 0;
  private readonly pending: PendingRequests<number, unknown>;

  /** `peer` 是对端的名字（“DSH”“agy”），用在“没有回应 / 已退出 / 拒绝了请求”这类错误信息里。 */
  constructor(
    private readonly proc: JsonlProcess,
    private readonly handlers: AcpRpcHandlers,
    protected readonly peer: string,
  ) {
    this.pending = new PendingRequests<number, unknown>(peer);
    proc.onMessage((message) => this.dispatch(message));
    proc.onExit((info) => this.failAll(new Error(exitMessage(peer, info))));
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = 30_000): Promise<T> {
    const id = ++this.seq;
    const message = params === undefined ? { jsonrpc: "2.0", id, method } : { jsonrpc: "2.0", id, method, params };
    return this.pending.request(id, method, timeoutMs, () => this.proc.send(message)) as Promise<T>;
  }

  /** 通知没有响应；返回消息是否已提交给进程（进程已退出时为 false）。 */
  notify(method: string, params?: unknown): boolean {
    return this.proc.send(params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params });
  }

  respond(id: RpcId, result: unknown): boolean {
    return this.proc.send({ jsonrpc: "2.0", id, result });
  }

  respondError(id: RpcId, code: number, message: string): boolean {
    return this.proc.send({ jsonrpc: "2.0", id, error: { code, message } });
  }

  failAll(error: Error): void {
    this.pending.failAll(error);
  }

  /** 把对端的 JSON-RPC error 变成异常；有自己错误类的执行端（例如 DSH 的 DshRpcError）覆盖它，让既有的 instanceof 判断照旧成立。 */
  protected rejection(method: string, code: number, reason: string, data: unknown): AcpRpcError {
    return new AcpRpcError(method, code, reason, data, this.peer);
  }

  private dispatch(message: unknown): void {
    const record = asRecord(message);
    if (!record) return;
    const id = record["id"];
    const method = str(record["method"]);

    if (method !== undefined) {
      const params = asRecord(record["params"]) ?? {};
      if (typeof id === "number" || typeof id === "string") this.handlers.onServerRequest(id, method, params);
      else this.handlers.onNotification(method, params);
      return;
    }

    const pending = typeof id === "number" ? this.pending.take(id) : undefined;
    if (!pending) return;
    const error = asRecord(record["error"]);
    if (error) {
      const code = typeof error["code"] === "number" ? error["code"] : -32000;
      pending.reject(this.rejection(pending.what, code, str(error["message"]) ?? "unknown error", error["data"]));
    } else {
      pending.resolve(record["result"]);
    }
  }
}
