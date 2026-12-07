import semver from "semver";
import type { InstalledCopy, UpdateFailure, UpdateJob, UpdateTarget, VersionRelation, VersionStatus } from "@shared/updates";
import { EnsembleError } from "./errors";

export const RELEASE_PACKAGE = "ensemble-plugin";
export const RELEASE_REGISTRY = "https://registry.npmjs.org";

export interface PublishedRelease {
  version: string;
  gitHead?: string;
}

export interface UpdatePorts {
  list(): Promise<{ copies: InstalledCopy[]; activeTarget: UpdateTarget | null }>;
  latest(): Promise<PublishedRelease>;
  install(target: UpdateTarget, release: PublishedRelease): Promise<void>;
}

export class UpdateFault extends Error {
  constructor(readonly reason: UpdateFailure, readonly recoveryPath?: string) {
    super(reason);
  }
}

export function exactVersion(value: unknown): value is string {
  return typeof value === "string" && /^\d/.test(value) && value === value.trim() && semver.valid(value) !== null;
}

export async function npmLatest(): Promise<PublishedRelease> {
  const response = await fetch(`${RELEASE_REGISTRY}/${RELEASE_PACKAGE}/latest`, {
    headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new UpdateFault("registry");
  const data = await response.json() as { name?: unknown; version?: unknown; gitHead?: unknown };
  if (data.name !== RELEASE_PACKAGE || !exactVersion(data.version)) throw new UpdateFault("registry");
  const head = data.gitHead;
  return { version: data.version, ...(typeof head === "string" && /^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(head) ? { gitHead: head } : {}) };
}

function relation(version: string, release?: PublishedRelease): VersionRelation {
  if (!release || !exactVersion(version)) return "unknown";
  const diff = semver.compare(version, release.version);
  return diff === 0 ? "current" : diff < 0 ? "available" : "ahead";
}

export class ReleaseUpdates {
  private release?: PublishedRelease;
  private checked = 0;
  private failed = false;
  private checking?: Promise<void>;
  private task?: Promise<void>;
  private job: UpdateJob | null = null;
  private closing = false;

  constructor(private readonly running: string, private readonly ports: UpdatePorts) {}

  get busy(): boolean { return this.task !== undefined; }

  private async check(force: boolean): Promise<void> {
    if (this.checking) return this.checking;
    const ttl = this.failed ? 30_000 : 60 * 60_000;
    if (!force && this.checked && Date.now() - this.checked < ttl) return;
    this.checking = (async () => {
      try {
        this.release = await this.ports.latest();
        this.failed = false;
      } catch {
        this.failed = true;
      } finally {
        this.checked = Date.now();
      }
    })().finally(() => { this.checking = undefined; });
    return this.checking;
  }

  async status(force = false): Promise<VersionStatus> {
    const [local] = await Promise.all([this.ports.list(), this.check(force)]);
    const known = this.failed ? undefined : this.release;
    return {
      running: this.running, activeTarget: local.activeTarget, relation: relation(this.running, known),
      latest: this.release?.version ?? null, checkedAt: new Date(this.checked).toISOString(), checkFailed: this.failed,
      copies: local.copies.map((copy) => ({ ...copy, relation: relation(copy.version, known) })),
      job: this.job,
    };
  }

  async start(target: UpdateTarget, version: string): Promise<VersionStatus> {
    const state = await this.status();
    if (this.closing) throw new EnsembleError("conflict", "Ensemble is stopping.");
    if (this.task) {
      if (this.job?.target === target && this.job.version === version) return { ...state, job: this.job };
      throw new EnsembleError("conflict", "Another Ensemble update is in progress.");
    }
    if (state.checkFailed || version !== state.latest || !state.copies.some((c) => c.target === target && c.relation === "available")) {
      throw new EnsembleError("conflict", "The installation or published release has changed. Check for updates again.");
    }
    this.job = { target, version, phase: "installing" };
    this.task = this.apply(target, version).finally(() => { this.task = undefined; });
    return { ...state, job: this.job };
  }

  private async apply(target: UpdateTarget, version: string): Promise<void> {
    try {
      await this.check(true);
      if (this.failed) throw new UpdateFault("registry");
      const release = this.release;
      if (!release || release.version !== version) throw new UpdateFault("release_changed");
      const installed = (await this.ports.list()).copies.find((c) => c.target === target);
      if (!installed) throw new UpdateFault("missing");
      if (relation(installed.version, release) !== "available") throw new UpdateFault("release_changed");
      await this.ports.install(target, release);
      if (!(await this.ports.list()).copies.some((c) => c.target === target && c.version === version)) throw new UpdateFault("install");
      this.job = { target, version, phase: "installed" };
    } catch (error) {
      const fsCode = (error as NodeJS.ErrnoException | null)?.code;
      const fault = error instanceof UpdateFault ? error : new UpdateFault(
        fsCode === "EACCES" || fsCode === "EPERM" || fsCode === "EBUSY" ? "permissions" : "install",
      );
      this.job = { target, version, phase: "failed", failure: fault.reason, ...(fault.recoveryPath ? { recoveryPath: fault.recoveryPath } : {}) };
    }
  }

  async finish(): Promise<void> {
    this.closing = true;
    await this.task;
  }
}
