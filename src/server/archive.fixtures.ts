/**
 * 仅供测试使用：归档与留存的测试里，history-fixtures 没有的会话形状。
 */

import { EventLog, USER } from "@shared/testing";
import type { SessionId } from "@shared/types";
import { DAY, NOW } from "./history-fixtures";
import type { EventStore } from "./store";

export interface ReadyUnconfirmedOptions {
  /** 创建时刻（毫秒，缺省是 NOW 往前 30 天）；之后每条事件各晚 100 毫秒。 */
  at?: number;
  parent?: SessionId;
  /** 有上级时的层数，缺省 1。 */
  depth?: number;
}

/**
 * 把一个“待命、但还有一条补充消息没被确认”的会话写进存储：阶段是 ready（没有运行），`messages.pending` 是 1。
 * 归档与留存的口径里，待命的会话可以归档；有消息没被确认的会话（待命的也一样）仍然不行，而且它不算稳定，不会被冷存。
 * history-fixtures 的 `ready` 没有这条消息，`pending` 又是“运行已完成再加一条没被确认的消息”，所以“待命且有未确认消息”要在这里补上。
 */
export async function seedReadyUnconfirmed(store: EventStore, id: SessionId, options: ReadyUnconfirmedOptions = {}): Promise<void> {
  const start = options.at ?? NOW - 30 * DAY;
  const log = new EventLog(id, start);
  log.created({
    // 与 history-fixtures 一样：会话树按创建时间排序，让 meta 里的 createdAt 与第一条事件对得上。
    createdAt: new Date(start).toISOString(),
    ...(options.parent ? { parentSessionId: options.parent, depth: options.depth ?? 1 } : {}),
  });
  log.push({ kind: "session.status", data: { status: "idle" } }, { source: "ensemble" });
  log.message("msg_1", "follow_up", "One more thing", USER);
  for (const event of log.events) store.append(event);
  await store.flush();
}
