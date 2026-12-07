import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SetAllowedModelsRequest } from "@shared/protocol";
import { TEST_CAPABILITIES } from "@shared/testing";
import type { HarnessInfo, ModelInfo } from "@shared/types";
import { applyHarness, setLang, store } from "./app";
import { translate } from "./i18n";
import {
  changeEffortCheck,
  changeModelChecks,
  chooseDefaultModel,
  chooseFastMode,
  defaultSelection,
  effortSelection,
  fastSelection,
  modelSelection,
  modelsEdited,
  saveModelSelection,
} from "./model-settings";

/**
 * 模型设置的保存队列：每个执行端同一时刻只有一个请求在途，在途期间又改的合并成下一批。
 * 这里不替换 api，而是替换 fetch，断言真正发到线上的请求体——请求体该带哪些字段，取决于用户这一批里改了哪些字段，
 * 而不是把整份快照与服务端此刻的值比一比去猜（值的差异分不清“用户改了”和“别的页面改了”）。
 */

const MODELS: ModelInfo[] = [
  { id: "m-a", label: "Alpha", isDefault: true },
  { id: "m-b", label: "Beta", supportsFast: true },
  { id: "m-c", label: "Gamma", efforts: ["low", "high"], supportsFast: true },
];

const harness = (patch: Partial<HarnessInfo> = {}): HarnessInfo => ({
  id: "codex",
  displayName: "Codex",
  runtime: "native",
  status: "ready",
  version: "0.151.0",
  models: MODELS,
  defaultModel: "m-a",
  capabilities: TEST_CAPABILITIES,
  access: { read_only: { level: "enforced", mechanism: "sandbox" }, full: { level: "none", mechanism: "no sandbox" } },
  checkedAt: "2026-01-01T00:00:00.000Z",
  ...patch,
});

/**
 * 假服务端按真服务端的规则落盘：整份名单省略＝只改 Fast（此时别的字段一律不能带）；没带 `fastMode` 时必须给名单；
 * 保存 off 清掉 Fast 这一项；新名单把默认模型排除在外时一并清掉；只改 Fast 的请求不动设置损坏的标记。
 * 不合这些规矩的请求体回 undefined，由调用方当作 400（见 shared/protocol.ts 里 SetAllowedModelsRequest 的说明）。
 */
function save(info: HarnessInfo, body: SetAllowedModelsRequest): HarnessInfo | undefined {
  const sole = body.allowed === undefined;
  if (sole && body.fastMode === undefined) return undefined;
  if (sole && (body.efforts !== undefined || body.userDefaultModel !== undefined)) return undefined;
  const { allowedModels, allowedEfforts, userDefaultModel, modelSettingsIssue, fastMode, ...rest } = info;
  const list = sole ? allowedModels : (body.allowed ?? undefined);
  const efforts = body.efforts ?? allowedEfforts;
  const wanted = body.userDefaultModel === undefined ? userDefaultModel : (body.userDefaultModel ?? undefined);
  const user = wanted !== undefined && (list === undefined || list.includes(wanted)) ? wanted : undefined;
  const fast = body.fastMode === undefined ? fastMode : body.fastMode === "off" ? undefined : body.fastMode;
  return {
    ...rest,
    ...(sole && modelSettingsIssue ? { modelSettingsIssue } : {}),
    ...(list === undefined ? {} : { allowedModels: list }),
    ...(efforts && Object.keys(efforts).length > 0 ? { allowedEfforts: efforts } : {}),
    ...(user === undefined ? {} : { userDefaultModel: user }),
    ...(fast === undefined ? {} : { fastMode: fast }),
  };
}

interface Held {
  respond(status: number): void;
}

/** 换上假服务端：每个请求都停在这里，等测试放行（settle）或让它失败（fail）；记下真正收到的请求体。 */
function serve(initial: HarnessInfo) {
  let info = initial;
  const bodies: SetAllowedModelsRequest[] = [];
  const held: Held[] = [];
  const stats = { inFlight: 0, peak: 0 };
  const paths: string[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(
      (path: string, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          paths.push(`${init?.method} ${path}`);
          const body = JSON.parse(String(init?.body)) as SetAllowedModelsRequest;
          bodies.push(body);
          stats.inFlight += 1;
          stats.peak = Math.max(stats.peak, stats.inFlight);
          held.push({
            respond: (status) => {
              stats.inFlight -= 1;
              const next = status === 200 ? save(info, body) : undefined;
              if (next) info = next;
              if (next) resolve(new Response(JSON.stringify({ harness: info }), { status: 200 }));
              else if (status === 200) resolve(new Response(JSON.stringify({ error: { code: "invalid_request", message: "bad body" } }), { status: 400 }));
              else resolve(new Response(JSON.stringify({ error: { code: "internal", message: "boom" } }), { status }));
            },
          });
        }),
    ),
  );

  /** 让最早在途的请求以这个状态码收场，并等队列处理完它之后的事：要么收队了，要么下一个请求已经停在服务那里。 */
  const finish = async (status: number): Promise<void> => {
    const next = held.shift();
    if (!next) throw new Error("没有在途的请求");
    next.respond(status);
    await vi.waitFor(
      () => {
        if (store.get().pendingModelSettings["codex"] !== undefined && held.length === 0) throw new Error("队列还在处理");
      },
      { interval: 5, timeout: 2_000 },
    );
  };

  return {
    bodies,
    paths,
    stats,
    /** 服务端此刻记着的这个执行端。 */
    info: (): HarnessInfo => info,
    /** 别的页面改了服务端的设置：这一页不知道，要等到下一份回执（或推送）才看得到。 */
    elsewhere(patch: Partial<HarnessInfo>): void {
      info = { ...info, ...patch };
    },
    settle: (): Promise<void> => finish(200),
    fail: (): Promise<void> => finish(500),
  };
}

function start(info: HarnessInfo) {
  store.set({ harnesses: [info], pendingModelSettings: {}, toasts: [] });
  return serve(info);
}

const shownInfo = (): HarnessInfo => store.get().harnesses[0]!;
const pendingOf = () => store.get().pendingModelSettings["codex"];
/** 界面此刻显示的 Fast 策略（服务端确认的盖上还没确认的）。 */
const fastNow = () => fastSelection(shownInfo(), pendingOf());

beforeEach(() => {
  setLang("zh");
});

afterEach(() => {
  vi.unstubAllGlobals();
  store.set({ harnesses: [], pendingModelSettings: {}, toasts: [] });
});

describe("保存队列：请求体只带用户这一批真正改了的字段", () => {
  it("名单不设限（两边的 allowed 都是 null）时，在途请求之后同时改的档位与 Fast 一起发出，不会退化成单独的 { fastMode } 而丢掉档位", async () => {
    const service = start(harness());
    // 请求 1：指定默认模型。名单不设限，所以名单是 null、没有任何档位记录。
    chooseDefaultModel("codex", "m-b");
    expect(service.bodies).toEqual([{ allowed: null, efforts: {}, userDefaultModel: "m-b" }]);

    // 它在途期间，在这份不设限的名单上同时改了一个模型的档位与 Fast。
    changeEffortCheck("codex", "m-c", "high", false);
    chooseFastMode("codex", "on");
    expect(service.bodies).toHaveLength(1);
    expect(effortSelection(shownInfo(), pendingOf())).toEqual({ "m-c": ["low"] });
    expect(fastNow()).toBe("on");

    await service.settle();
    expect(service.bodies).toHaveLength(2);
    // 新的档位一并带上；名单仍是 null（不设限）；默认模型请求 1 已经保存，不重发。
    expect(service.bodies[1]).toEqual({ allowed: null, efforts: { "m-c": ["low"] }, fastMode: "on" });
    expect(service.bodies[1]).not.toHaveProperty("userDefaultModel");

    await service.settle();
    expect(service.info()).toMatchObject({ allowedEfforts: { "m-c": ["low"] }, fastMode: "on", userDefaultModel: "m-b" });
    expect(service.info()).not.toHaveProperty("allowedModels");
    expect(pendingOf()).toBeUndefined();
    expect(service.stats.peak).toBe(1);
    expect(new Set(service.paths)).toEqual(new Set(["PUT /api/harnesses/codex/models"]));
  });

  it("模型单独编辑不撤销另一页面刚设的 disabled：A 在途、B 已排队，A 的回执带来 fastMode: disabled，B 不带 fastMode，禁用保持", async () => {
    const service = start(harness({ allowedModels: ["m-a", "m-b", "m-c"] }));
    changeModelChecks("codex", ["m-c"], false); // A：在途
    changeModelChecks("codex", ["m-b"], false); // B：排队
    expect(service.bodies).toEqual([{ allowed: ["m-a", "m-b"], efforts: {} }]);
    expect(service.bodies[0]).not.toHaveProperty("fastMode");
    expect(fastNow()).toBe("off");

    // 另一个页面此刻把 Fast 设成了禁止；这一页要到 A 的回执才知道。
    service.elsewhere({ fastMode: "disabled" });
    await service.settle();

    // 回执一到，没改过的 Fast 显示服务端最新的 disabled，而不是本页最初记下的 off。
    expect(shownInfo().fastMode).toBe("disabled");
    expect(fastNow()).toBe("disabled");
    // B 只改了模型：请求体不带 fastMode，更不会是 off。
    expect(service.bodies).toHaveLength(2);
    expect(service.bodies[1]).toEqual({ allowed: ["m-a"], efforts: {} });
    expect(service.bodies[1]).not.toHaveProperty("fastMode");

    await service.settle();
    expect(service.info().fastMode).toBe("disabled");
    expect(service.info().allowedModels).toEqual(["m-a"]);
    expect(shownInfo().fastMode).toBe("disabled");
    expect(pendingOf()).toBeUndefined();
  });

  it("同一个场景里别处的推送也一样：在途期间收到带新 Fast 策略的执行端信息，没改过的 Fast 跟着变，本页改过的名单仍是本页的", async () => {
    const service = start(harness({ allowedModels: ["m-a", "m-b", "m-c"] }));
    changeModelChecks("codex", ["m-c"], false);
    changeModelChecks("codex", ["m-b"], false);

    applyHarness({ ...harness({ allowedModels: ["m-a", "m-b", "m-c"] }), fastMode: "on" });
    expect(fastNow()).toBe("on");
    expect(modelSelection(shownInfo(), pendingOf())).toEqual(["m-a"]);

    service.elsewhere({ fastMode: "on" });
    await service.settle();
    expect(service.bodies[1]).not.toHaveProperty("fastMode");
    await service.settle();
    expect(service.info()).toMatchObject({ allowedModels: ["m-a"], fastMode: "on" });
  });

  it("只改 Fast：请求体就是单独的 { fastMode }，已有的名单、档位与默认模型原样保留；改回 off 也照发，服务端据此清掉这一项", async () => {
    const service = start(harness({ allowedModels: ["m-a", "m-c"], allowedEfforts: { "m-c": ["low"] }, userDefaultModel: "m-c" }));
    chooseFastMode("codex", "disabled");
    expect(service.bodies).toEqual([{ fastMode: "disabled" }]);
    // 乐观显示：还没有回执，界面已经是用户选的。
    expect(fastNow()).toBe("disabled");
    expect(modelsEdited(pendingOf())).toBe(false);

    await service.settle();
    expect(service.info()).toMatchObject({ allowedModels: ["m-a", "m-c"], allowedEfforts: { "m-c": ["low"] }, userDefaultModel: "m-c", fastMode: "disabled" });
    expect(shownInfo().fastMode).toBe("disabled");
    expect(pendingOf()).toBeUndefined();

    chooseFastMode("codex", "off");
    expect(service.bodies[1]).toEqual({ fastMode: "off" });
    await service.settle();
    expect(service.info()).not.toHaveProperty("fastMode");
    expect(shownInfo()).not.toHaveProperty("fastMode");
    expect(fastNow()).toBe("off");
  });

  it("排队的先后：Fast 排在在途的模型编辑后面，下一个请求是单独的 { fastMode }；模型编辑排在在途的 Fast 后面，下一个请求不带 fastMode", async () => {
    const service = start(harness({ allowedModels: ["m-a", "m-b", "m-c"] }));
    changeModelChecks("codex", ["m-c"], false);
    chooseFastMode("codex", "on");
    await service.settle();
    expect(service.bodies).toEqual([{ allowed: ["m-a", "m-b"], efforts: {} }, { fastMode: "on" }]);
    await service.settle();

    chooseFastMode("codex", "disabled");
    changeModelChecks("codex", ["m-b"], false);
    await service.settle();
    expect(service.bodies.slice(2)).toEqual([{ fastMode: "disabled" }, { allowed: ["m-a"], efforts: {} }]);
    await service.settle();

    expect(service.info()).toMatchObject({ allowedModels: ["m-a"], fastMode: "disabled" });
    expect(service.stats.peak).toBe(1);
    expect(pendingOf()).toBeUndefined();
  });

  it("在途期间对同一项改了几次：界面立刻显示最后的取值，只发最后一次", async () => {
    const service = start(harness());
    chooseFastMode("codex", "on");
    chooseFastMode("codex", "disabled");
    chooseFastMode("codex", "off");
    expect(fastNow()).toBe("off");

    await service.settle();
    expect(service.bodies).toEqual([{ fastMode: "on" }, { fastMode: "off" }]);
    expect(fastNow()).toBe("off");
    await service.settle();
    expect(service.info()).not.toHaveProperty("fastMode");
    expect(service.stats.peak).toBe(1);
  });

  it("模型这一侧的各项也各管各的：只改名单不带默认模型，改了默认模型才带；名单把默认模型排除在外时同一批里把它清掉", async () => {
    const service = start(harness({ allowedModels: ["m-a", "m-b", "m-c"], userDefaultModel: "m-c" }));
    changeModelChecks("codex", ["m-a"], false);
    expect(service.bodies[0]).toEqual({ allowed: ["m-b", "m-c"], efforts: {} });
    expect(service.bodies[0]).not.toHaveProperty("userDefaultModel");
    await service.settle();

    changeModelChecks("codex", ["m-c"], false);
    expect(service.bodies[1]).toEqual({ allowed: ["m-b"], efforts: {}, userDefaultModel: null });
    expect(defaultSelection(shownInfo(), pendingOf())).toBeNull();
    await service.settle();
    expect(service.info()).not.toHaveProperty("userDefaultModel");

    chooseDefaultModel("codex", "m-b");
    expect(service.bodies[2]).toEqual({ allowed: ["m-b"], efforts: {}, userDefaultModel: "m-b" });
    await service.settle();
  });

  it("失效的旧默认模型不随着别的编辑重发：不设限的名单上只改档位或 Fast，请求体里没有 userDefaultModel", async () => {
    const service = start(harness({ userDefaultModel: "gone" }));
    changeEffortCheck("codex", "m-c", "high", false);
    expect(service.bodies[0]).toEqual({ allowed: null, efforts: { "m-c": ["low"] } });
    await service.settle();

    chooseFastMode("codex", "on");
    expect(service.bodies[1]).toEqual({ fastMode: "on" });
    await service.settle();
    expect(service.info().userDefaultModel).toBe("gone");
  });
});

describe("保存队列：失败、设置损坏与读不出来", () => {
  it("在途的这一批失败：提示失败、界面回到服务端那份，不重发；之后排队的另一批照常发出，而且不带失败那批的字段", async () => {
    const service = start(harness({ allowedModels: ["m-a", "m-b", "m-c"] }));
    chooseFastMode("codex", "on"); // 在途，会失败
    changeModelChecks("codex", ["m-c"], false); // 排队
    expect(fastNow()).toBe("on");

    await service.fail();
    expect(store.get().toasts.at(-1)?.text).toContain(translate("zh", "harness.modelsSaveFailed"));
    expect(service.bodies).toEqual([{ fastMode: "on" }, { allowed: ["m-a", "m-b"], efforts: {} }]);
    // 失败的 Fast 没有被带到下一批里，也不再显示成已生效。
    expect(fastNow()).toBe("off");

    await service.settle();
    expect(service.info()).toMatchObject({ allowedModels: ["m-a", "m-b"] });
    expect(service.info()).not.toHaveProperty("fastMode");
    expect(pendingOf()).toBeUndefined();
  });

  it("只有一批且失败：界面回到服务端确认的值并提示，队列收队", async () => {
    const service = start(harness({ fastMode: "disabled" }));
    chooseFastMode("codex", "on");
    expect(fastNow()).toBe("on");
    await service.fail();
    expect(fastNow()).toBe("disabled");
    expect(pendingOf()).toBeUndefined();
    expect(service.bodies).toEqual([{ fastMode: "on" }]);
    expect(store.get().toasts).toHaveLength(1);
  });

  it("设置损坏（invalid_entry）时只改 Fast：请求体仍是单独的 { fastMode }，不会把“视为都没开放”的空名单落盘；之后重新勾选才是修复，且不带 Fast", async () => {
    const service = start(harness({ modelSettingsIssue: "invalid_entry" }));
    chooseFastMode("codex", "on");
    expect(service.bodies).toEqual([{ fastMode: "on" }]);
    expect(modelsEdited(pendingOf())).toBe(false);
    await service.settle();
    expect(shownInfo()).toMatchObject({ modelSettingsIssue: "invalid_entry", fastMode: "on" });

    changeModelChecks("codex", ["m-a"], true);
    expect(service.bodies[1]).toEqual({ allowed: ["m-a"], efforts: {} });
    expect(modelsEdited(pendingOf())).toBe(true);
    await service.settle();
    expect(shownInfo()).not.toHaveProperty("modelSettingsIssue");
    expect(shownInfo().fastMode).toBe("on");
  });

  it("设置文件读不出来（unreadable_file）时什么都不发：模型与 Fast 的编辑都被挡下，队列里也不留东西", () => {
    const service = start(harness({ modelSettingsIssue: "unreadable_file" }));
    chooseFastMode("codex", "on");
    changeModelChecks("codex", ["m-a"], false);
    saveModelSelection("codex", { allowed: null });
    expect(service.bodies).toEqual([]);
    expect(store.get().pendingModelSettings).toEqual({});
  });

  it("什么字段都没给的补丁不排队、不发请求", () => {
    const service = start(harness());
    saveModelSelection("codex", {});
    saveModelSelection("codex", { allowed: undefined, fastMode: undefined });
    expect(service.bodies).toEqual([]);
    expect(store.get().pendingModelSettings).toEqual({});
  });
});

describe("modelsEdited：只改了 Fast 不算改过模型", () => {
  it("名单、档位或默认模型被改过才算（null 是有意义的取值），只有 Fast 或什么都没有不算", () => {
    expect(modelsEdited(undefined)).toBe(false);
    expect(modelsEdited({})).toBe(false);
    expect(modelsEdited({ sent: { fastMode: "on" }, queued: { fastMode: "off" } })).toBe(false);
    expect(modelsEdited({ queued: { allowed: null } })).toBe(true);
    expect(modelsEdited({ sent: { efforts: {} } })).toBe(true);
    expect(modelsEdited({ queued: { userDefaultModel: null } })).toBe(true);
    expect(modelsEdited({ sent: { fastMode: "on" }, queued: { allowed: ["m-a"] } })).toBe(true);
  });
});
