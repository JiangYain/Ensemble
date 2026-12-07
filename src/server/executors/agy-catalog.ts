import type { ModelInfo } from "@shared/types";
import { AcpRpcError, type AcpRpc } from "./acp-rpc";
import { asRecord, HarnessStartError, str } from "./common";

interface Choice { id: string; label: string }
interface Selector { id: string; current?: string; choices: Choice[] }
interface Catalog { model?: Selector; effort?: Selector }

function choices(raw: unknown): Choice[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const option = asRecord(entry);
    if (Array.isArray(option?.["options"])) return choices(option["options"]);
    const id = str(option?.["value"]);
    return id ? [{ id, label: str(option?.["name"]) ?? id }] : [];
  });
}

export function agyCatalog(reply: unknown): Catalog {
  const raw = asRecord(reply)?.["configOptions"];
  const catalog: Catalog = {};
  for (const entry of Array.isArray(raw) ? raw : []) {
    const option = asRecord(entry);
    const id = str(option?.["id"]);
    if (!id || option?.["type"] !== "select") continue;
    const selector = { id, current: str(option["currentValue"]), choices: choices(option["options"]) };
    switch (option["category"] ?? id) {
      case "model":
        // Google offers Gemini to arbitrary ACP clients. Some CLI versions also enumerate
        // third-party models reserved for specific editors. Ensemble identifies as its own client.
        catalog.model = { ...selector, choices: selector.choices.filter((model) => /^gemini(?:[-./]|$)/i.test(model.id)) };
        break;
      case "thought_level": catalog.effort = selector; break;
    }
  }
  return catalog;
}

async function select(rpc: AcpRpc, sessionId: string, catalog: Catalog, key: keyof Catalog, value: string): Promise<Catalog> {
  const selector = catalog[key];
  const code = key === "model" ? "model_not_found" : "invalid_request";
  if (!selector?.choices.some((choice) => choice.id === value)) {
    throw new HarnessStartError(code, `Antigravity CLI does not offer ${key} "${value}" to Ensemble.`);
  }
  if (selector.current === value) return catalog;
  const next = agyCatalog(await rpc.request("session/set_config_option", { sessionId, configId: selector.id, value }));
  if (next[key]?.current !== value) throw new HarnessStartError(code, `Antigravity CLI did not confirm the selected ${key} "${value}".`);
  return next;
}

export function eligibleDefault(catalog: Catalog): Choice | undefined {
  const model = catalog.model;
  return model?.choices.find((choice) => choice.id === model.current) ?? model?.choices[0];
}

export async function configureAgy(rpc: AcpRpc, sessionId: string, catalog: Catalog, model?: string, effort?: string): Promise<Catalog> {
  const target = model ?? eligibleDefault(catalog)?.id;
  if (!target) throw new HarnessStartError("agy_no_models", "Antigravity CLI returned no Gemini models for this ACP client.");
  let next = await select(rpc, sessionId, catalog, "model", target);
  if (effort) next = await select(rpc, sessionId, next, "effort", effort);
  return next;
}

/** ACP reports thinking levels for the selected model. Read each model in the empty probe session. */
export async function agyModels(rpc: AcpRpc, sessionId: string, original: Catalog): Promise<ModelInfo[]> {
  const preferred = eligibleDefault(original);
  if (!preferred) throw new HarnessStartError("agy_no_models", "Antigravity CLI returned no Gemini models for this ACP client.");
  const models: ModelInfo[] = [];
  let current = original;
  try {
    for (const choice of original.model!.choices) {
      try {
        current = await select(rpc, sessionId, current, "model", choice.id);
      } catch (error) {
        // A catalogue can change while it is being read. Drop an explicitly rejected choice.
        if (choice.id !== preferred.id && error instanceof AcpRpcError && error.code === -32602) continue;
        throw error;
      }
      const effort = current.effort;
      models.push({
        ...choice, isDefault: choice.id === preferred.id,
        ...(effort?.choices.length ? { efforts: effort.choices.map(({ id }) => id), defaultEffort: effort.current } : {}),
      });
    }
  } finally {
    if (original.model?.current === preferred.id && current.model?.current !== preferred.id) {
      await configureAgy(rpc, sessionId, current, preferred.id, original.effort?.current);
    }
  }
  return models;
}
