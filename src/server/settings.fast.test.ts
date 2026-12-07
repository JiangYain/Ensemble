import { mkdtemp, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { FastMode } from "@shared/types";
import { silentLogger } from "./logger";
import { SettingsStore } from "./settings";

/**
 * Fast（更快的速度档）在设置层的承诺：
 * - 执行端的 Fast 策略（`fastMode`：`on` 默认用 Fast，`disabled` 不允许用，没写＝`off`）落在 settings.json 的执行端条目里，
 *   与名单、档位、默认模型各管各的：只改它不动别的，保存名单也不动它（旧版页面只发名单）；
 * - 保存 `off` 就是删键，条目里没有别的东西时整条也删掉，文件回到没有这项设置之前的样子；写成别的取值＝这条执行端设置无效，原值原样留着；
 * - 角色可以带 `fast` 布尔值：`false` 是用户明确选的标准速度、原样保留（与没写不同）；回到“沿用执行端设置”就是删键；
 * - 所有写入走同一条队列：保存别的设置、同时发出的保存、手改过的 Codex 覆盖项，都不会让策略丢掉或回到旧值。
 * HTTP 入口的对应测试在 service.fast.test.ts。这些测试从不碰真实的设置文件：每个用例一个临时目录。
 */

async function home(): Promise<{ dir: string; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), "ensemble-fast-settings-"));
  return { dir, file: join(dir, "settings.json") };
}

const readJson = async (file: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
const harnessesIn = async (file: string): Promise<Record<string, unknown>> => (await readJson(file))["harnesses"] as Record<string, unknown>;
const profilesIn = async (file: string): Promise<Record<string, unknown>> => (await readJson(file))["profiles"] as Record<string, unknown>;

async function seeded(contents: unknown): Promise<{ dir: string; file: string; store: SettingsStore }> {
  const { dir, file } = await home();
  await writeFile(file, typeof contents === "string" ? contents : JSON.stringify(contents));
  return { dir, file, store: await SettingsStore.open(file, silentLogger) };
}

describe("执行端的 Fast 策略", () => {
  it("没配置过就是 off：视图里没有 fastMode，保存名单也不会凭空写出这一项", async () => {
    const { file } = await home();
    const store = await SettingsStore.open(file, silentLogger);
    expect(store.modelSettings("codex")).toEqual({});

    await store.setAllowedModels("codex", ["a"]);
    expect(store.modelSettings("codex")).toEqual({ allowedModels: ["a"] });
    expect(await harnessesIn(file)).toEqual({ codex: { allowedModels: ["a"] } });
  });

  it("on 与 disabled 存在执行端条目里，重新打开（相当于服务重启）仍是同一份", async () => {
    const { file } = await home();
    const store = await SettingsStore.open(file, silentLogger);
    await store.setFastMode("codex", "on");
    await store.setFastMode("pi", "disabled");
    expect(store.modelSettings("codex")).toEqual({ fastMode: "on" });
    expect(store.modelSettings("pi")).toEqual({ fastMode: "disabled" });
    expect(await readJson(file)).toEqual({ version: 1, harnesses: { codex: { fastMode: "on" }, pi: { fastMode: "disabled" } } });

    const reopened = await SettingsStore.open(file, silentLogger);
    expect(reopened.modelSettings("codex")).toEqual({ fastMode: "on" });
    expect(reopened.modelSettings("pi")).toEqual({ fastMode: "disabled" });
    expect(reopened.modelSettings("cursor")).toEqual({});
  });

  it("保存 off 就是删键：名单、档位、默认模型与认不出的字段原样留着，条目里没有别的东西时整条也删掉", async () => {
    const { file, store } = await seeded({
      version: 1,
      harnesses: {
        codex: { allowedModels: ["a", "b"], allowedEfforts: { a: ["low"] }, userDefaultModel: "a", fastMode: "on", note: "keep me" },
        pi: { fastMode: "disabled" },
      },
    });
    await store.setFastMode("codex", "off");
    await store.setFastMode("pi", "off");

    expect(store.modelSettings("codex")).toEqual({ allowedModels: ["a", "b"], allowedEfforts: { a: ["low"] }, userDefaultModel: "a" });
    expect(store.modelSettings("pi")).toEqual({});
    expect(await readJson(file)).toEqual({
      version: 1,
      harnesses: { codex: { allowedModels: ["a", "b"], allowedEfforts: { a: ["low"] }, userDefaultModel: "a", note: "keep me" } },
    });
  });

  it("手写的 off 读进来就规整掉：视图里没有，下一次写盘时文件里也不再有", async () => {
    const { file, store } = await seeded({ version: 1, harnesses: { cursor: { allowedModels: ["a"], fastMode: "off" }, codex: { fastMode: "on" } } });
    expect(store.modelSettings("cursor")).toEqual({ allowedModels: ["a"] });

    await store.setAllowedModels("pi", ["x"]);
    expect(await harnessesIn(file)).toEqual({ cursor: { allowedModels: ["a"] }, codex: { fastMode: "on" }, pi: { allowedModels: ["x"] } });
  });

  it("没有变化时不写盘也不通知：没配置过时保存 off、重复保存同一个值", async () => {
    const { dir, file } = await home();
    const store = await SettingsStore.open(file, silentLogger);
    const changed = vi.fn();
    store.onChange(changed);

    await store.setFastMode("codex", "off");
    expect(await readdir(dir)).toEqual([]);
    expect(changed).not.toHaveBeenCalled();

    await store.setFastMode("codex", "on");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith("codex");
    const before = await readFile(file, "utf8");
    await store.setFastMode("codex", "on");
    await store.setAllowedModels("codex", null, undefined, undefined, "on");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await readFile(file, "utf8")).toBe(before);
  });

  it.each([
    [{ fastMode: "off", future: 1 }, { codex: { future: 1 } }],
    [{ fastMode: "off" }, {}],
    [{}, {}],
  ])("显式保存默认策略清理已有磁盘条目 %j，并保留其它字段", async (entry, expected) => {
    const { file, store } = await seeded({ version: 1, harnesses: { codex: entry } });
    const changed = vi.fn();
    store.onChange(changed);
    await store.setFastMode("codex", "off");
    expect(await harnessesIn(file)).toEqual(expected);
    expect(changed).not.toHaveBeenCalled();
  });

  it("落盘成功之后才通知，监听器读到的已经是新的设置", async () => {
    const { file } = await home();
    const store = await SettingsStore.open(file, silentLogger);
    const seen: unknown[] = [];
    store.onChange((harness) => seen.push(store.modelSettings(harness)));

    await store.setFastMode("codex", "disabled");
    await store.setFastMode("codex", "off");
    expect(seen).toEqual([{ fastMode: "disabled" }, {}]);
  });

  it.each<unknown>(["turbo", "ON", " on", "", true, null, 1])("保存取值 %j：拒绝为 invalid_request，什么也没有写，也没有通知", async (bad) => {
    const { dir, file } = await home();
    const store = await SettingsStore.open(file, silentLogger);
    const changed = vi.fn();
    store.onChange(changed);

    await expect(store.setFastMode("codex", bad as FastMode)).rejects.toMatchObject({ code: "invalid_request" });
    await expect(store.setAllowedModels("codex", ["a"], undefined, undefined, bad as FastMode)).rejects.toMatchObject({ code: "invalid_request" });
    expect(store.modelSettings("codex")).toEqual({});
    expect(changed).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  });

  it("只改 Fast 的补丁不能缺取值：fastMode 是 undefined 同样拒绝，已存的设置不变", async () => {
    const { file, store } = await seeded({ version: 1, harnesses: { codex: { allowedModels: ["a"], fastMode: "on" } } });
    const before = await readFile(file, "utf8");
    await expect(store.setFastMode("codex", undefined as unknown as FastMode)).rejects.toMatchObject({ code: "invalid_request" });
    expect(await readFile(file, "utf8")).toBe(before);
    expect(store.modelSettings("codex")).toEqual({ allowedModels: ["a"], fastMode: "on" });
  });

  describe("与名单、档位、默认模型的关系", () => {
    it("保存名单、档位、默认模型都不动 Fast 策略（旧版页面只发名单）", async () => {
      const { file } = await home();
      const store = await SettingsStore.open(file, silentLogger);
      await store.setFastMode("codex", "on");

      await store.setAllowedModels("codex", ["a", "b"]);
      expect(store.modelSettings("codex")).toEqual({ allowedModels: ["a", "b"], fastMode: "on" });
      await store.setAllowedModels("codex", ["a"], { a: ["low"] }, "a");
      expect(store.modelSettings("codex")).toEqual({ allowedModels: ["a"], allowedEfforts: { a: ["low"] }, userDefaultModel: "a", fastMode: "on" });
      // 去掉名单限制，档位与默认模型照旧保留，策略也在。
      await store.setAllowedModels("codex", null);
      expect(store.modelSettings("codex")).toEqual({ allowedEfforts: { a: ["low"] }, userDefaultModel: "a", fastMode: "on" });
      // 清空档位与默认模型：只剩策略。
      await store.setAllowedModels("codex", null, {}, null);
      expect(store.modelSettings("codex")).toEqual({ fastMode: "on" });
      expect(await readJson(file)).toEqual({ version: 1, harnesses: { codex: { fastMode: "on" } } });
    });

    it("名单与策略一起保存：一次写入、通知一次；带 off 就在同一次写入里清掉", async () => {
      const { file } = await home();
      const store = await SettingsStore.open(file, silentLogger);
      const changed = vi.fn();
      store.onChange(changed);

      await store.setAllowedModels("codex", ["a"], undefined, undefined, "on");
      expect(changed).toHaveBeenCalledTimes(1);
      expect(await readJson(file)).toEqual({ version: 1, harnesses: { codex: { allowedModels: ["a"], fastMode: "on" } } });

      await store.setAllowedModels("codex", ["a", "b"], undefined, undefined, "off");
      expect(changed).toHaveBeenCalledTimes(2);
      expect(await readJson(file)).toEqual({ version: 1, harnesses: { codex: { allowedModels: ["a", "b"] } } });
    });

    it("只改 Fast 不动名单：空名单仍是“一个都不开放”，没有名单记录仍是“不设限”", async () => {
      const { file } = await home();
      const store = await SettingsStore.open(file, silentLogger);
      await store.setAllowedModels("codex", []);
      await store.setFastMode("codex", "on");
      await store.setFastMode("pi", "on");
      expect(store.modelSettings("codex")).toEqual({ allowedModels: [], fastMode: "on" });
      expect(store.modelSettings("pi")).toEqual({ fastMode: "on" });

      await store.setFastMode("codex", "off");
      expect(store.modelSettings("codex")).toEqual({ allowedModels: [] });
      expect(await harnessesIn(file)).toEqual({ codex: { allowedModels: [] }, pi: { fastMode: "on" } });
    });

    it("只改 Fast 时已存的默认模型不归这次管：哪怕它已不在名单里（手改文件造成的）也不被悄悄清掉", async () => {
      const { file, store } = await seeded({ version: 1, harnesses: { codex: { allowedModels: ["a"], userDefaultModel: "retired" } } });
      await store.setFastMode("codex", "on");
      expect(store.modelSettings("codex")).toEqual({ allowedModels: ["a"], userDefaultModel: "retired", fastMode: "on" });
      expect(await harnessesIn(file)).toEqual({ codex: { allowedModels: ["a"], userDefaultModel: "retired", fastMode: "on" } });
    });

    it("新名单把默认模型排除在外时只清默认，Fast 策略照旧", async () => {
      const { file } = await home();
      const store = await SettingsStore.open(file, silentLogger);
      await store.setAllowedModels("codex", ["a", "b"], undefined, "b", "on");
      await store.setAllowedModels("codex", ["a"]);
      expect(store.modelSettings("codex")).toEqual({ allowedModels: ["a"], fastMode: "on" });
    });
  });

  describe("别的设置与并发", () => {
    it("保存别的设置（角色、并发上限、留存、认不出的顶层键）不动 Fast 策略，反过来保存 Fast 也不动它们", async () => {
      const { file, store } = await seeded({
        version: 1,
        harnesses: { codex: { fastMode: "on", note: "keep" } },
        profiles: { verify: { harness: "codex", fast: false } },
        maxConcurrentRuns: 3,
        retention: { keepDays: 7, keepCount: null },
        futureThing: { a: 1 },
      });
      await store.setProfile("scout", { harness: "pi" }, { create: true });
      await store.setConcurrency(5);
      await store.setRetention({ keepDays: 30, keepCount: 10 });
      expect((await harnessesIn(file))["codex"]).toEqual({ fastMode: "on", note: "keep" });

      await store.setFastMode("codex", "disabled");
      expect(await readJson(file)).toEqual({
        version: 1,
        harnesses: { codex: { fastMode: "disabled", note: "keep" } },
        profiles: { verify: { harness: "codex", fast: false }, scout: { harness: "pi" } },
        maxConcurrentRuns: 5,
        retention: { keepDays: 30, keepCount: 10 },
        futureThing: { a: 1 },
      });
    });

    it("Codex 覆盖项允许手改：保存 Fast 时带回磁盘上最新的，不会改回旧值；写得不合格的也原样留着", async () => {
      const { file, store } = await seeded({ version: 1, codexConfigOverrides: ["features.example=false"] });
      await writeFile(file, JSON.stringify({ version: 1, codexConfigOverrides: ["features.example=true"] }));
      await store.setFastMode("codex", "on");
      expect(await readJson(file)).toEqual({ version: 1, harnesses: { codex: { fastMode: "on" } }, codexConfigOverrides: ["features.example=true"] });
      expect(await store.codexConfigOverrides()).toEqual(["features.example=true"]);

      // 手改成不合格的值：启动 Codex 时按“没有覆盖项”处理，但保存 Fast 不会擦掉或改写它。
      await writeFile(file, JSON.stringify({ version: 1, codexConfigOverrides: ["--not-a-config"] }));
      await store.setFastMode("codex", "disabled");
      expect((await readJson(file))["codexConfigOverrides"]).toEqual(["--not-a-config"]);
      expect(await store.codexConfigOverrides()).toEqual([]);
    });

    it("同时发出的保存各自轮到时才读基线：名单与 Fast 谁先谁后，最后两样都在", async () => {
      const expected = {
        codex: { allowedModels: ["a", "c"], allowedEfforts: { a: ["low"] }, userDefaultModel: "a", fastMode: "on" },
        pi: { allowedModels: ["b"], fastMode: "disabled" },
      };

      const forward = await home();
      const first = await SettingsStore.open(forward.file, silentLogger);
      await Promise.all([
        first.setAllowedModels("codex", ["a"], { a: ["low"] }, "a"),
        first.setFastMode("codex", "on"),
        first.setAllowedModels("pi", ["b"]),
        first.setFastMode("pi", "disabled"),
        first.setAllowedModels("codex", ["a", "c"]),
      ]);
      expect(await harnessesIn(forward.file)).toEqual(expected);
      expect(await readdir(forward.dir)).toEqual(["settings.json"]);

      const backward = await home();
      const second = await SettingsStore.open(backward.file, silentLogger);
      await Promise.all([
        second.setFastMode("codex", "on"),
        second.setAllowedModels("codex", ["a"], { a: ["low"] }, "a"),
        second.setFastMode("pi", "disabled"),
        second.setAllowedModels("pi", ["b"]),
        second.setAllowedModels("codex", ["a", "c"]),
      ]);
      expect(await harnessesIn(backward.file)).toEqual(expected);
      expect(await readdir(backward.dir)).toEqual(["settings.json"]);
    });

    it("写盘失败就抛出：策略在内存里不变，也不通知，下一次保存不受影响", async () => {
      const { dir } = await home();
      // 上级路径是一个普通文件，建目录与写文件都会失败。
      const blocker = join(dir, "blocker");
      const store = await SettingsStore.open(join(blocker, "settings.json"), silentLogger);
      await writeFile(blocker, "x");
      const changed = vi.fn();
      store.onChange(changed);

      await expect(store.setFastMode("codex", "on")).rejects.toThrow(/Could not save settings/);
      expect(store.modelSettings("codex")).toEqual({});
      expect(changed).not.toHaveBeenCalled();

      await unlink(blocker);
      await store.setFastMode("codex", "on");
      expect(store.modelSettings("codex")).toEqual({ fastMode: "on" });
      expect(changed).toHaveBeenCalledTimes(1);
    });
  });
});

describe("文件里写错的 fastMode", () => {
  const BAD: unknown[] = ["fast", "ON", " on", "", true, false, 0, 1, null, ["on"], {}];

  it.each(BAD.map((value): [unknown] => [value]))("取值 %j：这条执行端设置无效、原样留着，别的执行端不受影响，保存别的设置时不被改写", async (bad) => {
    const raw = { allowedModels: ["a"], fastMode: bad, note: "keep" };
    const { file, store } = await seeded({ version: 1, harnesses: { codex: raw, pi: { fastMode: "on" } } });
    expect(store.modelSettings("codex")).toEqual({ modelSettingsIssue: "invalid_entry" });
    expect(store.modelSettings("pi")).toEqual({ fastMode: "on" });

    await store.setAllowedModels("cursor", ["x"]);
    expect((await harnessesIn(file))["codex"]).toEqual(raw);
  });

  // 损坏的条目里，旧的名单、档位、默认模型与策略都不可信，不能当作“不改动”留下，否则永远修不好。
  const DAMAGED: Array<[string, Record<string, unknown>]> = [
    ["fastMode 写错了", { allowedModels: ["a"], fastMode: "turbo", note: "keep" }],
    ["名单写错了（fastMode 本身合格）", { allowedModels: "broken", fastMode: "on", note: "keep" }],
  ];

  it.each(DAMAGED)("%s：保存名单整条改写，作废的旧值（含策略）不带过来，回到默认，认不出的字段留着", async (_name, entry) => {
    const { file, store } = await seeded({ version: 1, harnesses: { codex: entry, pi: { fastMode: "on" } } });
    expect(store.modelSettings("codex")).toEqual({ modelSettingsIssue: "invalid_entry" });

    await store.setAllowedModels("codex", ["a", "b"]);
    expect(store.modelSettings("codex")).toEqual({ allowedModels: ["a", "b"] });
    expect(await harnessesIn(file)).toEqual({ codex: { allowedModels: ["a", "b"], note: "keep" }, pi: { fastMode: "on" } });
  });

  it("保存名单时带上新的 fastMode：损坏的条目一并修好，新的取值生效", async () => {
    const { file, store } = await seeded({ version: 1, harnesses: { codex: { fastMode: "turbo" } } });
    await store.setAllowedModels("codex", null, undefined, undefined, "disabled");
    expect(store.modelSettings("codex")).toEqual({ fastMode: "disabled" });
    expect(await harnessesIn(file)).toEqual({ codex: { fastMode: "disabled" } });
  });

  it("只改 Fast：损坏只出在 fastMode 上时就地修好，其余原样；可以改成 on / disabled，也可以回到 off", async () => {
    const rest = { allowedModels: ["a"], allowedEfforts: { a: ["low"] }, userDefaultModel: "a" };
    const cases: Array<[FastMode, Record<string, unknown>]> = [
      ["on", { ...rest, fastMode: "on" }],
      ["disabled", { ...rest, fastMode: "disabled" }],
      ["off", rest],
    ];
    for (const [target, expected] of cases) {
      const { file, store } = await seeded({ version: 1, harnesses: { codex: { ...rest, fastMode: "turbo", note: "keep" } } });
      await store.setFastMode("codex", target);
      expect(store.modelSettings("codex"), target).toEqual(expected);
      expect(await harnessesIn(file), target).toEqual({ codex: { ...expected, note: "keep" } });
    }
  });

  it("只改 Fast：别处也坏了、或条目根本不是对象时拒绝并说明怎么修，文件一个字节都不动；整条改写之后就能再改", async () => {
    const { file, store } = await seeded({ version: 1, harnesses: { codex: { allowedModels: "broken", fastMode: "on" }, pi: "nonsense" } });
    const before = await readFile(file, "utf8");

    await expect(store.setFastMode("codex", "off")).rejects.toMatchObject({
      code: "model_settings_unavailable",
      details: { harness: "codex" },
      message: expect.stringContaining("Save its model list"),
    });
    await expect(store.setFastMode("pi", "on")).rejects.toMatchObject({ code: "model_settings_unavailable", details: { harness: "pi" } });
    expect(await readFile(file, "utf8")).toBe(before);
    expect(store.modelSettings("codex")).toEqual({ modelSettingsIssue: "invalid_entry" });

    await store.setAllowedModels("codex", ["a"]);
    await store.setFastMode("codex", "on");
    expect(store.modelSettings("codex")).toEqual({ allowedModels: ["a"], fastMode: "on" });
  });

  it("整个设置文件读不了：Fast 的保存与名单的保存同样拒绝，文件不动", async () => {
    const { file, store } = await seeded("{not json");
    expect(store.modelSettings("codex")).toEqual({ modelSettingsIssue: "unreadable_file" });

    const refusal = { code: "model_settings_unavailable", message: expect.stringContaining("could not read settings.json") };
    await expect(store.setFastMode("codex", "on")).rejects.toMatchObject(refusal);
    await expect(store.setAllowedModels("codex", ["a"])).rejects.toMatchObject(refusal);
    expect(await readFile(file, "utf8")).toBe("{not json");
  });
});

describe("角色的 fast", () => {
  it("布尔值原样读出：false 是用户明确选的标准速度、与没写不同；别的取值整条无效", async () => {
    const { store } = await seeded({
      version: 1,
      profiles: {
        yes: { harness: "codex", fast: true },
        no: { harness: "codex", fast: false },
        none: { harness: "codex" },
        word: { harness: "codex", fast: "yes" },
        one: { harness: "codex", fast: 1 },
        zero: { harness: "codex", fast: 0 },
        nil: { harness: "codex", fast: null },
        list: { harness: "codex", fast: [] },
      },
    });
    expect(store.profilesView().entries).toEqual([
      { name: "yes", harness: "codex", fast: true },
      { name: "no", harness: "codex", fast: false },
      { name: "none", harness: "codex" },
      { name: "word", invalid: "entry" },
      { name: "one", invalid: "entry" },
      { name: "zero", invalid: "entry" },
      { name: "nil", invalid: "entry" },
      { name: "list", invalid: "entry" },
    ]);
  });

  it("保存时 false 原样写、true 写、没给就没有这个键；重新打开仍是同一份", async () => {
    const { file } = await home();
    const store = await SettingsStore.open(file, silentLogger);
    await store.setProfile("quiet", { harness: "codex", fast: false }, { create: true });
    await store.setProfile("quick", { harness: "codex", fast: true }, { create: true });
    await store.setProfile("plain", { harness: "codex" }, { create: true });

    expect(await profilesIn(file)).toEqual({ quiet: { harness: "codex", fast: false }, quick: { harness: "codex", fast: true }, plain: { harness: "codex" } });
    expect(store.profilesView().entries).toEqual([
      { name: "quiet", harness: "codex", fast: false },
      { name: "quick", harness: "codex", fast: true },
      { name: "plain", harness: "codex" },
    ]);
    expect((await SettingsStore.open(file, silentLogger)).profilesView()).toEqual(store.profilesView());
  });

  it("整条改写时没给 fast＝回到沿用执行端的设置，删掉这个键；认不出的字段原样保留", async () => {
    const { file, store } = await seeded({ version: 1, profiles: { verify: { harness: "codex", model: "m", fast: false, note: "keep me" } } });
    await store.setProfile("verify", { harness: "codex", model: "m" });
    expect(store.profilesView().entries).toEqual([{ name: "verify", harness: "codex", model: "m" }]);
    expect(await profilesIn(file)).toEqual({ verify: { harness: "codex", model: "m", note: "keep me" } });
  });

  it("只改 fast 也是改动：写盘并通知一次；取值没变就不写盘不通知", async () => {
    const { file } = await home();
    const store = await SettingsStore.open(file, silentLogger);
    await store.setProfile("r", { harness: "codex" }, { create: true });
    const changed = vi.fn();
    store.onProfilesChange(changed);

    await store.setProfile("r", { harness: "codex", fast: false });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await profilesIn(file)).toEqual({ r: { harness: "codex", fast: false } });

    const before = await readFile(file, "utf8");
    await store.setProfile("r", { harness: "codex", fast: false });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await readFile(file, "utf8")).toBe(before);

    await store.setProfile("r", { harness: "codex", fast: true });
    expect(changed).toHaveBeenCalledTimes(2);
    await store.setProfile("r", { harness: "codex" });
    expect(changed).toHaveBeenCalledTimes(3);
    expect(await profilesIn(file)).toEqual({ r: { harness: "codex" } });
  });

  it("改名带着 fast 走，保存别的角色或执行端设置时也不丢", async () => {
    const { file, store } = await seeded({ version: 1, profiles: { quiet: { harness: "codex", fast: false }, quick: { harness: "codex", fast: true } } });
    await store.renameProfile("quiet", "calm");
    await store.setAllowedModels("codex", ["a"]);
    await store.setProfile("other", { harness: "pi" }, { create: true });
    expect(await profilesIn(file)).toEqual({ calm: { harness: "codex", fast: false }, quick: { harness: "codex", fast: true }, other: { harness: "pi" } });
  });

  it("fast 不是布尔值：拒绝为 invalid_request，什么也没有写", async () => {
    const { dir, file } = await home();
    const store = await SettingsStore.open(file, silentLogger);
    // 畸形输入真实地来自 JSON（HTTP 请求体），类型系统管不到：先放进 unknown，再断言成 boolean 交给运行时校验，不用 `as boolean` 直接硬转。
    const bad: unknown[] = ["yes", "true", 1, 0, null, []];
    for (const value of bad) {
      await expect(store.setProfile("r", { harness: "codex", fast: value as boolean })).rejects.toMatchObject({ code: "invalid_request" });
    }
    expect(store.profilesView().entries).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });

  it("文件里 fast 写错了：这条角色标为无效、保存别的设置时原样写回；整条改写后修好，旧的坏值不带过来", async () => {
    const raw = { harness: "codex", fast: "yes", note: "keep" };
    const { file, store } = await seeded({ version: 1, profiles: { r: raw } });
    expect(store.profilesView().entries).toEqual([{ name: "r", invalid: "entry" }]);

    await store.setAllowedModels("pi", ["a"]);
    expect(await profilesIn(file)).toEqual({ r: raw });

    await store.setProfile("r", { harness: "codex", fast: true });
    expect(await profilesIn(file)).toEqual({ r: { harness: "codex", fast: true } });
    expect(store.profilesView().entries).toEqual([{ name: "r", harness: "codex", fast: true }]);
  });
});
