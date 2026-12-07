import { useId, useMemo, useState, type ReactNode } from "react";
import { formatCount } from "@shared/format";
import type { SessionState } from "@shared/projection";
import type { TFunction } from "../lib/i18n";
import { overallRate, rateText, runSpeeds, type FirstKind, type RateGap, type RunSpeed } from "../lib/speed";
import { shortDuration, timeOfDay } from "../lib/text";
import { useT } from "../lib/useT";
import { Section } from "./bits";
import { Icon } from "./Icons";

/**
 * 概览栏的“速度”分区：最近一次运行的首次响应、首字与输出速率；有多次运行时，各次运行收在一个可展开的小表里。
 * 口径与边界处理都在 lib/speed.ts；这里只负责把它写成界面上的数字、一句话的说明，以及悬停时的完整口径。
 * 没有读数就写一条淡色短线，并说明原因——不写 0，也不去估算。
 */

/** 速率的单位：与语言无关，不进词典。 */
const RATE_UNIT = "tok/s";
const DASH = "—";
/** 小表里最多列出最近的几次运行。 */
const MAX_RUNS = 8;

const KIND_KEYS: Record<FirstKind, string> = {
  reasoning: "speed.kind.reasoning",
  assistant: "speed.kind.assistant",
  tool: "speed.kind.tool",
  question: "speed.kind.question",
};

const GAP_KEYS: Record<RateGap, string> = {
  unreported: "speed.gap.unreported",
  waiting: "speed.gap.waiting",
  zero: "speed.gap.zero",
  short: "speed.gap.short",
};

/** 时长：不足 1 毫秒写“<1ms”，其余与工具耗时同一种写法。 */
const dur = (ms: number): string => (ms < 1 ? "<1ms" : shortDuration(ms));

// ───────────────────────── 文字：行内说明与悬停口径 ─────────────────────────

function firstTip(speed: RunSpeed, t: TFunction): string {
  const lines = [
    speed.first
      ? t("speed.tip.first", { time: dur(speed.first.ms), kind: t(KIND_KEYS[speed.first.kind]) })
      : t(speed.live ? "speed.tip.firstWait" : "speed.tip.firstNone"),
  ];
  if (speed.queuedMs !== undefined) lines.push(t("speed.tip.queued", { time: dur(speed.queuedMs) }));
  lines.push(t("speed.tip.clock"));
  return lines.join("\n");
}

function textTip(speed: RunSpeed, t: TFunction): string {
  const text = speed.text;
  if (!text) return t(speed.live ? "speed.tip.textWait" : speed.unattributedText ? "speed.tip.textUnattributed" : "speed.tip.textNone");
  if (!text.streamed) return t("speed.tip.textWhole", { time: dur(text.ms) });
  const lines = [t("speed.tip.text", { time: dur(text.ms) })];
  if (text.before) {
    const boundedTools = text.before.tools - (text.before.unbounded ?? 0);
    if (boundedTools + text.before.waits > 0) {
      lines.push(t("speed.tip.textBefore", { tools: boundedTools, waits: text.before.waits, time: dur(text.before.ms) }));
    }
    if (text.before.unbounded) lines.push(t("speed.tip.unbounded", { n: text.before.unbounded }));
    if (text.before.sinceMs !== undefined) lines.push(t("speed.tip.textSince", { time: dur(text.before.sinceMs) }));
  }
  return lines.join("\n");
}

function rateTip(speed: RunSpeed, t: TFunction): string {
  const rate = speed.rate;
  if (!rate) return [t(GAP_KEYS[speed.gap ?? "unreported"]), t("speed.tip.source")].join("\n");
  const lines = [
    t("speed.tip.rate", { tokens: String(rate.outputTokens), active: dur(rate.activeMs), rate: rateText(rate.perSec) }),
    rate.asOf !== undefined
      ? t("speed.tip.spanAsOf", { time: timeOfDay(rate.asOf), span: dur(rate.spanMs) })
      : t("speed.tip.spanEnded", { span: dur(rate.spanMs) }),
  ];
  if (rate.excludedMs > 0) {
    lines.push(t("speed.tip.excluded", { time: dur(rate.excludedMs), tools: rate.tools - rate.unbounded, waits: rate.waits }));
  }
  if (rate.unbounded > 0) lines.push(t("speed.tip.unbounded", { n: rate.unbounded }));
  if (rate.wholeRunPerSec !== undefined) lines.push(t("speed.tip.whole", { rate: rateText(rate.wholeRunPerSec) }));
  if (rate.reasoningTokens !== undefined) lines.push(t("speed.tip.reasoning", { tokens: String(rate.reasoningTokens) }));
  lines.push(t("speed.tip.latency"), t("speed.tip.source"));
  return lines.join("\n");
}

/** 速率那一行的第二行：有速率时是“多少 token、有效多久”，没有时是没有的原因。 */
function rateSub(speed: RunSpeed, t: TFunction): string {
  const rate = speed.rate;
  if (!rate) return t(GAP_KEYS[speed.gap ?? "unreported"]);
  return [t("speed.tokens", { tokens: formatCount(rate.outputTokens) }), t("speed.active", { time: dur(rate.activeMs) })].join(" · ");
}

/** 小表里一次运行的悬停提示：把这一次的三个读数各写一行；完整口径在上面三行各自的提示里。 */
function runTip(speed: RunSpeed, t: TFunction): string {
  const title = speed.live ? `${t("speed.run", { n: speed.run.index })} · ${t("speed.live")}` : t("speed.run", { n: speed.run.index });
  const first = speed.first ? dur(speed.first.ms) : DASH;
  const text = speed.text ? (speed.text.streamed ? dur(speed.text.ms) : t("speed.textWhole")) : DASH;
  const rate = speed.rate ? `${rateText(speed.rate.perSec)} ${RATE_UNIT} · ${rateSub(speed, t)}` : rateSub(speed, t);
  return [
    title,
    t("speed.line", { label: t("speed.first"), value: first }),
    t("speed.line", { label: t("speed.text"), value: text }),
    t("speed.line", { label: t("speed.rate"), value: rate }),
  ].join("\n");
}

// ───────────────────────── 组件 ─────────────────────────

const Nil = (): ReactNode => <span className="speed-nil">{DASH}</span>;

/** 一行读数：整行带悬停与聚焦口径，标签与数值都是它的悬停目标，键盘与读屏也能读到完整口径。 */
function Reading({ label, tip, children }: { label: string; tip: string; children: ReactNode }): ReactNode {
  return (
    <div className="kv" tabIndex={0} data-tip={tip} aria-description={tip}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function RunTable({
  id,
  speeds,
  latest,
  t,
}: {
  id: string;
  speeds: readonly RunSpeed[];
  latest: RunSpeed;
  t: TFunction;
}): ReactNode {
  const overall = useMemo(() => overallRate(speeds), [speeds]);
  const overallTip = overall
    ? t("speed.tip.overall", { runs: overall.runs, tokens: String(overall.outputTokens), active: dur(overall.activeMs) })
    : undefined;
  const shown = speeds.slice(-MAX_RUNS);
  return (
    <>
      <div className="speed-runs" role="table" id={id} aria-label={t("speed.runs")}>
        <div className="speed-run speed-run--head" role="row">
          <span role="columnheader">{t("speed.col.run")}</span>
          <span role="columnheader">{t("speed.col.first")}</span>
          <span role="columnheader">{t("speed.col.text")}</span>
          <span role="columnheader">{RATE_UNIT}</span>
        </div>
        {shown.map((speed) => {
          const tip = runTip(speed, t);
          return (
            <div
              key={speed.run.id}
              className="speed-run"
              role="row"
              tabIndex={0}
              data-current={speed === latest ? "" : undefined}
              data-tip={tip}
              aria-description={tip}
            >
              <span role="cell" className="num">
                {speed.run.index}
              </span>
              <span role="cell" className="num">
                {speed.first ? dur(speed.first.ms) : <Nil />}
              </span>
              <span role="cell" className="num">
                {speed.text?.streamed ? dur(speed.text.ms) : <Nil />}
              </span>
              <span role="cell" className="num">
                {speed.rate ? rateText(speed.rate.perSec) : <Nil />}
              </span>
            </div>
          );
        })}
        {overall ? (
          <div className="speed-run speed-run--total" role="row" tabIndex={0} data-tip={overallTip} aria-description={overallTip}>
            <span role="rowheader">{t("speed.overall")}</span>
            <span role="cell" className="num">
              {rateText(overall.perSec)}
            </span>
          </div>
        ) : null}
      </div>
      {speeds.length > shown.length ? <p className="speed-more">{t("speed.moreRuns", { n: shown.length })}</p> : null}
    </>
  );
}

export function SpeedSection({ state }: { state: SessionState }): ReactNode {
  const t = useT();
  const speeds = useMemo(() => runSpeeds(state), [state, state.seq]);
  const [open, setOpen] = useState(false);
  const tableId = useId();
  const latest = speeds[speeds.length - 1];
  const starting = latest === undefined && state.runs.some((run) => run.status === "starting");
  const sectionKey = latest ? "data" : starting ? "starting" : "empty";

  // 第一次进入连接或拿到读数时换一个 key：分区跟着展开，不停在最初“还没有”的折叠状态上。
  return (
    <Section key={sectionKey} title={t("sum.speed")} defaultOpen={latest !== undefined || starting}>
      {latest === undefined ? (
        <p className="muted">{t(starting ? "sum.speedStarting" : "sum.noSpeed")}</p>
      ) : (
        <>
          {speeds.length >= 2 || latest.live ? (
            <p className="speed-caption">
              {[speeds.length >= 2 ? t("speed.latest", { n: latest.run.index }) : undefined, latest.live ? t("speed.live") : undefined]
                .filter((part) => part !== undefined)
                .join(" · ")}
            </p>
          ) : null}
          <dl className="kvs kvs--speed">
            <Reading label={t("speed.first")} tip={firstTip(latest, t)}>
              {latest.first ? <span className="num">{dur(latest.first.ms)}</span> : <Nil />}
            </Reading>
            <Reading label={t("speed.text")} tip={textTip(latest, t)}>
              {latest.text?.streamed ? <span className="num">{dur(latest.text.ms)}</span> : <Nil />}
              {latest.text && !latest.text.streamed ? <span className="kv-sub">{t("speed.textWhole")}</span> : null}
              {latest.text?.streamed && latest.text.before ? (
                <span className="kv-sub">{t("speed.before", { n: latest.text.before.tools + latest.text.before.waits })}</span>
              ) : null}
            </Reading>
            <Reading label={t("speed.rate")} tip={rateTip(latest, t)}>
              {latest.rate ? (
                <span>
                  <span className="num">{rateText(latest.rate.perSec)}</span>
                  <span className="speed-unit">{RATE_UNIT}</span>
                </span>
              ) : (
                <Nil />
              )}
              <span className="kv-sub">{rateSub(latest, t)}</span>
            </Reading>
          </dl>
          {speeds.length >= 2 ? (
            <>
              <button
                type="button"
                className="speed-toggle"
                aria-expanded={open}
                aria-controls={open ? tableId : undefined}
                onClick={() => setOpen((value) => !value)}
              >
                <Icon name="chevronRight" size={12} className="speed-chevron" strokeWidth={2} />
                <span>{t("speed.runs")}</span>
                <span className="num">{speeds.length}</span>
              </button>
              {open ? <RunTable id={tableId} speeds={speeds} latest={latest} t={t} /> : null}
            </>
          ) : null}
        </>
      )}
    </Section>
  );
}
