import { useId, useRef, type ReactNode } from "react";
import type { FastMode, HarnessInfo } from "@shared/types";
import { store } from "../../lib/app";
import { chooseFastMode, fastSelection } from "../../lib/model-settings";
import { useStore } from "../../lib/store";
import { useT } from "../../lib/useT";
import { harnessName } from "../../lib/view";
import { Section } from "../bits";
import { SegmentedMark } from "../SegmentedMark";
import { moveFocus } from "./keys";

/** 三种策略，按界面上从左到右的顺序。 */
const MODES = ["off", "on", "disabled"] as const satisfies readonly FastMode[];

/** 词条键写成字面量（不在运行时拼），死键检查才认得出它们仍在使用。 */
const LABEL = {
  off: "harness.fastMode.off",
  on: "harness.fastMode.on",
  disabled: "harness.fastMode.disabled",
} as const satisfies Record<FastMode, string>;

const NOTE = {
  off: "harness.fastNote.off",
  on: "harness.fastNote.on",
  disabled: "harness.fastNote.disabled",
} as const satisfies Record<FastMode, string>;

/**
 * 这个执行端有没有 Fast 可设：目录里有模型报告支持，或者服务端已经记着一份策略（目录暂时读不到时也要让人看得见、改得回）。
 * 旧服务从不产生这两项，所以对它连着的页面，这一块整个不出现，也不会发出旧服务不认得的请求。
 */
export function fastApplies(info: HarnessInfo): boolean {
  return info.fastMode !== undefined || info.models.some((model) => model.supportsFast === true);
}

/**
 * 一个执行端的 Fast 默认策略：默认关闭（没有记录，默认标准速度，按次要求 Fast 仍可以）、默认开启、禁止开启。
 * 沿用设置窗口的分段控件（.segmented + SegmentedMark）与单选组的键盘约定，选中即保存，没有保存按钮。
 * 保存走模型编辑的同一条队列（lib/model-settings 的 pendingModelSettings）：在途的改动先显示在这里、回执更新这里、失败时同一条提示。
 * 队列记的是用户改了哪些字段：只改 Fast 时请求体就是单独的 { fastMode }，只改模型时请求体不带 Fast（别的页面刚设的策略不会被盖回去）。
 * 设置文件读不出来时保存不了，整块不画（上面的模型分区已经说明了原因）。
 */
export function FastPolicy({ info }: { info: HarnessInfo }): ReactNode {
  const t = useT();
  const pending = useStore(store, (s) => s.pendingModelSettings[info.id]);
  const note = useId();
  const group = useRef<HTMLDivElement>(null);
  if (!fastApplies(info) || info.modelSettingsIssue === "unreadable_file") return null;

  const mode = fastSelection(info, pending);
  const supported = info.models.some((model) => model.supportsFast === true);

  return (
    <Section title={t("harness.fast")} defaultOpen className="fast-section">
      <div className="fast-body">
        <div
          ref={group}
          className="segmented setting-control fast-control"
          role="radiogroup"
          aria-label={t("harness.fastGroup", { name: harnessName(info.id, t) })}
          aria-describedby={note}
          onKeyDown={(event) => {
            const next = moveFocus(event, [...(group.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])], { axis: "both", wrap: true });
            next?.click();
          }}
        >
          <SegmentedMark />
          {MODES.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={mode === option}
              tabIndex={mode === option ? 0 : -1}
              data-active={mode === option ? "" : undefined}
              onClick={() => {
                if (mode !== option) chooseFastMode(info.id, option);
              }}
            >
              {t(LABEL[option])}
            </button>
          ))}
        </div>
        <div className="fast-notes" id={note}>
          <p className="fast-note">{t(NOTE[mode])}</p>
          {supported ? null : <p className="fast-note">{t("harness.fastNoModel")}</p>}
        </div>
      </div>
    </Section>
  );
}
