import { fileURLToPath } from "node:url";
import { LIMITS } from "@shared/constants";
import type { ToolUpdate } from "@shared/events";
import { basename, clip, isoNow, makePreview } from "@shared/format";
import type { FileChange, PlanEntry, Preview, ToolCategory, ToolStatus, Usage } from "@shared/types";
import { lineDiff, arr, asRecord, categorizeTool, countLines, displayPath, inputPreview, num, oneLine, outputPreview, stampRun, str, type Json } from "./common";
import type { Emit, ExecutorDraft } from "./types";

/**
 * ACP v1 的 `session/update` → Ensemble 的统一事件。供 agy 等原生 ACP 执行端共用；DSH 有自己的映射（dsh-events.ts），不套用它的工具名。
 *
 * 一个 AcpRunEvents 对应一次运行：调用方把 `session/update` 通知里的 `update` 对象逐条交给 `update()`，运行结束时调 `finish()`。
 * 这里只负责“执行端说了什么、做了什么”：助手文字、推理文字、工具调用、计划、用量。
 * run.started / 终态 / 投递 / 鉴权 / 模型配置 / 用户消息与纠偏的回显都不在这里，由调用方处理。
 *
 * 映射依据 ACP v1 的 schema（不是某一家实现的观察）：
 * - `agent_message_chunk` / `agent_thought_chunk`：内容块的增量；`messageId`（协议里仍属不稳定字段）变了表示换了一条消息；
 * - `tool_call`：toolCallId、title、kind、status（缺省 pending）、content、locations、rawInput、rawOutput；
 *   `tool_call_update`：只带变化的字段，content 与 locations 是整体替换；content 里的 diff 是 { path, oldText | null, newText }；
 * - `plan`：每次都是完整的条目清单，替换之前的；
 * - `usage_update`：used（当前上下文占用）、size（上下文窗口）、cost（整个会话的累计费用）。
 * 没有的字段一律不填、不估算：没有结束更新的工具不会被记成完成，没有 token 数的更新不会算出 token 数。
 */

// ───────────────────────── 种类与类别 ─────────────────────────

const KINDS = new Set(["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"]);

const CATEGORY_BY_KIND: Readonly<Record<string, ToolCategory>> = {
  read: "read",
  edit: "edit",
  delete: "edit",
  move: "edit",
  search: "search",
  execute: "shell",
  fetch: "web",
  switch_mode: "plan",
  think: "other",
};

/** 声明为“不改文件”的种类：内容里即使带了 diff，也不当作文件变更。 */
const NON_MUTATING = new Set(["read", "search", "fetch", "think", "switch_mode"]);

/** 标题里带上文件位置才有意义的种类（shell 等的 locations 往往只是工作目录，不拼进标题）。 */
const FILE_KINDS = new Set(["read", "edit", "delete", "move"]);

/** agy on Windows can send a file URL's pathname ("/C:/…") in a diff or location. */
function acpPath(cwd: string, path: string): string {
  if (path.startsWith("file:")) {
    try { path = fileURLToPath(path); } catch { return path; }
  }
  if (process.platform === "win32" && /^\/[a-z]:\//i.test(path)) path = path.slice(1);
  return displayPath(cwd, path);
}

/** 类别取自协议的 `kind`；kind 缺失或是 other 时，才按标题（有些执行端把工具名放在标题里）退回名字表。 */
export function acpToolCategory(kind: string | undefined, title: string | undefined): ToolCategory {
  const byKind = kind === undefined ? undefined : CATEGORY_BY_KIND[kind];
  if (byKind) return byKind;
  return title !== undefined && title.trim() !== "" ? categorizeTool(title.trim()) : "other";
}

// ───────────────────────── 内容块 ─────────────────────────

/** ContentBlock → 文字。文本原样；图片 / 音频只记有这么一块（不编造内容）；资源取它自带的文字或链接。 */
export function acpBlockText(block: unknown): string | undefined {
  const record = asRecord(block);
  if (!record) return undefined;
  switch (str(record["type"])) {
    case "text":
      return str(record["text"]);
    case "image":
      return "[image]";
    case "audio":
      return "[audio]";
    case "resource_link": {
      const uri = str(record["uri"]);
      const name = str(record["name"]);
      if (!uri) return name;
      return name ? `[${name}](${uri})` : uri;
    }
    case "resource": {
      const resource = asRecord(record["resource"]);
      const uri = str(resource?.["uri"]);
      return str(resource?.["text"]) ?? (uri ? `[resource: ${uri}]` : "[resource]");
    }
    default:
      return str(record["text"]);
  }
}

// ───────────────────────── 计划 ─────────────────────────

const PLAN_STATUS: Record<string, PlanEntry["status"]> = { pending: "pending", in_progress: "in_progress", completed: "completed" };

/** `plan` 更新的 entries（完整清单）→ 计划条目。没有 entries、或条目全不可用时返回 undefined（不当作“清空计划”）。 */
export function acpPlanOf(rawEntries: unknown): PlanEntry[] | undefined {
  const items = arr(rawEntries);
  if (!items) return undefined;
  const entries: PlanEntry[] = [];
  for (const item of items) {
    const record = asRecord(item);
    const text = str(record?.["content"]);
    if (text === undefined || text.trim() === "") continue;
    entries.push({ text, status: PLAN_STATUS[str(record?.["status"]) ?? ""] ?? "pending" });
  }
  return entries.length === 0 && items.length > 0 ? undefined : entries;
}

// ───────────────────────── 用量 ─────────────────────────

function count(value: unknown): number | undefined {
  const n = num(value);
  return n !== undefined && n >= 0 ? n : undefined;
}

/**
 * `session/prompt` 响应里的 `usage`（这一轮的 token 统计）→ Usage。逐字段照搬，缺的字段不补、不推算：
 * inputTokens、outputTokens、totalTokens 原样；cachedReadTokens → cachedTokens；thoughtTokens → reasoningTokens。
 * 不把 thoughtTokens 再加进 outputTokens，也不用别的字段凑 totalTokens。
 * Usage 的口径里缓存是输入的一部分、推理是输出的一部分：若上报的数字与此矛盾（缓存大于输入、推理大于输出），
 * 就不当作子集上报那一项，而不是改写任何一个数字。一个可用字段都没有时返回 undefined。
 */
export function acpPromptUsage(rawUsage: unknown): Usage | undefined {
  const record = asRecord(rawUsage);
  if (!record) return undefined;
  const input = count(record["inputTokens"]);
  const output = count(record["outputTokens"]);
  const cached = count(record["cachedReadTokens"]);
  const thought = count(record["thoughtTokens"]);
  const total = count(record["totalTokens"]);
  const usage: Usage = {
    ...(input !== undefined ? { inputTokens: input } : {}),
    ...(output !== undefined ? { outputTokens: output } : {}),
    ...(cached !== undefined && (input === undefined || cached <= input) ? { cachedTokens: cached } : {}),
    ...(thought !== undefined && (output === undefined || thought <= output) ? { reasoningTokens: thought } : {}),
    ...(total !== undefined ? { totalTokens: total } : {}),
  };
  return Object.keys(usage).length > 0 ? usage : undefined;
}

export interface AcpCost {
  amount: number;
  currency: string;
}

function costOf(raw: unknown): AcpCost | undefined {
  const record = asRecord(raw);
  const amount = count(record?.["amount"]);
  const currency = str(record?.["currency"]);
  return amount !== undefined && currency !== undefined && currency !== "" ? { amount, currency } : undefined;
}

// ───────────────────────── 工具 ─────────────────────────

type AcpToolStatus = "pending" | "in_progress" | "completed" | "failed";

interface Diff {
  path: string;
  /** null：新建的文件。 */
  oldText: string | null;
  newText: string;
}

/** 已经发给事件管线的那一版，用来只发有变化的字段。 */
interface Sent {
  name: string;
  category: ToolCategory;
  title: string;
  status: ToolStatus;
  inputText: string | undefined;
  outputText: string | undefined;
  error: string | undefined;
  exitCode: number | undefined;
}

interface ToolState {
  callId: string;
  startedAt: string;
  /** 记下结束（完成 / 失败 / 被取消）的时刻；没有它就是仍在进行。 */
  endedAt: string | undefined;
  /** 协议上报的最近一次状态；tool_call 缺省是 pending。 */
  status: AcpToolStatus;
  title: string | undefined;
  kind: string | undefined;
  rawInput: unknown;
  rawOutput: unknown;
  content: unknown[];
  locations: string[];
  input: Preview | undefined;
  output: Preview | undefined;
  sent: Sent | undefined;
  filesKey: string | undefined;
}

/** 仍在进行的工具调用（供取消前的进程清理、界面状态等使用）。 */
export interface AcpActiveTool {
  callId: string;
  name: string;
  category: ToolCategory;
  title: string;
  kind: string | undefined;
  /** 协议上报的状态：pending（输入还在生成或尚未开始）或 in_progress。 */
  status: "pending" | "in_progress";
  startedAt: string;
}

function isBlank(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  const record = asRecord(value);
  return record !== undefined && Object.keys(record).length === 0;
}

function commandOf(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw;
  const command = asRecord(raw)?.["command"];
  if (typeof command === "string" && command !== "") return command;
  const parts = arr(command);
  return parts && parts.length > 0 && parts.every((part) => typeof part === "string") ? parts.join(" ") : undefined;
}

function inputViewOf(kind: string | undefined, raw: unknown): Preview | undefined {
  if (isBlank(raw)) return undefined;
  if (kind === "execute") {
    const command = commandOf(raw);
    if (command !== undefined) return inputPreview(command, "text");
  }
  return inputPreview(raw);
}

/** content 里的文字部分（diff 与 terminal 不是文字：terminal 只是对终端的引用，没有取到输出就不编）。 */
function textOf(tool: ToolState): string {
  const parts: string[] = [];
  for (const entry of tool.content) {
    const record = asRecord(entry);
    if (!record) continue;
    const type = str(record["type"]);
    if (type === "diff" || type === "terminal") continue;
    const text = acpBlockText(type === "content" ? record["content"] : record);
    if (text !== undefined && text !== "") parts.push(text);
  }
  return parts.join("\n");
}

function diffsOf(tool: ToolState): Diff[] {
  const diffs: Diff[] = [];
  for (const entry of tool.content) {
    const record = asRecord(entry);
    if (str(record?.["type"]) !== "diff") continue;
    const path = str(record?.["path"]);
    const newText = str(record?.["newText"]);
    if (!path || newText === undefined) continue;
    const oldText = record?.["oldText"];
    diffs.push({ path, oldText: typeof oldText === "string" ? oldText : null, newText });
  }
  return diffs;
}

/** 没有文字、也没有 rawOutput 时，工具的“输出”就是它给出的 diff。 */
function diffText(diffs: readonly Diff[], cwd: string): string {
  return diffs
    .map((diff) => {
      const body = diff.oldText === null ? diff.newText.split("\n").map((line) => `+${line}`).join("\n") : lineDiff(diff.oldText, diff.newText).text;
      return `@@ ${acpPath(cwd, diff.path)} @@\n${body}`;
    })
    .join("\n");
}

/** 工具输出：content 里的文字；没有就用 rawOutput；再没有才是 diff。 */
function outputViewOf(tool: ToolState, cwd: string): Preview | undefined {
  const text = textOf(tool);
  if (text.trim() !== "") return outputPreview(text);
  if (!isBlank(tool.rawOutput)) return makePreview(tool.rawOutput, LIMITS.maxToolOutputChars);
  const diffs = diffsOf(tool);
  return diffs.length > 0 ? makePreview(diffText(diffs, cwd), LIMITS.maxToolOutputChars, "diff") : undefined;
}

/** 只认 rawOutput 里明确给出的整数退出码（协议没有标准字段，不去输出文字里猜）。 */
function exitCodeOf(rawOutput: unknown): number | undefined {
  const record = asRecord(rawOutput);
  const code = num(record?.["exit_code"]) ?? num(record?.["exitCode"]);
  return code !== undefined && Number.isInteger(code) ? code : undefined;
}

function errorTextOf(tool: ToolState): string | undefined {
  const text = textOf(tool);
  const record = asRecord(tool.rawOutput);
  const source = text.trim() !== "" ? text : (str(tool.rawOutput) ?? str(record?.["error"]) ?? str(record?.["message"]) ?? "");
  const line = source.split(/\r?\n/).find((candidate) => candidate.trim() !== "")?.trim().replace(/^Error:\s*/i, "") ?? "";
  return line === "" ? undefined : clip(line, 300);
}

/** 标题：协议的 title；缺失时退回位置或种类。文件类工具的标题里没提到路径时，补上第一个位置。 */
function displayTitle(tool: ToolState, cwd: string): string {
  const paths = tool.locations.map((path) => acpPath(cwd, path));
  const first = paths[0];
  const title = tool.title !== undefined ? oneLine(tool.title, 140) : "";
  if (title === "") return first !== undefined ? oneLine(first, 140) : tool.kind !== undefined && tool.kind !== "other" ? tool.kind : "tool";
  if (first === undefined || tool.kind === undefined || !FILE_KINDS.has(tool.kind)) return title;
  const raw = tool.locations[0] ?? first;
  if ([raw, first, basename(first)].some((candidate) => candidate !== "" && title.includes(candidate))) return title;
  return oneLine(`${title} — ${first}${paths.length > 1 ? ` (+${paths.length - 1})` : ""}`, 180);
}

/** 工具名：协议没有工具名字段。kind 有意义时用 kind，否则用标题（有些执行端把工具名放在标题里）。 */
function toolName(kind: string | undefined, title: string): string {
  return kind !== undefined && kind !== "other" ? kind : clip(title, 80);
}

interface FileAcc {
  created: boolean;
  added: number;
  removed: number;
  diff: string[];
}

/**
 * 工具成功结束后，从执行端给出的 diff 记录变更。locations 用于工具导航，不能单凭它判断文件写入。
 */
function fileChangesOf(tool: ToolState, cwd: string): FileChange[] {
  if (tool.kind !== undefined && NON_MUTATING.has(tool.kind)) return [];
  const byPath = new Map<string, FileAcc>();
  for (const diff of diffsOf(tool)) {
    const path = acpPath(cwd, diff.path);
    if (diff.oldText === diff.newText) continue;
    const lines = diff.oldText === null ? { text: "", added: countLines(diff.newText), removed: 0 } : lineDiff(diff.oldText, diff.newText);
    const acc = byPath.get(path);
    if (acc) {
      acc.added += lines.added;
      acc.removed += lines.removed;
      if (lines.text !== "") acc.diff.push(lines.text);
    } else {
      byPath.set(path, { created: diff.oldText === null, added: lines.added, removed: lines.removed, diff: lines.text !== "" ? [lines.text] : [] });
    }
  }
  const changes: FileChange[] = [];
  for (const [path, acc] of byPath) {
    const text = acc.diff.join("\n");
    changes.push({
      path,
      change: tool.kind === "delete" ? "deleted" : acc.created ? "created" : "modified",
      addedLines: acc.added,
      ...(acc.created ? {} : { removedLines: acc.removed }),
      ...(text !== "" ? { diff: inputPreview(text, "diff") } : {}),
    });
  }
  return changes;
}

// ───────────────────────── 一次运行的事件映射 ─────────────────────────

interface TextBlock {
  itemId: string;
  text: string;
  messageId: string | undefined;
}

export interface AcpRunEventsOptions {
  /** 当前时间（ISO）；测试用，默认取系统时间。 */
  now?: () => string;
  /**
   * 本次运行开始前，该会话已经累计的 USD 费用（上一轮结束时的 `sessionCost.amount`；全新会话为 0）。
   * ACP 的 usage_update 里的 cost 是整个会话的累计值，而界面按运行统计费用：只有给出基准，才能算出这一轮的花费并上报 costUsd；
   * 不给就不上报费用（宁可没有，不把累计值记成这一轮的）。
   */
  costBaselineUsd?: number;
}

export class AcpRunEvents {
  private readonly now: () => string;
  private readonly costBaselineUsd: number | undefined;
  private text: TextBlock | undefined;
  private thought: TextBlock | undefined;
  private textCount = 0;
  private thoughtCount = 0;
  /** 已收尾且有内容的助手文字块（按先后），成功结束时据此补“过程说明 / 最终回答”。 */
  private readonly answers: string[] = [];
  /** 最近一次工具调用开始时，已收尾的文字块数：之后新写的文字才可能是最终回答。 */
  private answersAtLastTool = 0;
  private readonly tools = new Map<string, ToolState>();
  private planKey: string | undefined;
  private usageKey: string | undefined;
  private cost: AcpCost | undefined;
  private finished = false;

  constructor(
    private readonly runId: string,
    private readonly cwd: string,
    private readonly sink: Emit,
    options: AcpRunEventsOptions = {},
  ) {
    this.now = options.now ?? isoNow;
    this.costBaselineUsd = options.costBaselineUsd;
  }

  /** 迄今 usage_update 报告的整个会话累计费用（原样，不分币种换算）；调用方可把它作为下一轮的 costBaselineUsd。 */
  get sessionCost(): AcpCost | undefined {
    return this.cost;
  }

  /** 仍在进行的工具调用（没见过结束更新、也没被标成已取消的）。 */
  activeTools(): AcpActiveTool[] {
    const active: AcpActiveTool[] = [];
    for (const tool of this.tools.values()) {
      if (tool.endedAt !== undefined) continue;
      const title = displayTitle(tool, this.cwd);
      active.push({
        callId: tool.callId,
        name: toolName(tool.kind, title),
        category: acpToolCategory(tool.kind, tool.title),
        title,
        kind: tool.kind,
        status: tool.status === "in_progress" ? "in_progress" : "pending",
        startedAt: tool.startedAt,
      });
    }
    return active;
  }

  /** 处理一条 `session/update` 通知里的 `update` 对象。运行已经 finish 之后到达的更新不再产生事件。 */
  update(update: Json): void {
    if (this.finished) return;
    switch (str(update["sessionUpdate"])) {
      case "agent_message_chunk":
        this.chunk("text", update);
        break;
      case "agent_thought_chunk":
        this.chunk("thought", update);
        break;
      case "tool_call":
      case "tool_call_update":
        this.onTool(update);
        break;
      case "plan":
        this.onPlan(update);
        break;
      case "usage_update":
        this.onUsage(update);
        break;
      default:
        // user_message_chunk（回显由调用方处理）、available_commands_update、current_mode_update、config_option_update、session_info_update：与时间线事件无关。
        break;
    }
  }

  /**
   * 运行结束：收尾还开着的文字块。
   * - `completed` 为 true（执行端正常结束这一轮）：协议没有“最终回答”的标记，最后一段文字若写在最后一次工具调用之后，标 final，其余标 commentary；
   *   最后一次工具调用之后没有写过文字，就都是 commentary；
   * - `options.cancelled` 为 true（调用方确实请求并确认了取消）：仍在进行的工具记为 cancelled；
   * - 其余情况（失败、传输中断）：仍在进行的工具不动——不替执行端补“完成”，也不说成“已取消”，投影会把它们标成“没有结束事件”。
   */
  finish(completed: boolean, options: { cancelled?: boolean } = {}): void {
    if (this.finished) return;
    this.closeThought();
    this.closeText();
    this.finished = true;
    if (completed && options.cancelled !== true) {
      const finalIndex = this.answers.length > this.answersAtLastTool ? this.answers.length - 1 : -1;
      this.answers.forEach((itemId, index) => {
        this.emit({ kind: "assistant.completed", data: { itemId, phase: index === finalIndex ? "final" : "commentary" } });
      });
    }
    if (options.cancelled === true) {
      for (const tool of this.tools.values()) {
        if (tool.endedAt !== undefined) continue;
        tool.endedAt = this.now();
        this.emit({ kind: "tool.updated", data: { callId: tool.callId, status: "cancelled", endedAt: tool.endedAt } });
      }
    }
  }

  private emit(draft: ExecutorDraft): void {
    this.sink(stampRun(draft, this.runId));
  }

  // ── 文字 ──

  private chunk(kind: "text" | "thought", update: Json): void {
    const piece = acpBlockText(update["content"]);
    if (piece === undefined || piece === "") return;
    const messageId = str(update["messageId"]);
    // 文字与推理交替出现时，先收尾另一种；工具调用也会收尾它们（见 onTool）。
    if (kind === "text") this.closeThought();
    else this.closeText();
    let block = kind === "text" ? this.text : this.thought;
    if (block && messageId !== undefined && block.messageId !== undefined && block.messageId !== messageId) {
      if (kind === "text") this.closeText();
      else this.closeThought();
      block = undefined;
    }
    if (!block) {
      const index = kind === "text" ? ++this.textCount : ++this.thoughtCount;
      block = { itemId: `${this.runId}:${kind === "text" ? "a" : "r"}${index}`, text: "", messageId };
      if (kind === "text") this.text = block;
      else this.thought = block;
    } else if (block.messageId === undefined && messageId !== undefined) {
      block.messageId = messageId;
    }
    block.text += piece;
    this.emit(kind === "text" ? { kind: "assistant.delta", data: { itemId: block.itemId, text: piece } } : { kind: "reasoning.delta", data: { itemId: block.itemId, text: piece } });
  }

  private closeText(): void {
    const open = this.text;
    if (!open) return;
    this.text = undefined;
    if (open.text.trim() !== "") this.answers.push(open.itemId);
    this.emit({ kind: "assistant.completed", data: { itemId: open.itemId, text: open.text } });
  }

  private closeThought(): void {
    const open = this.thought;
    if (!open) return;
    this.thought = undefined;
    this.emit({ kind: "reasoning.completed", data: { itemId: open.itemId } });
  }

  // ── 工具 ──

  private onTool(raw: Json): void {
    const callId = str(raw["toolCallId"]);
    if (!callId) return;
    let tool = this.tools.get(callId);
    if (!tool) {
      // 新的调用（包括没见过开始事件、直接来了 update 的）：之前的文字与推理到此为止。
      this.closeThought();
      this.closeText();
      this.answersAtLastTool = this.answers.length;
      tool = {
        callId,
        startedAt: this.now(),
        endedAt: undefined,
        status: "pending",
        title: undefined,
        kind: undefined,
        rawInput: undefined,
        rawOutput: undefined,
        content: [],
        locations: [],
        input: undefined,
        output: undefined,
        sent: undefined,
        filesKey: undefined,
      };
      this.tools.set(callId, tool);
    }
    this.merge(tool, raw);
    this.flush(tool);
  }

  /** 把这条更新里带了的字段并进调用的状态；没带的保持原样（content 与 locations 带了就整体替换）。 */
  private merge(tool: ToolState, raw: Json): void {
    const title = str(raw["title"]);
    if (title !== undefined && title.trim() !== "") tool.title = title;

    let inputDirty = false;
    const kind = str(raw["kind"]);
    if (kind !== undefined) {
      const next = KINDS.has(kind) ? kind : "other";
      if (next !== tool.kind) {
        tool.kind = next;
        inputDirty = true;
      }
    }
    const rawInput = raw["rawInput"];
    if (rawInput !== undefined && rawInput !== null) {
      tool.rawInput = rawInput;
      inputDirty = true;
    }
    if (inputDirty) tool.input = inputViewOf(tool.kind, tool.rawInput);

    let outputDirty = false;
    const content = arr(raw["content"]);
    if (content) {
      tool.content = content;
      outputDirty = true;
    }
    const rawOutput = raw["rawOutput"];
    if (rawOutput !== undefined && rawOutput !== null) {
      tool.rawOutput = rawOutput;
      outputDirty = true;
    }
    if (outputDirty) tool.output = outputViewOf(tool, this.cwd);

    const locations = arr(raw["locations"]);
    if (locations) {
      tool.locations = locations.map((location) => str(asRecord(location)?.["path"])).filter((path): path is string => path !== undefined && path !== "");
    }

    const status = str(raw["status"]);
    if (status === "pending" || status === "in_progress" || status === "completed" || status === "failed") {
      const settled = tool.status === "completed" || tool.status === "failed";
      // 已经结束的调用不会因为迟到的“进行中”更新退回去。
      if (!settled || status === "completed" || status === "failed") tool.status = status;
    }
  }

  private flush(tool: ToolState): void {
    const title = displayTitle(tool, this.cwd);
    const category = acpToolCategory(tool.kind, tool.title);
    const name = toolName(tool.kind, title);
    let status: ToolStatus = "running";
    let error: string | undefined;
    let exitCode: number | undefined;
    if (tool.status === "completed" || tool.status === "failed") {
      status = tool.status;
      exitCode = tool.kind === "execute" ? exitCodeOf(tool.rawOutput) : undefined;
      // 协议的 completed 只说明调用结束；执行端明确给出了非零退出码时，与其它适配器一致，记为失败。
      if (status === "completed" && exitCode !== undefined && exitCode !== 0) {
        status = "failed";
        error = `Exit code ${exitCode}`;
      }
      if (status === "failed" && error === undefined) error = errorTextOf(tool) ?? "Tool failed";
      tool.endedAt ??= this.now();
    }

    const prev = tool.sent;
    const patch: ToolUpdate = {
      callId: tool.callId,
      ...(prev === undefined || prev.name !== name ? { name } : {}),
      ...(prev === undefined || prev.category !== category ? { category } : {}),
      ...(prev === undefined || prev.title !== title ? { title } : {}),
      ...(prev === undefined || prev.status !== status ? { status } : {}),
      ...(prev === undefined ? { startedAt: tool.startedAt } : {}),
      ...(tool.input !== undefined && (prev === undefined || prev.inputText !== tool.input.text) ? { input: tool.input } : {}),
      ...(tool.output !== undefined && (prev === undefined || prev.outputText !== tool.output.text) ? { output: tool.output } : {}),
      ...(error !== undefined && prev?.error !== error ? { error } : {}),
      ...(exitCode !== undefined && prev?.exitCode !== exitCode ? { exitCode } : {}),
      ...(status !== "running" && tool.endedAt !== undefined && (prev === undefined || prev.status === "running") ? { endedAt: tool.endedAt } : {}),
    };
    if (prev === undefined || Object.keys(patch).length > 1) {
      tool.sent = { name, category, title, status, inputText: tool.input?.text, outputText: tool.output?.text, error, exitCode };
      this.emit({ kind: "tool.updated", data: patch });
    }

    if (status === "completed") {
      const files = fileChangesOf(tool, this.cwd);
      const key = JSON.stringify(files);
      if (files.length > 0 && key !== tool.filesKey) {
        tool.filesKey = key;
        this.emit({ kind: "file.changed", data: { callId: tool.callId, files } });
      }
    }
  }

  // ── 计划与用量 ──

  private onPlan(update: Json): void {
    const entries = acpPlanOf(update["entries"]);
    if (!entries) return;
    const key = JSON.stringify(entries);
    // 执行端常常原样重发整份计划；没变就不重复记。
    if (key === this.planKey) return;
    this.planKey = key;
    this.emit({ kind: "plan.updated", data: { entries } });
  }

  private onUsage(update: Json): void {
    const used = count(update["used"]);
    const size = count(update["size"]);
    const cost = costOf(update["cost"]);
    if (cost) this.cost = cost;
    const baseline = this.costBaselineUsd;
    const spent =
      cost !== undefined && baseline !== undefined && cost.currency.toUpperCase() === "USD" && cost.amount >= baseline
        ? Math.round((cost.amount - baseline) * 1e8) / 1e8
        : undefined;
    const usage: Usage = {
      ...(used !== undefined ? { contextTokens: used } : {}),
      ...(size !== undefined ? { contextWindow: size } : {}),
      ...(spent !== undefined ? { costUsd: spent } : {}),
    };
    if (Object.keys(usage).length === 0) return;
    const key = JSON.stringify(usage);
    if (key === this.usageKey) return;
    this.usageKey = key;
    this.emit({ kind: "usage.updated", data: { usage } });
  }
}
