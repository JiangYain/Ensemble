import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HarnessesResponse, ProfilesResponse, SetAllowedModelsResponse, StateSnapshot, StreamMessage } from "@shared/protocol";
import type { HarnessInfo, ModelInfo } from "@shared/types";
import type { RunningService } from "./service";
import { api, boot, closeServices, openStream, stopService, tempHome, type Api } from "./service.fixtures";
import { delegate } from "./service.http.fixtures";
import { ManualExecutor, until } from "./testing";

/**
 * Fast（更快的速度档）在服务这一层：
 * - 执行端的 Fast 策略经 `PUT /api/harnesses/:id/models` 的可选 `fastMode` 保存（可以只带它、不带名单），落盘、推给页面、重启后仍在；
 * - 角色经 `PUT /api/profiles/:name` 的可选 `fast` 布尔值保存（`false` 原样保留）；
 * - 委派请求里的 `fast` 布尔值（含 `false`）与角色里的 `fast` 原样交给 manager，不会被当成没给；
 * - 文件里写错的取值、同时发出的保存、手改过的 Codex 覆盖项，都不会让策略丢掉；保存 Fast 策略不碰任何 Codex 全局配置。
 * 设置存取本身的单元测试在 settings.fast.test.ts。全部用临时状态目录，从不碰真实的 settings.json 与真实的服务。
 */

afterEach(async () => {
  vi.unstubAllEnvs();
  await closeServices();
});

const putModels = (client: Api, harness: string, body: unknown) => client.put(`/api/harnesses/${harness}/models`, body);
const settingsOf = (home: string): Record<string, unknown> => JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as Record<string, unknown>;
const harnessIn = async (client: Api, id: string): Promise<HarnessInfo | undefined> =>
  (await client.json<HarnessesResponse>(await client.get("/api/harnesses"))).harnesses.find((harness) => harness.id === id);
const stateHarness = async (client: Api, id: string): Promise<HarnessInfo | undefined> =>
  (await client.json<StateSnapshot>(await client.get("/api/state"))).harnesses.find((harness) => harness.id === id);

describe("执行端的 Fast 策略（PUT /api/harnesses/:id/models）", () => {
  it("保存名单时带上 fastMode：回执、/api/harnesses 与 /api/state 里都有，落盘在执行端条目里，别的执行端不受影响", async () => {
    const home = tempHome();
    const client = api(await boot({ home }));

    const saved = await putModels(client, "pi", { allowed: null, fastMode: "on" });
    expect(saved.status).toBe(200);
    expect((await client.json<SetAllowedModelsResponse>(saved)).harness).toMatchObject({ id: "pi", fastMode: "on" });
    expect((await harnessIn(client, "pi"))?.fastMode).toBe("on");
    expect((await stateHarness(client, "pi"))?.fastMode).toBe("on");
    expect((await stateHarness(client, "cursor"))?.fastMode).toBeUndefined();
    expect(settingsOf(home)).toEqual({ version: 1, harnesses: { pi: { fastMode: "on" } } });
  });

  it("只带 fastMode 的补丁不动名单、档位与默认模型；旧版页面只发名单也不动策略；off 把它清掉", async () => {
    const home = tempHome();
    const client = api(await boot({ home }));
    await putModels(client, "pi", { allowed: ["fixture-fast", "fixture-deep"], efforts: { "fixture-deep": ["high"] }, userDefaultModel: "fixture-deep" });

    const patched = await putModels(client, "pi", { fastMode: "disabled" });
    expect(patched.status).toBe(200);
    expect((await client.json<SetAllowedModelsResponse>(patched)).harness).toMatchObject({
      allowedModels: ["fixture-fast", "fixture-deep"],
      allowedEfforts: { "fixture-deep": ["high"] },
      userDefaultModel: "fixture-deep",
      fastMode: "disabled",
    });

    // 旧版页面只会发名单：保存名单不会把策略写丢。
    const legacy = await client.json<SetAllowedModelsResponse>(await putModels(client, "pi", { allowed: ["fixture-deep"] }));
    expect(legacy.harness).toMatchObject({ allowedModels: ["fixture-deep"], fastMode: "disabled" });

    const cleared = await client.json<SetAllowedModelsResponse>(await putModels(client, "pi", { fastMode: "off" }));
    expect(cleared.harness).toMatchObject({ allowedModels: ["fixture-deep"], userDefaultModel: "fixture-deep" });
    expect(cleared.harness.fastMode).toBeUndefined();
    expect(settingsOf(home)).toEqual({
      version: 1,
      harnesses: { pi: { allowedModels: ["fixture-deep"], allowedEfforts: { "fixture-deep": ["high"] }, userDefaultModel: "fixture-deep" } },
    });
  });

  it("保存 off 且条目里没有别的东西：整条删掉，文件回到没有这项设置之前的样子", async () => {
    const home = tempHome();
    const client = api(await boot({ home }));
    await putModels(client, "pi", { fastMode: "on" });
    expect(settingsOf(home)).toEqual({ version: 1, harnesses: { pi: { fastMode: "on" } } });

    const cleared = await putModels(client, "pi", { fastMode: "off" });
    expect(cleared.status).toBe(200);
    expect(settingsOf(home)).toEqual({ version: 1, harnesses: {} });
    expect((await harnessIn(client, "pi"))?.fastMode).toBeUndefined();
  });

  it("改动立即推给打开着的页面：设成 on 与回到 off 各有一条 harness 消息", async () => {
    const service = await boot();
    const client = api(service);
    const stream = await openStream(service);
    try {
      await until(() => stream.frames.some((frame) => frame.message.type === "snapshot"));
      const piInfos = (): HarnessInfo[] => stream.frames.flatMap((frame) => (frame.message.type === "harness" && frame.message.info.id === "pi" ? [frame.message.info] : []));

      await putModels(client, "pi", { fastMode: "on" });
      await until(() => piInfos().some((info) => info.fastMode === "on"));
      const onAt = piInfos().findIndex((info) => info.fastMode === "on");

      // 之后再来的 harness 消息里，回到 off 的那一条没有 fastMode 这个字段。
      await putModels(client, "pi", { fastMode: "off" });
      await until(() => piInfos().slice(onAt + 1).some((info) => info.fastMode === undefined));
    } finally {
      stream.close();
    }
  });

  it("重启之后仍在", async () => {
    const home = tempHome();
    const first = await boot({ home });
    await putModels(api(first), "pi", { allowed: null, fastMode: "disabled" });
    await stopService(first);

    const second = await boot({ home });
    const client = api(second);
    expect((await stateHarness(client, "pi"))?.fastMode).toBe("disabled");
    expect((await harnessIn(client, "pi"))?.fastMode).toBe("disabled");
    expect((await stateHarness(client, "cursor"))?.fastMode).toBeUndefined();
  });

  it("请求体不合格一律 400，已存的设置原样不变：什么都没带、补丁里夹带了要按名单核对的字段、fastMode 不是三个取值之一", async () => {
    const home = tempHome();
    const client = api(await boot({ home }));
    await putModels(client, "pi", { allowed: ["fixture-fast"], fastMode: "on" });
    const before = readFileSync(join(home, "settings.json"), "utf8");

    const bad: unknown[] = [
      {},
      { efforts: { "fixture-fast": ["low"] } },
      { userDefaultModel: "fixture-fast" },
      { fastMode: "on", efforts: { "fixture-fast": ["low"] } },
      { fastMode: "on", userDefaultModel: "fixture-fast" },
      { fastMode: "on", userDefaultModel: null },
      { fastMode: "turbo" },
      { fastMode: "ON" },
      { fastMode: "" },
      { fastMode: true },
      { fastMode: null },
      { allowed: ["fixture-fast"], fastMode: 1 },
      { allowed: ["fixture-fast"], fastMode: "turbo" },
      { allowed: "fixture-fast", fastMode: "on" },
    ];
    for (const body of bad) {
      const response = await putModels(client, "pi", body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(readFileSync(join(home, "settings.json"), "utf8")).toBe(before);
    expect(await harnessIn(client, "pi")).toMatchObject({ allowedModels: ["fixture-fast"], fastMode: "on" });

    // 什么都没带时的提示说明了两条出路，而不是一句笼统的校验错误。
    const empty = await putModels(client, "pi", {});
    expect(await empty.json()).toMatchObject({ error: { code: "invalid_request", message: expect.stringContaining("fastMode on its own") } });
  });

  it("没有启用的执行端是 404，外来的 Origin 与没有令牌是 403：都不会写出设置文件", async () => {
    const home = tempHome();
    const service = await boot({ home });
    const client = api(service);

    expect((await putModels(client, "codex", { fastMode: "on" })).status).toBe(404);
    expect((await client.put("/api/harnesses/pi/models", { fastMode: "on" }, { origin: "http://evil.example.com" })).status).toBe(403);
    const anonymous = await fetch(`${service.url}/api/harnesses/pi/models`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ fastMode: "on" }) });
    expect(anonymous.status).toBe(403);

    expect(existsSync(join(home, "settings.json"))).toBe(false);
    expect((await harnessIn(client, "pi"))?.fastMode).toBeUndefined();
  });

  it("同时发出的保存互不覆盖：名单与 Fast 各存各的，最后两样都在", async () => {
    const home = tempHome();
    const client = api(await boot({ home }));
    const responses = await Promise.all([
      putModels(client, "pi", { allowed: ["fixture-fast", "fixture-deep"], efforts: { "fixture-deep": ["high"] } }),
      putModels(client, "pi", { fastMode: "on" }),
      putModels(client, "cursor", { fastMode: "disabled" }),
      putModels(client, "pi", { allowed: ["fixture-deep"] }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200]);

    // 请求到达的先后不定，名单取最后到的那份；不论谁先谁后，策略与档位都在。
    const harnesses = settingsOf(home)["harnesses"] as Record<string, Record<string, unknown>>;
    expect(harnesses["pi"]).toMatchObject({ fastMode: "on", allowedEfforts: { "fixture-deep": ["high"] } });
    expect(["fixture-fast,fixture-deep", "fixture-deep"]).toContain(String(harnesses["pi"]?.["allowedModels"]));
    expect(harnesses["cursor"]).toEqual({ fastMode: "disabled" });
  });
});

describe("文件里的 fastMode 写错了", () => {
  it("这个执行端标为 invalid_entry、委派被拒（422），别的执行端照常；只改 Fast 的补丁就地修好，其余设置原样", async () => {
    const home = tempHome();
    writeFileSync(join(home, "settings.json"), JSON.stringify({ version: 1, harnesses: { pi: { allowedModels: ["fixture-deep"], fastMode: "turbo" }, cursor: { fastMode: "on" } } }));
    const client = api(await boot({ home }));
    expect(await stateHarness(client, "pi")).toMatchObject({ modelSettingsIssue: "invalid_entry" });
    expect((await stateHarness(client, "cursor"))?.fastMode).toBe("on");

    const blocked = await delegate(client, "[fixture:quick]", { model: "fixture-deep" });
    expect(blocked.response.status).toBe(422);
    expect(blocked.body).toMatchObject({ error: { code: "model_settings_unavailable" } });

    const repaired = await putModels(client, "pi", { fastMode: "off" });
    expect(repaired.status).toBe(200);
    expect((await client.json<SetAllowedModelsResponse>(repaired)).harness).toMatchObject({ allowedModels: ["fixture-deep"] });
    expect(settingsOf(home)).toEqual({ version: 1, harnesses: { pi: { allowedModels: ["fixture-deep"] }, cursor: { fastMode: "on" } } });
    expect((await delegate(client, "[fixture:quick]", { model: "fixture-deep" })).response.status).toBe(201);
  });

  it("别处也坏了时只改 Fast 的补丁被拒绝（422），文件不动；重新保存名单（整条改写）之后回到默认，再改 Fast 就行", async () => {
    const home = tempHome();
    const raw = JSON.stringify({ version: 1, harnesses: { pi: { allowedModels: "broken", fastMode: "on" } } });
    writeFileSync(join(home, "settings.json"), raw);
    const client = api(await boot({ home }));

    const refused = await putModels(client, "pi", { fastMode: "off" });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: { code: "model_settings_unavailable", details: { harness: "pi" } } });
    expect(readFileSync(join(home, "settings.json"), "utf8")).toBe(raw);

    const rewritten = await putModels(client, "pi", { allowed: ["fixture-fast"] });
    expect(rewritten.status).toBe(200);
    expect(settingsOf(home)).toEqual({ version: 1, harnesses: { pi: { allowedModels: ["fixture-fast"] } } });
    expect((await putModels(client, "pi", { fastMode: "on" })).status).toBe(200);
    expect(await harnessIn(client, "pi")).toMatchObject({ allowedModels: ["fixture-fast"], fastMode: "on" });
  });

  it("整个设置文件读不了：Fast 的补丁与名单的保存同样拒绝（422），文件不动", async () => {
    const home = tempHome();
    writeFileSync(join(home, "settings.json"), "{not json");
    const client = api(await boot({ home }));

    for (const body of [{ fastMode: "on" }, { allowed: null, fastMode: "on" }, { allowed: ["fixture-fast"] }]) {
      const response = await putModels(client, "pi", body);
      expect(response.status, JSON.stringify(body)).toBe(422);
      expect(await response.json()).toMatchObject({ error: { code: "model_settings_unavailable" } });
    }
    expect(readFileSync(join(home, "settings.json"), "utf8")).toBe("{not json");
  });
});

describe("保存 Fast 策略不碰 Codex 的配置", () => {
  it("覆盖项取磁盘上最新的（用户手改过），全局 Codex 配置（CODEX_HOME 与用户主目录下的 .codex）一个字节都不动", async () => {
    // 把“用户主目录”与 CODEX_HOME 都指到临时目录，并各放一份哨兵配置：不论哪条路径被写，都会被发现。
    const fakeHome = tempHome("ensemble-fake-user-home-");
    const codexHome = tempHome("ensemble-fake-codex-home-");
    mkdirSync(join(fakeHome, ".codex"));
    const sentinel = 'model = "sentinel"\n[features]\nfast_mode = false\n';
    const sentinels = [join(codexHome, "config.toml"), join(fakeHome, ".codex", "config.toml")];
    for (const file of sentinels) writeFileSync(file, sentinel);
    vi.stubEnv("USERPROFILE", fakeHome);
    vi.stubEnv("HOME", fakeHome);
    vi.stubEnv("CODEX_HOME", codexHome);

    const home = tempHome();
    const file = join(home, "settings.json");
    writeFileSync(file, JSON.stringify({ version: 1, codexConfigOverrides: ["features.example=false"] }));
    const client = api(await boot({ home }));

    expect((await putModels(client, "pi", { allowed: null, fastMode: "on" })).status).toBe(200);
    // 用户在两次保存之间手改了覆盖项：后一次保存带回的是磁盘上最新的，不是服务启动时读到的旧值。
    writeFileSync(file, JSON.stringify({ ...settingsOf(home), codexConfigOverrides: ["features.example=true"] }));
    expect((await putModels(client, "pi", { fastMode: "disabled" })).status).toBe(200);
    expect(settingsOf(home)).toMatchObject({ codexConfigOverrides: ["features.example=true"], harnesses: { pi: { fastMode: "disabled" } } });

    for (const path of sentinels) expect(readFileSync(path, "utf8")).toBe(sentinel);
    expect(readdirSync(codexHome)).toEqual(["config.toml"]);
    expect(readdirSync(fakeHome)).toEqual([".codex"]);
    expect(readdirSync(join(fakeHome, ".codex"))).toEqual(["config.toml"]);
  });
});

describe("委派里的 fast 经 HTTP 入口交给 manager", () => {
  const models: ModelInfo[] = [{ id: "m-fast", label: "Fast", isDefault: true, supportsFast: true }];

  /** 一个 Codex 执行端（目录里的模型支持 Fast）；把 manager.delegate 包一层，记下每次收到的入参，再照常委派。 */
  async function bootCodex(): Promise<{ service: RunningService; client: Api; inputs: Array<Record<string, unknown>> }> {
    const service = await boot({ executors: [new ManualExecutor("codex", { models })] });
    const inputs: Array<Record<string, unknown>> = [];
    const original = service.manager.delegate.bind(service.manager);
    vi.spyOn(service.manager, "delegate").mockImplementation((input) => {
      inputs.push({ ...input });
      return original(input);
    });
    return { service, client: api(service), inputs };
  }

  /** 发一次委派；`requested` 是会话建立时解析并固定下来的 Fast 请求（Codex 一定是布尔值）。 */
  async function launch({ service, client }: { service: RunningService; client: Api }, body: Record<string, unknown>): Promise<{ status: number; requested: boolean | undefined }> {
    const response = await client.post("/api/sessions", { cwd: tmpdir(), ...body });
    const parsed = await client.json<{ sessionId?: string }>(response);
    return { status: response.status, requested: parsed.sessionId === undefined ? undefined : service.hub.state(parsed.sessionId)?.meta.requestedFast };
  }

  it("显式的 fast：true 与 false 都原样传到 manager（false 是明确要标准速度、不是没给），省略就没有这个键", async () => {
    const ctx = await bootCodex();
    expect((await launch(ctx, { harness: "codex", task: "fast on", fast: true })).status).toBe(201);
    expect((await launch(ctx, { harness: "codex", task: "fast off", fast: false })).status).toBe(201);
    expect((await launch(ctx, { harness: "codex", task: "fast unset" })).status).toBe(201);

    expect(ctx.inputs).toHaveLength(3);
    expect(ctx.inputs[0]).toHaveProperty("fast", true);
    expect(ctx.inputs[1]).toHaveProperty("fast", false);
    expect(ctx.inputs[2]).not.toHaveProperty("fast");
  });

  it("执行端策略是 on：不指定就用 Fast，显式的 false 压过策略（false 要是在入口丢了，会话会悄悄变成 Fast）", async () => {
    const ctx = await bootCodex();
    expect((await putModels(ctx.client, "codex", { fastMode: "on" })).status).toBe(200);

    expect((await launch(ctx, { harness: "codex", task: "follow the policy" })).requested).toBe(true);
    expect((await launch(ctx, { harness: "codex", task: "explicitly standard", fast: false })).requested).toBe(false);
    expect((await launch(ctx, { harness: "codex", task: "explicitly fast", fast: true })).requested).toBe(true);
  });

  it("执行端策略是 disabled：显式要 Fast 被拒绝（422 fast_disabled），不指定与显式的 false 照常按标准速度委派", async () => {
    const ctx = await bootCodex();
    expect((await putModels(ctx.client, "codex", { fastMode: "disabled" })).status).toBe(200);

    const refused = await ctx.client.post("/api/sessions", { harness: "codex", task: "wants fast", cwd: tmpdir(), fast: true });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: { code: "fast_disabled" } });
    expect(ctx.service.hub.allSummaries()).toHaveLength(0);

    expect((await launch(ctx, { harness: "codex", task: "unset" })).requested).toBe(false);
    expect((await launch(ctx, { harness: "codex", task: "explicitly standard", fast: false })).requested).toBe(false);
  });

  it("角色里的 fast 同样原样交给 manager：false 压过执行端策略，调用里显式写的压过角色，角色没写就跟策略", async () => {
    const ctx = await bootCodex();
    expect((await putModels(ctx.client, "codex", { fastMode: "on" })).status).toBe(200);
    expect((await ctx.client.put("/api/profiles/quiet", { harness: "codex", fast: false })).status).toBe(200);
    expect((await ctx.client.put("/api/profiles/plain", { harness: "codex" })).status).toBe(200);

    expect((await launch(ctx, { profile: "quiet", task: "role says standard" })).requested).toBe(false);
    expect((await launch(ctx, { profile: "quiet", task: "role says standard, call says fast", fast: true })).requested).toBe(true);
    expect((await launch(ctx, { profile: "plain", task: "role says nothing" })).requested).toBe(true);

    expect(ctx.inputs.map((input) => input["fast"])).toEqual([false, true, undefined]);
    expect(ctx.inputs[2]).not.toHaveProperty("fast");
  });

  it("fast 不是布尔值：整个请求 400，manager 不会被调用，也不会有会话被创建", async () => {
    const ctx = await bootCodex();
    for (const bad of ["true", "fast", 1, 0, null, []]) {
      const response = await launch(ctx, { harness: "codex", task: "x", fast: bad });
      expect(response.status, JSON.stringify(bad)).toBe(400);
    }
    expect(ctx.inputs).toHaveLength(0);
    expect(ctx.service.hub.allSummaries()).toHaveLength(0);
  });
});

describe("角色的 fast（PUT /api/profiles/:name）", () => {
  it("认布尔值：false 原样存、true 存、省略是沿用；整条改写时没带就删键，认不出的字段保留", async () => {
    const home = tempHome();
    writeFileSync(join(home, "settings.json"), JSON.stringify({ version: 1, harnesses: {}, profiles: { calm: { harness: "pi", fast: false, note: "keep me" } } }));
    const client = api(await boot({ home }));

    const added = await client.put("/api/profiles/quick", { harness: "pi", fast: true });
    expect(added.status).toBe(200);
    expect((await client.json<ProfilesResponse>(added)).profiles.entries).toEqual([
      { name: "calm", harness: "pi", fast: false },
      { name: "quick", harness: "pi", fast: true },
    ]);

    // 回到“沿用执行端设置”：整条改写时没带 fast，键被删掉，认不出的字段留着。
    await client.put("/api/profiles/calm", { harness: "pi" });
    expect(settingsOf(home)["profiles"]).toEqual({ calm: { harness: "pi", note: "keep me" }, quick: { harness: "pi", fast: true } });

    // false 是用户明确选的标准速度，原样写出，与没写不同。
    await client.put("/api/profiles/quick", { harness: "pi", fast: false });
    expect(settingsOf(home)["profiles"]).toEqual({ calm: { harness: "pi", note: "keep me" }, quick: { harness: "pi", fast: false } });
  });

  it("fast 不是布尔值：400，设置文件不变", async () => {
    const home = tempHome();
    const client = api(await boot({ home }));
    await client.put("/api/profiles/ok", { harness: "pi", fast: false });
    const before = readFileSync(join(home, "settings.json"), "utf8");

    for (const bad of ["yes", "true", 1, 0, null, []]) {
      const response = await client.put("/api/profiles/ok", { harness: "pi", fast: bad });
      expect(response.status, JSON.stringify(bad)).toBe(400);
    }
    expect(readFileSync(join(home, "settings.json"), "utf8")).toBe(before);
  });

  it("改动经 SSE 推给页面，重启之后仍在：fast: false 也在，不被当成没写", async () => {
    const home = tempHome();
    const first = await boot({ home });
    const stream = await openStream(first);
    try {
      await until(() => stream.frames.some((frame) => frame.message.type === "snapshot"));
      await api(first).put("/api/profiles/calm", { harness: "pi", fast: false });
      await until(() => stream.frames.some((frame) => frame.message.type === "profiles"));
      const pushed = stream.frames.map((frame) => frame.message).find((message): message is Extract<StreamMessage, { type: "profiles" }> => message.type === "profiles");
      expect(pushed?.profiles.entries).toEqual([{ name: "calm", harness: "pi", fast: false }]);
    } finally {
      stream.close();
    }
    await stopService(first);

    const second = await boot({ home });
    const state = await api(second).json<StateSnapshot>(await api(second).get("/api/state"));
    expect(state.profiles?.entries).toEqual([{ name: "calm", harness: "pi", fast: false }]);
  });
});
