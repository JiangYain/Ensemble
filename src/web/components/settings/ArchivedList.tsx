import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { formatDuration } from "@shared/format";
import type { SessionSummary } from "@shared/types";
import { closeSettings, navigate, routeHash, store } from "../../lib/app";
import { archiveUi, loadArchived, unarchiveSessions } from "../../lib/archive";
import { descendantsOf, type Descendants } from "../../lib/archivePlan";
import { modelFamily } from "../../lib/modelFamily";
import { flattenSessions } from "../../lib/sessionOrder";
import { useStore } from "../../lib/store";
import { dateMinute, phaseLabel, subtitleOf } from "../../lib/text";
import { useLang, useT } from "../../lib/useT";
import { harnessName, modelLabel } from "../../lib/view";
import { HarnessMark } from "../HarnessMark";
import { Icon } from "../Icons";
import { MenuButton } from "../Menu";
import { ModelSlot } from "../ModelMark";
import { exportMenuItems } from "../sessionActions";
import { Chip, IconButton, Spinner } from "../ui";

/** 一次最多画这么多行，其余在“显示更多”后面：归档的目的就是装下很长的历史，几千行一次画出来页面会卡。 */
const PAGE = 200;

/** 点进聚焦页：先收起设置窗口（不留一个盖在聚焦页上的设置窗），再换路由。 */
function openSession(id: string): void {
  closeSettings();
  navigate({ kind: "session", id });
}

interface ArchivedRowProps {
  session: SessionSummary;
  depth: number;
  below: Descendants;
  busy: boolean;
}

/**
 * 已归档会话的一行，三行字、一列动作，贴着设置窗口正文 616 的宽度：
 *   第一行 标题（链接，点整行都进入聚焦页）、“含 n 个下级”、“自动归档”标记
 *   第二行 副标题（执行端最后的回复或错误，一行省略）
 *   第三行 执行端 · 模型 · 档位 · 结果与耗时，归档时间靠右
 * 动作是取消归档与导出，在第一行的高度上；已归档的会话不能被别的操作，只能恢复或导出。
 * 行不画色条也没有工作中的氤氲：已归档的会话都是结束了的，状态只靠文字，不靠颜色。
 */
function ArchivedRow({ session, depth, below, busy }: ArchivedRowProps): ReactNode {
  const t = useT();
  const lang = useLang();
  const simulated = session.runtime === "fixture";
  const model = modelLabel(session, t);
  const effort = session.effort?.trim() || undefined;
  const subtitle = subtitleOf(session, t);
  // 执行端没有上报耗时（或不是“已完成”）就写阶段，不填零。
  const duration = session.phase === "done" ? session.lastRun?.durationMs : undefined;
  const when = session.archivedAt ? dateMinute(session.archivedAt, lang, true) : "";
  const href = routeHash({ kind: "session", id: session.id });

  const follow = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.stopPropagation();
    // 带修饰键的点击是“在别处打开”：浏览器自己处理，设置窗口留着。
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    // 不拦默认行为：地址照常由链接换成聚焦页的，这里只是同时把设置窗口收起来。
    closeSettings();
  };

  return (
    <div
      className="arow"
      role="listitem"
      data-phase={session.phase}
      data-depth={depth}
      style={depth > 0 ? ({ "--depth": depth } as CSSProperties) : undefined}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest("a,button,[role='menu']")) return;
        openSession(session.id);
      }}
    >
      {depth > 0 ? <span className="arow-branch" aria-hidden="true" /> : null}
      <div className="arow-avatar">
        <ModelSlot family={modelFamily(session.model)} simulated={simulated} size={20} />
      </div>
      <div className="arow-main">
        <div className="arow-top">
          <a className="arow-title" href={href} onClick={follow}>
            {session.title}
          </a>
          {below.count > 0 ? (
            <span className="arow-kids num">{below.complete ? t("archive.children", { n: below.count }) : t("archive.childrenAny")}</span>
          ) : null}
          {session.archivedBy === "retention" ? (
            <Chip tone="neutral" tip={t("archive.autoTip")}>
              {t("archive.auto")}
            </Chip>
          ) : null}
        </div>
        <div className="arow-sub" data-tip={subtitle}>
          {subtitle}
        </div>
        <div className="arow-meta">
          <span className="arow-spec">
            <span className="arow-harness">
              <HarnessMark harness={session.harness} size={11} variant="bare" />
              <span>{harnessName(session.harness, t)}</span>
            </span>
            <span className="arow-model" data-tip={model}>
              {simulated ? t("run.simulated") : model}
            </span>
            {!simulated && effort ? (
              <span className="a-effort">
                <span>{effort}</span>
              </span>
            ) : null}
            {session.fast === true ? <span className="a-effort"><span>Fast</span></span> : null}
          </span>
          <span className={`arow-state${duration === undefined ? "" : " num"}`} data-kind={session.phase}>
            {duration === undefined ? phaseLabel(session.phase, t) : formatDuration(duration)}
          </span>
          {when ? (
            <time className="arow-time num" dateTime={session.archivedAt}>
              {t("archive.archivedAt", { time: when })}
            </time>
          ) : null}
        </div>
      </div>
      <div className="arow-actions">
        <IconButton
          icon="unarchive"
          size={15}
          label={t("archive.unarchiveOf", { title: session.title })}
          data-tip={t("archive.unarchiveTip")}
          disabled={busy}
          onClick={() => void unarchiveSessions([session.id])}
        />
        <MenuButton items={() => exportMenuItems(session, t)} label={t("archive.exportOf", { title: session.title })} glyph={<Icon name="download" size={15} />} />
      </div>
    </div>
  );
}

/**
 * 设置“历史”分区里的已归档会话列表：一张平铺的历史，按任务树缩进（顺序与列表视图同一份，见 lib/sessionOrder）。
 * 它不属于任何 Main Agent 空间，没有画布；由 HistorySection 在服务报告了已归档个数时才画出来，老服务那里整个分区只有一句说明。
 *
 * 数据：已归档的会话不在快照里。第一次画出来才读一次整份（`GET /api/sessions?archived=only`），之后靠推送保持最新
 * （归档 / 取消归档都会推来摘要，见 lib/app.routeSummary），不轮询。读失败是一块内联的提示加“重试”，不是弹窗。
 * 列表在设置窗口自己的滚动区里滚动（不另起滚动容器），所以窗口标题行下沿的那条线照常跟着正文滚动出现。
 */
export function ArchivedList(): ReactNode {
  const t = useT();
  const archived = useStore(store, (s) => s.archived);
  const loaded = useStore(store, (s) => s.archivedLoaded);
  const list = useStore(archiveUi, (s) => s.list);
  const busy = useStore(archiveUi, (s) => s.busy > 0);
  const [shown, setShown] = useState(PAGE);

  // 读失败后不会自己再试（loaded 仍是 false，这个 effect 不会重跑）：重试是用户点的。
  useEffect(() => {
    if (!loaded) void loadArchived().catch(() => undefined);
  }, [loaded]);

  const rows = useMemo(() => flattenSessions(Object.values(archived)), [archived]);
  const visible = rows.length > shown ? rows.slice(0, shown) : rows;

  if (!loaded && list.status === "error") {
    return (
      <div className="alist-state" role="alert">
        <p>{t("archive.loadFailed")}</p>
        {list.error ? <p className="alist-error">{list.error}</p> : null}
        <button type="button" className="btn" onClick={() => void loadArchived({ force: true }).catch(() => undefined)}>
          <Icon name="refresh" size={14} />
          {t("common.retry")}
        </button>
      </div>
    );
  }
  if (!loaded) {
    return (
      <div className="alist-state alist-wait" role="status">
        <Spinner size={16} />
        <span>{t("archive.loading")}</span>
      </div>
    );
  }
  if (rows.length === 0) return <p className="alist-state">{t("archive.empty")}</p>;

  return (
    <div className="alist">
      <div className="alist-rows" role="list" aria-label={t("archive.title")}>
        {visible.map(({ session, depth }) => (
          <ArchivedRow key={session.id} session={session} depth={depth} below={descendantsOf(session, (id) => archived[id])} busy={busy} />
        ))}
      </div>
      {rows.length > visible.length ? (
        <div className="alist-more">
          <button type="button" className="btn" onClick={() => setShown((current) => current + PAGE)}>
            {t("archive.more", { n: rows.length - visible.length })}
          </button>
        </div>
      ) : null}
    </div>
  );
}
