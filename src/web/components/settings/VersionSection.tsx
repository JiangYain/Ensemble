import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { UpdateFailure, UpdateTarget, VersionStatus } from "@shared/updates";
import bowtie from "../../../../assets/ensemble-bowtie.svg";
import { api, ApiError } from "../../lib/api";
import { store, type AppState } from "../../lib/app";
import { useStore } from "../../lib/store";
import { dateTime } from "../../lib/text";
import { useT } from "../../lib/useT";
import { Icon } from "../Icons";

const TARGET = {
  checkout: "version.target.checkout", codex: "version.target.codex", cursor: "version.target.cursor", global: "version.target.global",
} as const satisfies Record<UpdateTarget, string>;
const ACTIVATION = {
  checkout: "version.activate.service", global: "version.activate.service", codex: "version.activate.codex", cursor: "version.activate.cursor",
} as const satisfies Record<UpdateTarget, string>;
const FAILURE = {
  registry: "version.error.registry", release_changed: "version.error.changed", missing: "version.error.missing",
  npm: "version.error.npm", permissions: "version.error.permissions", install: "version.error.install", codex: "version.error.codex",
  source_dirty: "version.error.dirty", source_branch: "version.error.branch", source_revision: "version.error.revision",
  source_diverged: "version.error.diverged", rollback: "version.error.rollback",
} as const satisfies Record<UpdateFailure, string>;

export function versionSummary(state: AppState): string | undefined {
  return state.version ? `v${state.version}` : undefined;
}

function releaseMessage(status: VersionStatus): string {
  if (status.checkFailed) return "version.error.registry";
  if (status.relation === "available") {
    return status.copies.some((c) => c.target === status.activeTarget && c.relation === "current") ? "version.restart" : "version.available";
  }
  if (status.copies.some((c) => c.relation === "available")) return "version.copiesAvailable";
  if (status.relation === "ahead") return "version.ahead";
  if (status.relation === "unknown") return "version.unknown";
  return status.activeTarget === "checkout" ? "version.devCurrent" : "version.current";
}

export function VersionSection(): ReactNode {
  const t = useT();
  const bootVersion = useStore(store, (s) => s.version);
  const lang = useStore(store, (s) => s.lang);
  const [status, setStatus] = useState<VersionStatus>();
  const [request, setRequest] = useState<"check" | UpdateTarget | null>(null);
  const [failure, setFailure] = useState<string>();
  const lifetime = useRef<AbortController | null>(null);
  const load = useCallback(async (refresh: boolean, quiet = false) => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    if (!quiet) setRequest("check");
    try {
      const result = await api.version(refresh, signal);
      if (!signal.aborted) { setStatus(result); setFailure(undefined); }
    } catch (error) {
      if (!signal.aborted) setFailure(error instanceof ApiError && error.status === 404 ? "version.unsupported" : "version.error.connection");
    } finally {
      if (!signal.aborted && !quiet) setRequest(null);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(false);
    return () => controller.abort();
  }, [load]);

  const installing = status?.job?.phase === "installing";
  const pending = request !== null;
  useEffect(() => {
    if (!installing) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async (): Promise<void> => {
      await load(false, true);
      if (!disposed) timer = setTimeout(() => void poll(), 1200);
    };
    timer = setTimeout(() => void poll(), 1000);
    return () => { disposed = true; clearTimeout(timer); };
  }, [installing, load]);

  const install = async (target: UpdateTarget): Promise<void> => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || !status?.latest || pending || installing) return;
    setRequest(target);
    setFailure(undefined);
    try {
      const result = await api.updateVersion(target, status.latest, signal);
      if (!signal.aborted) setStatus(result);
    } catch (error) {
      if (!signal.aborted) {
        await load(false, true);
        if (!signal.aborted) setFailure(error instanceof ApiError && error.status === 409 ? "version.error.changed" : "version.error.connection");
      }
    } finally {
      if (!signal.aborted) setRequest(null);
    }
  };

  const running = status?.running || bootVersion;
  const job = status?.job;
  const releaseStatus = failure ? t(failure) : request === "check" || !status ? t("version.checking")
    : request ? t("version.updating", { target: t(TARGET[request]) }) : t(releaseMessage(status));
  return (
    <div className="version-panel">
      <div className="version-brand">
        <img src={bowtie} alt="" width={64} height={64} />
        <div>
          <h4 lang="en">Ensemble</h4>
          <p>{t("version.running")} <strong className="mono">{running ? `v${running}` : "—"}</strong>
            {status?.activeTarget === "checkout" ? <span className="version-source">{t("version.development")}</span> : null}
          </p>
        </div>
      </div>
      <div className="version-release">
        <div>
          <h4>{t(status?.checkFailed && status.latest ? "version.lastKnown" : "version.latest")}</h4>
          <span className="mono version-number">{status?.latest ? `v${status.latest}` : "—"}</span>
        </div>
        <button type="button" className="btn btn--ghost" disabled={pending || installing} onClick={() => void load(true)}>
          <Icon name="refresh" size={14} />{t("version.check")}
        </button>
      </div>
      <p className="version-status" role="status">{releaseStatus}</p>
      {status?.checkedAt ? <p className="version-time">{t("version.checked", { time: dateTime(status.checkedAt, lang) })}</p> : null}

      {status && status.copies.length > 0 ? (
        <section className="version-installs">
          <h4>{t("version.installs")}</h4>
          <ul className="version-list">
            {status.copies.map((copy) => (
              <li key={copy.target}>
                <span>{t(TARGET[copy.target])}</span>
                <span className="version-copy-number mono">v{copy.version}</span>
                {copy.relation === "available" && !status.checkFailed ? (
                  <button type="button" className="btn btn--primary" disabled={pending || installing}
                    aria-label={t("version.updateTarget", { target: t(TARGET[copy.target]), version: status.latest ?? "" })}
                    onClick={() => void install(copy.target)}>
                    {t(request === copy.target || (job?.target === copy.target && installing) ? "version.installing" : "version.update", { version: status.latest ?? "" })}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {status?.copies.some((c) => c.target === "checkout" && c.relation === "available") ? <p className="setting-note">{t("version.checkoutNote")}</p> : null}
      {status && !status.activeTarget && status.relation === "available" ? <p className="setting-note">{t("version.standalone")} <a href="https://www.npmjs.com/package/ensemble-plugin" target="_blank" rel="noreferrer">npm ↗</a></p> : null}
      {job ? <p className="version-job" role="status">
        {job.phase === "failed" ? t(FAILURE[job.failure ?? "install"]) : job.phase === "installing" ? t("version.updating", { target: t(TARGET[job.target]) })
          : t(ACTIVATION[job.target], { target: t(TARGET[job.target]), version: job.version })}
        {job.recoveryPath ? <span className="mono"> {job.recoveryPath}</span> : null}
      </p> : null}
    </div>
  );
}
