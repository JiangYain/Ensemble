/**
 * 投影用的会话状态：`SessionState` 的形状，以及从 `session.created` 创建它（`createState`）。
 *
 * 这里只有类型与创建，没有任何事件处理：改状态的原语在 projection-timeline.ts，各类事件的处理在 projection-handlers-*.ts，
 * 派生与摘要在 projection-derive.ts / projection-summary.ts。它们都只 `import type { SessionState }` 从这里来；
 * 本文件不导入同目录的任何 projection-*.ts，所以依赖方向始终是单向的。
 */

import type { EnsembleEvent } from "./events";
import type { QuestionId } from "./questions";
import type {
  Activity,
  ErrorInfo,
  Message,
  MessageId,
  PlanEntry,
  Run,
  RunId,
  SessionMeta,
  SessionStatus,
  TimelineItem,
  Usage,
} from "./types";

/**
 * 一次运行里几个“什么时候到的”记录。事件日志里这些时刻都有，但投影之后的用量与时间线留不住它们：
 * 用量只留最新的数值、不带时间；助手文字条目只记第一次出现的时刻，看不出它是一点点流出来的，还是执行端一次给了全文。
 * 速度栏要说明“这个数字是什么时候报的”“首字是不是真的流式到达”，所以在投影里顺手记下，不另造一份状态。
 */
export interface RunMarks {
  /** 输出 token 数最近一次“变化”（首次出现，或数值改变）时那条 `usage.updated` 的时刻；数值没变的重复上报不推进它。 */
  outputAt?: string;
  /** 本次运行第一段非空助手文字出现的时刻，以及它是以增量（`assistant.delta`）还是以一次性全文（`assistant.completed`）到达的。 */
  firstText?: { at: string; streamed: boolean };
}

export interface SessionState {
  meta: SessionMeta;
  status: SessionStatus;
  statusReason?: string;
  runs: Run[];
  messages: Message[];
  timeline: TimelineItem[];
  activity: Activity;
  activityKey: string;
  usageByRun: Record<RunId, Usage>;
  /** 各次运行的到达时刻记录（见 `RunMarks`），键与 `usageByRun` 一样是运行标识。 */
  runMarks: Record<RunId, RunMarks>;
  plan: { runId: RunId; entries: PlanEntry[] } | undefined;
  activeRunId: RunId | undefined;
  lastError: ErrorInfo | undefined;
  startedAt: string | undefined;
  endedAt: string | undefined;
  updatedAt: string;
  seq: number;
  files: Set<string>;
  counters: { tools: number; failedTools: number };
  /**
   * 待回答的提问（questionId）。时间线上提问条目的状态是权威，这里只是它的索引：
   * 摘要要数、值得留意要列、运行与会话收尾要找，都不必扫描整条时间线。
   */
  openQuestions: Set<QuestionId>;
  idx: {
    items: Map<string, number>;
    messages: Map<MessageId, number>;
    runs: Map<RunId, number>;
  };
}

type CreatedEvent = Extract<EnsembleEvent, { kind: "session.created" }>;

/**
 * 旧版本还有一个“工作区可写，越权时询问用户”的访问级别（workspace_write），现在已经没有了：
 * 被委派的会话要么 Full Access，要么只读。磁盘上遗留的旧值按 Full Access 读取，
 * 否则界面和执行端都会遇到一个不认识的级别。
 */
function normalizeMeta(meta: SessionMeta): SessionMeta {
  const access: string = meta.access;
  return access === "read_only" || access === "full" ? meta : { ...meta, access: "full" };
}

export function createState(event: CreatedEvent): SessionState {
  return {
    meta: normalizeMeta(event.data.meta),
    status: "starting",
    runs: [],
    messages: [],
    timeline: [],
    activity: { kind: "starting", since: event.at },
    activityKey: "starting",
    usageByRun: {},
    runMarks: {},
    plan: undefined,
    activeRunId: undefined,
    lastError: undefined,
    startedAt: undefined,
    endedAt: undefined,
    updatedAt: event.at,
    seq: event.seq,
    files: new Set(),
    counters: { tools: 0, failedTools: 0 },
    openQuestions: new Set(),
    idx: { items: new Map(), messages: new Map(), runs: new Map() },
  };
}
