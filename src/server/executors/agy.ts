import { ENV } from "@shared/constants";
import { errorMessage, isoNow } from "@shared/format";
import type { ErrorInfo } from "@shared/types";
import { AcpRunEvents, acpPromptUsage } from "./acp-events";
import { AcpRpc, AcpRpcError, NO_TIMEOUT_MS } from "./acp-rpc";
import { agyCatalog, configureAgy } from "./agy-catalog";
import { probeAgy } from "./agy-probe";
import { AGY_LOGIN, agyAuthRequired, connectAgy, findAgy, initializeAgy, openAgySession, type AgyOptions } from "./agy-protocol";
import { asRecord, errorInfoFromText, HarnessStartError, str, type Json } from "./common";
import { killTree } from "./process";
import { ProcessSession } from "./process-session";
import { defaultProcessTools, snapshotTree, sweepOrphans, type TreeSnapshot } from "./process-tree";
import { exitMessage } from "./rpc";
import type { Executor, OpenInput, StartRunInput, SteerInput, SteerOutcome } from "./types";

export class AgyExecutor implements Executor {
  readonly id = "agy" as const;
  readonly runtime = "native" as const;
  readonly canResume = true;
  constructor(private readonly options: AgyOptions = {}) {}

  probe() { return probeAgy(this.options); }

  async open(input: OpenInput) {
    const bin = findAgy(this.options);
    if (!bin) throw new HarnessStartError("harness_unavailable", "The Antigravity CLI executable was not found.");
    if (input.meta.access !== "full") throw new HarnessStartError("access_unsupported", "Antigravity CLI does not provide an enforced read-only ACP session.");
    const session = new AgySession(input);
    try {
      await session.start(bin, this.options.env ?? process.env);
      return session;
    } catch (error) {
      await session.close();
      if (error instanceof HarnessStartError) throw error;
      if (agyAuthRequired(error)) throw new HarnessStartError("auth_failed", `Sign in to Antigravity CLI with \`${AGY_LOGIN}\`.`);
      throw new HarnessStartError(input.resume ? "resume_failed" : "start_failed", errorMessage(error));
    }
  }
}

interface AgyRun {
  id: string;
  events: AcpRunEvents;
  started: boolean;
  cancelling: boolean;
  issued: number;
  pending: number;
  lastResult?: { index: number; stop: string };
  primaryError?: ErrorInfo;
  beforeCancel?: TreeSnapshot;
}

class AgySession extends ProcessSession<AcpRpc> {
  private sessionId?: string;
  private canClose = false;
  private costBaselineUsd?: number;
  private run?: AgyRun;
  private cleanup?: Promise<void>;
  private readonly processTools = defaultProcessTools();
  private readonly sweeps = new Set<Promise<void>>();
  private readonly abort = () => { void this.close(); };

  constructor(input: OpenInput) { super(input, "Antigravity CLI"); }
  protected activeRunId() { return this.run?.id; }

  async start(bin: string, env: NodeJS.ProcessEnv) {
    const { meta, signal, resume } = this.input;
    signal.throwIfAborted();
    const connection = connectAgy(bin, meta.cwd, { ...env, [ENV.parentSession]: meta.id, [ENV.parentDepth]: String(meta.depth) }, {
      full: true, permissionSession: () => this.sessionId, onNotification: (method, params) => this.notification(method, params),
    });
    this.proc = connection.proc;
    this.rpc = connection.rpc;
    this.proc.onExit((info) => {
      if (this.nativeRef && !this.closing) this.input.fatal({ code: "process_exited", message: exitMessage("Antigravity CLI", info) });
    });
    signal.addEventListener("abort", this.abort, { once: true });
    const init = await initializeAgy(this.rpc);
    this.canClose = init.canClose;
    const opened = await openAgySession(this.rpc, init, meta.cwd, env, resume?.id);
    this.sessionId = opened.id;
    this.costBaselineUsd = resume ? undefined : 0;
    const catalog = await configureAgy(this.rpc, opened.id, agyCatalog(opened.reply), meta.model?.requested ?? (resume ? meta.model?.resolved : undefined), meta.effort);
    const model = catalog.model?.choices.find((item) => item.id === catalog.model?.current);
    this.nativeRef = { kind: "agy-session", id: opened.id };
    this.emit({ kind: "session.updated", data: { patch: {
      ...(model ? { model: { resolved: model.id, label: model.label } } : {}),
      ...(catalog.effort?.current ? { effort: catalog.effort.current } : {}),
    } } });
  }

  async startRun(input: StartRunInput): Promise<void> {
    if (this.closing || !this.sessionId || this.run) throw new Error("The Antigravity session is not available for a new run.");
    const run: AgyRun = { id: input.runId, started: false, cancelling: false, issued: 0, pending: 0,
      events: new AcpRunEvents(input.runId, this.input.meta.cwd, (event) => this.emit(event, input.runId), { costBaselineUsd: this.costBaselineUsd }),
    };
    this.run = run;
    this.prompt(run, input.prompt);
  }

  async steer(input: SteerInput): Promise<SteerOutcome> {
    const run = this.run;
    if (!run || run.id !== input.runId || run.cancelling) return { kind: "needs_follow_up", reason: "run_in_progress" };
    this.prompt(run, input.text, input.messageId);
    return { kind: "handed_off", evidence: "Sent a concurrent session/prompt to the Antigravity ACP process." };
  }

  private prompt(run: AgyRun, text: string, steerId?: string) {
    const index = ++run.issued;
    run.pending++;
    void this.rpc.request("session/prompt", { sessionId: this.sessionId, prompt: [{ type: "text", text }] }, NO_TIMEOUT_MS).then((result) => {
      if (this.closing || this.run !== run) return;
      const reply = asRecord(result);
      const stop = str(reply?.["stopReason"]);
      if (!stop) throw new Error("Antigravity CLI returned a prompt result without a stop reason.");
      const usage = acpPromptUsage(reply?.["usage"]);
      if (usage) this.emit({ kind: "usage.updated", data: { usage } }, run.id);
      if (steerId && stop !== "cancelled") this.emitApplied(steerId, "Antigravity CLI acknowledged the steering prompt in this native session.", run.id);
      if (!run.lastResult || run.lastResult.index < index) run.lastResult = { index, stop };
    }).catch((error: unknown) => {
      if (this.closing || this.run !== run) return;
      const failure = errorInfoFromText(error instanceof AcpRpcError ? error.reason : errorMessage(error));
      if (steerId) this.emit({ kind: "message.delivery", data: { messageId: steerId, record: { stage: "failed", at: isoNow(), error: failure } } }, run.id);
      else run.primaryError = failure;
    }).finally(() => {
      // agy can return end_turn to the first request as soon as a second prompt steers it.
      // Its output and usage then arrive under the second request, still in the same Ensemble run.
      if (--run.pending === 0 && !this.closing && this.run === run) this.finish(run);
    });
  }

  private notification(method: string, params: Json) {
    const run = this.run;
    if (!run || method !== "session/update" || params["sessionId"] !== this.sessionId) return;
    const update = asRecord(params["update"]);
    if (!update) return;
    const kind = update["sessionUpdate"];
    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk" || kind === "tool_call" || kind === "plan") this.markStarted(run);
    run.events.update(update);
  }

  private markStarted(run: AgyRun) {
    if (run.started) return;
    run.started = true;
    this.emit({ kind: "run.started", data: {} }, run.id);
  }

  private finish(run: AgyRun) {
    const stop = run.lastResult?.stop;
    const completed = !!stop && stop !== "cancelled" && !run.primaryError;
    if (completed) this.markStarted(run);
    // Starting an empty turn can synchronously release a steer queued while the session was opening.
    if (run.pending > 0) return;
    run.events.finish(completed, { cancelled: stop === "cancelled" });
    const cost = run.events.sessionCost;
    this.costBaselineUsd = cost?.currency.toUpperCase() === "USD" ? cost.amount : undefined;
    this.run = undefined;
    if (run.primaryError) this.emit({ kind: "run.failed", data: { error: run.primaryError } }, run.id);
    else if (stop === "cancelled") this.emit({ kind: "run.cancelled", data: {} }, run.id);
    else this.emit({ kind: "run.completed", data: { stopReason: stop } }, run.id);
    if (stop === "cancelled" && run.beforeCancel && this.processTools) {
      const sweep = sweepOrphans(run.beforeCancel, this.processTools).then(({ failed }) => {
        if (failed.length) this.diagnostic("warn", "agy.cleanup_failed", "Some children of the cancelled Antigravity tool could not be stopped.");
      }, () => this.diagnostic("warn", "agy.cleanup_failed", "Could not inspect the cancelled Antigravity tool's child processes."));
      this.sweeps.add(sweep);
      void sweep.finally(() => this.sweeps.delete(sweep));
    }
  }

  async cancel(runId: string) {
    const run = this.run;
    if (!run || run.id !== runId || run.cancelling) return;
    run.cancelling = true;
    const shells = run.events.activeTools().filter((tool) => tool.category === "shell");
    if (shells.length && this.processTools && this.proc.pid) {
      const since = Math.min(...shells.map((tool) => Date.parse(tool.startedAt)));
      let timer: NodeJS.Timeout | undefined;
      try {
        run.beforeCancel = await Promise.race([
          snapshotTree(this.proc.pid, since, this.processTools),
          new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), 1_500); }),
        ]);
      } catch {
        this.diagnostic("warn", "agy.cleanup_failed", "Could not inspect the tool's children before sending session/cancel.");
      } finally {
        clearTimeout(timer);
      }
    }
    if (this.run !== run || this.closing) return;
    if (!this.rpc.notify("session/cancel", { sessionId: this.sessionId })) {
      run.cancelling = false;
      throw new Error("Antigravity CLI is no longer running.");
    }
  }

  override close(): Promise<void> {
    this.cleanup ??= this.closeNative();
    return this.cleanup;
  }

  private async closeNative() {
    this.closing = true;
    this.input.signal.removeEventListener("abort", this.abort);
    // Keep the process tree intact until killTree has found the children of an active tool.
    if (this.proc && !this.proc.exited) {
      if (this.run) await killTree(this.proc.pid);
      else if (this.canClose && this.sessionId) await this.rpc.request("session/close", { sessionId: this.sessionId }, 2_000).catch(() => {});
    }
    await super.close();
    await Promise.allSettled(this.sweeps);
  }
}
