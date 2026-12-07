import type { JsonlProcess } from "./process";
import { AcpRpc, AcpRpcError, type AcpRpcHandlers } from "./acp-rpc";

/**
 * dsh 的 ACP 服务：JSON-RPC 传输已抽到 acp-rpc.ts（与 agy 等原生 ACP 执行端共用），这里只保留 DSH 既有的名字：
 * `DshRpc`（对端名固定为 “DSH”）、`DshRpcError`（它是 AcpRpcError 的子类，`instanceof` 两种都成立；名字与错误文本不变）、
 * `NO_TIMEOUT_MS`、`RpcId`、`DshRpcHandlers`。
 */

export { NO_TIMEOUT_MS, type RpcId } from "./acp-rpc";

/** dsh 明确拒绝了某个请求（JSON-RPC error）。进程退出、超时等传输层失败是普通 Error，不是它。 */
export class DshRpcError extends AcpRpcError {
  constructor(method: string, code: number, reason: string, data?: unknown) {
    super(method, code, reason, data, "DSH");
    this.name = "DshRpcError";
  }
}

export type DshRpcHandlers = AcpRpcHandlers;

export class DshRpc extends AcpRpc {
  constructor(proc: JsonlProcess, handlers: DshRpcHandlers) {
    super(proc, handlers, "DSH");
  }

  protected override rejection(method: string, code: number, reason: string, data: unknown): DshRpcError {
    return new DshRpcError(method, code, reason, data);
  }
}
