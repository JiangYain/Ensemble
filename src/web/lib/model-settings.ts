import { effortRule, effortsAllowed, type StaleDefault } from "@shared/models";
import type { FastMode, HarnessId, HarnessInfo, ModelSettingsIssue } from "@shared/types";
import { api } from "./api";
import { applyHarness, perform, store, type ModelPatch, type ModelSelection, type PendingModelSettings } from "./app";
import { translate } from "./i18n";

/**
 * 保存队列。每个执行端一条，同一时刻只有一个请求在途。界面上改了什么记成补丁（只含改过的字段，见 lib/app 的 PendingModelSettings），
 * 请求体按补丁里有的字段写，而不是把整份快照与服务端的值比一比去猜“改了什么”——值的差异分不清“用户改了”和“别的页面改了”：
 *  · 只改模型（名单、档位、默认模型）：带名单与档位，不带 Fast——别的页面刚设的 Fast 策略不会被这一页过时的值盖回去；
 *  · 只改 Fast：请求体就是单独的 `{ fastMode }`，不把一份可能已经过时的名单写回去，设置损坏时“视为都没开放”也不会顺带落盘；
 *  · 两样都改过：一个请求都带上。
 * 在途期间又改的，同一字段取最新，合并成下一批，等这次回执之后再发；回执里的执行端信息先应用，所以没改过的字段显示的始终是服务端最新的值。
 * 发出的这一批失败了就不再重发：界面回到服务端确认的那份，并提示失败；之后排队的另一批各自照常发。
 */
type Selection = ModelSelection;
type Allowed = Selection["allowed"];
type Pending = PendingModelSettings | undefined;

export const modelSettingsMessage = {
  invalid_entry: "harness.modelSettings.invalid_entry",
  unreadable_file: "harness.modelSettings.unreadable_file",
} as const satisfies Record<ModelSettingsIssue, string>;

/** 指定的默认模型用不了时的说明（按失效的原因；词条键写成字面量，死键检查才认得出它们仍在使用）。 */
export const staleDefaultMessage = {
  missing: "harness.defaultStale.missing",
  not_allowed: "harness.defaultStale.not_allowed",
} as const satisfies Record<StaleDefault["why"], string>;

/** 服务端已确认的那份。设置损坏时视为什么都没开放，重新保存即可修复；没有这个执行端的信息（不该发生）时是“不设限、没有记录”。 */
function savedSelection(info: HarnessInfo | undefined): Selection {
  const fastMode = info?.fastMode ?? "off";
  if (info === undefined) return { allowed: null, efforts: {}, userDefaultModel: null, fastMode };
  if (info.modelSettingsIssue) return { allowed: [], efforts: {}, userDefaultModel: null, fastMode };
  return { allowed: info.allowedModels ?? null, efforts: info.allowedEfforts ?? {}, userDefaultModel: info.userDefaultModel ?? null, fastMode };
}

/** 界面上此刻的选择：服务端确认的那份，盖上还没确认的编辑（先是在途的，再是排队的）；没改过的字段始终读服务端最新的。 */
function currentSelection(info: HarnessInfo | undefined, pending: Pending): Selection {
  return { ...savedSelection(info), ...pending?.sent, ...pending?.queued };
}

/** 这个补丁改的是模型这一侧（名单、档位、默认模型），而不只是 Fast。 */
function touchesModels(patch: ModelPatch | undefined): boolean {
  return patch !== undefined && (patch.allowed !== undefined || patch.efforts !== undefined || patch.userDefaultModel !== undefined);
}

/**
 * 还没确认的编辑里有没有改模型这一侧的。只改了 Fast 时没有：模型区照常显示服务端那份，设置损坏的说明也留着
 * （改 Fast 不是在修那份损坏的名单）。
 */
export function modelsEdited(pending: Pending): boolean {
  return touchesModels(pending?.sent) || touchesModels(pending?.queued);
}

/** Fast 的默认策略（含还在保存途中的）：没有记录就是 off——默认标准速度，按次要求 Fast 仍然可以。 */
export function fastSelection(info: HarnessInfo, pending: Pending): FastMode {
  return currentSelection(info, pending).fastMode;
}

/** 用户指定的默认模型（含还在保存途中的）；null＝没指定，沿用执行端自己的默认。它可能已经失效，是否可用看 resolveModelChoices。 */
export function defaultSelection(info: HarnessInfo, pending: Pending): string | null {
  return currentSelection(info, pending).userDefaultModel;
}

export function modelSelection(info: HarnessInfo, pending: Pending): Allowed {
  return currentSelection(info, pending).allowed;
}

export function effortSelection(info: HarnessInfo, pending: Pending): Selection["efforts"] {
  return currentSelection(info, pending).efforts;
}

/** 只修改这次点选的模型；探测暂时缺少的 id 仍保留在原名单里。 */
export function changeModelChecks(harness: HarnessId, ids: readonly string[], on: boolean): void {
  const state = store.get();
  const info = state.harnesses.find((item) => item.id === harness);
  if (!info) return;
  const catalog = info.models.map((model) => model.id);
  const wanted = new Set(modelSelection(info, state.pendingModelSettings[harness]) ?? catalog);
  for (const id of ids) {
    if (on) wanted.add(id);
    else wanted.delete(id);
  }
  saveModelSelection(harness, { allowed: [...new Set([...catalog, ...wanted])].filter((id) => wanted.has(id)) });
}

/**
 * 修改某个模型的一个推理档位。开放的模型至少留一档：把最后一档也取消，界面会说“没有档位可选”，
 * 派发时却无从固定，所以这样的修改不予保存。目录暂时没有返回的档位仍保留在记录里。
 */
export function changeEffortCheck(harness: HarnessId, modelId: string, effort: string, on: boolean): void {
  const state = store.get();
  const info = state.harnesses.find((item) => item.id === harness);
  const offered = info?.models.find((model) => model.id === modelId)?.efforts ?? [];
  if (!info || !offered.includes(effort)) return;
  const efforts = effortSelection(info, state.pendingModelSettings[harness]);
  const rule = effortRule(efforts, modelId);
  const wanted = new Set(effortsAllowed(offered, rule));
  if (on) wanted.add(effort);
  else wanted.delete(effort);
  const visible = offered.filter((candidate) => wanted.has(candidate));
  if (visible.length === 0) return;
  const unseen = (rule ?? []).filter((candidate) => !offered.includes(candidate));
  saveModelSelection(harness, { efforts: { ...efforts, [modelId]: [...visible, ...unseen] } });
}

export function clearEffortLimit(harness: HarnessId, modelId: string): void {
  const { harnesses, pendingModelSettings } = store.get();
  const info = harnesses.find((item) => item.id === harness);
  if (!info) return;
  const efforts = effortSelection(info, pendingModelSettings[harness]);
  if (!Object.hasOwn(efforts, modelId)) return;
  const { [modelId]: _removed, ...remaining } = efforts;
  saveModelSelection(harness, { efforts: remaining });
}

/**
 * 记下用户改了什么（只记给出的字段）并排进这个执行端的队列；关掉再打开设置窗口仍然看到同一份在途选择。
 * 补丁里的 `allowed` / `efforts` 是整份（调用方在界面上此刻的选择上改好再给），`userDefaultModel` 与 `fastMode` 是新取值。
 */
export function saveModelSelection(harness: HarnessId, patch: ModelPatch): void {
  const { pendingModelSettings, harnesses } = store.get();
  const info = harnesses.find((item) => item.id === harness);
  if (info?.modelSettingsIssue === "unreadable_file") return;
  // 只记真正给出的字段：undefined 是“没改”，不是“改成空”。
  const edit: ModelPatch = {
    ...(patch.allowed === undefined ? {} : { allowed: patch.allowed }),
    ...(patch.efforts === undefined ? {} : { efforts: patch.efforts }),
    ...(patch.userDefaultModel === undefined ? {} : { userDefaultModel: patch.userDefaultModel }),
    ...(patch.fastMode === undefined ? {} : { fastMode: patch.fastMode }),
  };
  if (Object.keys(edit).length === 0) return;
  const pending = pendingModelSettings[harness];
  if (touchesModels(edit)) {
    // 新名单把指定的默认模型排除在外（取消勾选它、全不选）：一并清掉，与服务端同一条规则，界面不会先停在“默认没被开放”上。
    // 只改 Fast 的不算：它没动名单，也就不该顺带带上一份清默认的模型修改。
    const next = { ...currentSelection(info, pending), ...edit };
    if (next.allowed !== null && next.userDefaultModel !== null && !next.allowed.includes(next.userDefaultModel)) edit.userDefaultModel = null;
  }
  store.set({ pendingModelSettings: { ...pendingModelSettings, [harness]: { ...pending, queued: { ...pending?.queued, ...edit } } } });
  // 队列里已经有这个执行端的条目，就是上一个请求还在途：它结束后会接着发新排的这一批。
  if (pending === undefined) void flush(harness);
}

/** 指定（或用 null 取消）一个执行端的默认模型。 */
export function chooseDefaultModel(harness: HarnessId, model: string | null): void {
  saveModelSelection(harness, { userDefaultModel: model });
}

/** 指定一个执行端的 Fast 默认策略；与模型编辑走同一条保存队列、同一份回执与失败提示。 */
export function chooseFastMode(harness: HarnessId, mode: FastMode): void {
  saveModelSelection(harness, { fastMode: mode });
}

/** 这个执行端的队列收队：没有在途的，也没有排队的了。 */
function closeQueue(harness: HarnessId): void {
  const { pendingModelSettings } = store.get();
  if (pendingModelSettings[harness] === undefined) return;
  const { [harness]: _closed, ...rest } = pendingModelSettings;
  store.set({ pendingModelSettings: rest });
}

async function flush(harness: HarnessId): Promise<void> {
  for (;;) {
    const { pendingModelSettings, lang, harnesses } = store.get();
    const edit = pendingModelSettings[harness]?.queued;
    if (edit === undefined) {
      closeQueue(harness);
      return;
    }
    // 排队的这一批变成在途的：界面照样显示它们；从这一刻起再改的，进新的一批。
    store.set({ pendingModelSettings: { ...pendingModelSettings, [harness]: { sent: edit } } });
    // 请求体只按这一批里有的字段写。改了模型这一侧：名单与档位带整份（没改的那份取服务端此刻的），默认模型与 Fast 只在被改时才带——
    // 失效的旧默认（执行端已不再提供）不能随着“只是勾了一个别的模型”被当作新的指定再送一遍，否则服务端按“指定”核对它，整次保存都会被拒绝；
    // 别的页面刚设的 Fast 也不会被这一页没碰过的值盖回去。只改了 Fast：单独的 { fastMode }。
    const view = { ...savedSelection(harnesses.find((item) => item.id === harness)), ...edit };
    const response = await perform(
      () =>
        touchesModels(edit)
          ? api.setAllowedModels(harness, view.allowed, view.efforts, edit.userDefaultModel, edit.fastMode)
          : api.setAllowedModels(harness, undefined, undefined, undefined, edit.fastMode),
      translate(lang, "harness.modelsSaveFailed"),
    );
    // 先应用回执里的执行端信息，再丢掉这一批：成功的取值已经在回执里，界面不会先回跳到旧值；失败的这一批随之回到服务端那份。
    if (response) applyHarness(response.harness);
    if (store.get().pendingModelSettings[harness]?.queued === undefined) {
      closeQueue(harness);
      return;
    }
  }
}
