import { clip, collapseWhitespace } from "@shared/format";
import type { ModelChoices } from "@shared/models";
import type { FastMode, HarnessInfo } from "@shared/types";

/**
 * Fast 模式在 MCP 输出里的文字：`harnesses` 里每个执行端的 Fast 一块，以及模型旁边的标记。
 * 与 format.ts 一样：写给主模型看的英文、简短、一行一件事、只陈述事实；纯函数。单独成文件，免得再往 format.ts 里堆。
 *
 * 事实只来自两处：目录（`ModelInfo.supportsFast` / `fastDescription`，执行端自己报告的，描述原样引用、不改写）与用户在设置里给这个执行端定的策略（`HarnessInfo.fastMode`）。
 * 一个会话是否真的在 Fast 里，只看摘要里执行端回报的 `fast`：请求过、默认开着，都不算（见 `FAST_MARK`）。
 *
 * 没被开放的模型对主 Agent 不存在（与 `models:` 行一致）：这里只点名开放给主 Agent 的、目录标了支持 Fast 的模型；
 * 目录里还有别的模型支持 Fast、却没有开放时，只说“有这回事”，从不说出它们的名字。
 */

/** 模型旁边的标记。只在执行端实际回报以 Fast 运行（`SessionSummary.fast === true`）时才写：请求过、默认开着、回报的是标准档位或还没回报，都不写。 */
export const FAST_MARK = "Fast";

/** 同一个执行端的 Fast 现状。 */
export interface FastView {
  /** 用户给这个执行端定的策略；没设置过是 off（默认标准速度，仍允许按次选择 Fast）。 */
  policy: FastMode;
  /** 完整目录里有没有模型标了支持 Fast（不论开没开放给主 Agent）：只用来说“有，但没有开放的”，从不点名。 */
  catalogHasFast: boolean;
  /** 开放给主 Agent 的、目录标了支持 Fast 的模型；描述是执行端的原话。 */
  models: Array<{ id: string; description?: string }>;
}

const SHOWN_MODELS = 8;
/** 文字里引用执行端原话的长度上限（只是防止一段超长的描述每个回合都进上下文）；结构化结果里仍是原文。 */
const DESCRIPTION_CHARS = 400;

/**
 * 这个执行端要不要说 Fast：就绪、设置读得出来，并且完整目录里有模型标了支持 Fast，或者用户给它设过策略（on / disabled），就说当前策略；
 * 两样都没有（绝大多数执行端）就什么也不写，输出与没有 Fast 之前一字不差。
 * 开放给主 Agent 的模型里一个也不支持，不是不说的理由：策略照写，并明说“没有开放的支持模型”——否则用户设的 on / disabled 会被悄悄吞掉，
 * 主 Agent 也不知道目录里有 Fast、只是没有开放。设置读不出来（blocked）时策略无从得知：不说，免得把“不知道”写成“默认标准”。
 */
export function harnessFast(info: Pick<HarnessInfo, "status" | "fastMode" | "models">, choices: Pick<ModelChoices, "kind" | "models">): FastView | undefined {
  if (info.status !== "ready" || choices.kind === "blocked") return undefined;
  const policy = info.fastMode ?? "off";
  const catalogHasFast = info.models.some((model) => model.supportsFast === true);
  if (!catalogHasFast && policy === "off") return undefined;
  const models = choices.models
    .filter((model) => model.supportsFast === true)
    .map((model) => ({ id: model.id, ...(model.fastDescription ? { description: model.fastDescription } : {}) }));
  return { policy, catalogHasFast, models };
}

function names(ids: readonly string[]): string {
  const shown = ids.slice(0, SHOWN_MODELS).join(", ");
  return ids.length > SHOWN_MODELS ? `${shown}, … (+${ids.length - SHOWN_MODELS})` : shown;
}

/** 描述相同的模型合成一组（同一个执行端的几个模型多半共用一句话）；没有描述的模型不出现，也不替它们编一句。 */
function descriptionLines(models: FastView["models"]): string[] {
  const groups = new Map<string, string[]>();
  for (const model of models) {
    if (model.description === undefined) continue;
    const text = clip(collapseWhitespace(model.description), DESCRIPTION_CHARS);
    groups.set(text, [...(groups.get(text) ?? []), model.id]);
  }
  return [...groups].map(([text, ids]) => `      ${names(ids)} — harness description: "${text}"`);
}

/**
 * `harnesses` 里附在 `models:` / `efforts:` 之后的 Fast 一块：策略（off / on / disabled）、哪些开放的模型目录标了支持，
 * 以及执行端对它的原话（disabled 时不写：用不了，原话没有用）。
 * 没有开放的支持模型时（空名单）：照写策略并说明这个事实，不点名未开放的模型，也不叫主 Agent 去传 `fast: true`。
 */
export function fastLines(view: FastView): string[] {
  const ids = view.models.map((model) => model.id);
  const open = ids.length > 0;
  if (view.policy === "disabled") {
    return [
      `    fast: disabled by the user in Ensemble's settings — \`fast: true\` is refused for this harness${open ? ` (the harness marks ${names(ids)} as supporting Fast)` : ""}`,
    ];
  }
  // 空名单：目录里有 Fast（只是没有开放）与目录里根本没有，是两件不同的事实，分开说；都不带模型名。
  const none = view.catalogHasFast
    ? "the harness marks some of its models as supporting Fast, but none of the models open to you is one of them"
    : "none of the models open to you is marked as supporting Fast";
  const head =
    view.policy === "on"
      ? open
        ? `    fast: on by default (the user's setting) — the default for ${names(ids)}, which the harness marks as supporting Fast; pass \`fast: false\` for standard speed`
        : `    fast: on by default (the user's setting) — ${none}, so sessions run at standard speed`
      : open
        ? `    fast: standard speed by default — pass \`fast: true\` to use Fast on ${names(ids)}, which the harness marks as supporting it`
        : `    fast: standard speed by default — ${none}`;
  return [head, ...descriptionLines(view.models)];
}

/**
 * 结构化结果里的 Fast：策略、完整目录里有没有支持的模型（只是个布尔，不带名字），以及开放给主 Agent 的支持模型
 * （描述是执行端的原文，不裁剪、不改写）。
 */
export function fastData(view: FastView): Record<string, unknown> {
  return {
    policy: view.policy,
    catalogHasFast: view.catalogHasFast,
    models: view.models.map((model) => ({ id: model.id, ...(model.description !== undefined ? { description: model.description } : {}) })),
  };
}
