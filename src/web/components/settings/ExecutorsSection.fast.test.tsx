import { readFileSync } from "node:fs";
import { act } from "react";
import { describe, expect, it } from "vitest";
import type { ModelInfo } from "@shared/types";
import { ApiError } from "../../lib/api";
import { setLang, store } from "../../lib/app";
import { MODELS, harness, installRig } from "./executors.rig";

/** Beta 与 Gamma 支持 Fast，Alpha 不支持：这个执行端有 Fast 可设。 */
const FAST_MODELS: ModelInfo[] = MODELS.map((model) => (model.id === "m-a" ? model : { ...model, supportsFast: true }));

describe("设置 · 执行端：Fast 策略", () => {
  const { pending, calls, effortCalls, defaultCalls, fastCalls, stats, show, marks, tick, chips, rowOf, pickOf, expand, levelInput, settle, elsewhere, fastGroup, fastLabel, fastPick } = installRig();

  const titles = (): (string | null)[] => [...document.body.querySelectorAll(".hcard .section-title")].map((node) => node.textContent);
  const radios = (): HTMLButtonElement[] => [...(fastGroup()?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
  const notes = (): string => document.body.querySelector(".fast-notes")?.textContent ?? "";
  /** 模型区里那条说明设置损坏的提示。 */
  const issueNote = (): string | undefined => document.body.querySelector(".field-note")?.textContent ?? undefined;

  describe("什么时候出现", () => {
    it("只有 Fast 可设的执行端才有这一分区：目录里有模型支持，或服务端已记着一份策略；都没有时不出现", () => {
      show(harness());
      expect(fastGroup()).toBeNull();
      expect(titles()).toEqual(["允许主 Agent 选用的模型", "访问权限与约束"]);

      show(harness({ models: FAST_MODELS }));
      expect(fastGroup()).not.toBeNull();
      expect(titles()).toEqual(["允许主 Agent 选用的模型", "Fast", "访问权限与约束"]);
      expect(fastLabel()).toBe("默认关闭");
      expect(notes()).not.toContain("暂时不会生效");
    });

    it("目录暂时没有标出支持 Fast 的模型、但服务端已记着一份策略：仍然看得见、改得回，并说明现在不会生效", () => {
      show(harness({ fastMode: "disabled" }));
      expect(fastLabel()).toBe("禁止开启");
      expect(notes()).toContain("一律用标准速度");
      expect(notes()).toContain("暂时不会生效");
    });

    it("设置文件读不出来时保存不了，这一分区不出现（模型区已经说明了原因）", () => {
      show(harness({ models: FAST_MODELS, modelSettingsIssue: "unreadable_file" }));
      expect(fastGroup()).toBeNull();
      expect(titles()).toEqual(["允许主 Agent 选用的模型", "访问权限与约束"]);
    });
  });

  describe("控件", () => {
    it("单选组：有可读的名字与说明，选中的一格是 aria-checked、Tab 只停在它上面；结构与设置窗口里别的分段控件相同，没有保存按钮", () => {
      show(harness({ models: FAST_MODELS }));
      const group = fastGroup()!;
      expect(group.getAttribute("role")).toBe("radiogroup");
      expect(group.classList.contains("segmented")).toBe(true);
      expect(group.classList.contains("setting-control")).toBe(true);
      expect(group.firstElementChild?.classList.contains("segmented-mark")).toBe(true);
      expect(group.getAttribute("aria-label")).toBe("Codex 的 Fast 策略");
      expect(document.getElementById(group.getAttribute("aria-describedby")!)?.textContent).toContain("默认用标准速度");
      expect(radios().map((radio) => radio.textContent)).toEqual(["默认关闭", "默认开启", "禁止开启"]);
      expect(radios().map((radio) => radio.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
      expect(radios().map((radio) => radio.tabIndex)).toEqual([0, -1, -1]);
      expect(group.querySelectorAll("button")).toHaveLength(3);
    });

    it("方向键移动焦点并选中（首尾相接），Home / End 到两端；选中的一格始终是 Tab 的落点", async () => {
      show(harness({ models: FAST_MODELS }));
      const press = (key: string): void => {
        act(() => {
          const current = document.activeElement instanceof HTMLButtonElement && radios().includes(document.activeElement) ? document.activeElement : radios()[0]!;
          current.focus();
          current.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        });
      };

      press("ArrowRight");
      expect(fastCalls).toEqual(["on"]);
      expect(fastLabel()).toBe("默认开启");
      expect(document.activeElement).toBe(radios()[1]);
      expect(radios().map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
      await settle();

      press("End");
      expect(fastCalls).toEqual(["on", "disabled"]);
      expect(document.activeElement).toBe(radios()[2]);
      await settle();

      press("ArrowRight");
      expect(fastCalls).toEqual(["on", "disabled", "off"]);
      expect(fastLabel()).toBe("默认关闭");
      expect(document.activeElement).toBe(radios()[0]);
      await settle();
      expect(store.get().harnesses[0]).not.toHaveProperty("fastMode");
    });

    it("英文界面：同一结构，名字与三格都是英文", () => {
      show(harness({ models: FAST_MODELS }));
      act(() => setLang("en"));
      expect(fastGroup()?.getAttribute("aria-label")).toBe("Fast policy for Codex");
      expect(radios().map((radio) => radio.textContent)).toEqual(["Default off", "Default on", "Disabled"]);
      expect(titles()).toContain("Fast");
    });

    it("执行端自己报告支持 Fast 的模型，行里有一枚浅灰的 Fast 标，不支持的没有；执行端给了说明就原样放进提示", () => {
      show(
        harness({
          models: [MODELS[0]!, { id: "m-b", label: "Beta", supportsFast: true, fastDescription: "About 1.5x faster, at a higher usage rate." }, { id: "m-c", label: "Gamma", supportsFast: false }],
        }),
      );
      expect(chips()).toEqual(["Alpha:默认", "Beta:Fast"]);
      expect(rowOf("Beta").querySelector(".chip")?.getAttribute("data-tip")).toBe("这个模型支持 Fast\nAbout 1.5x faster, at a higher usage rate.");

      show(harness({ models: FAST_MODELS }));
      expect(rowOf("Beta").querySelector(".chip")?.getAttribute("data-tip")).toBe("这个模型支持 Fast");
    });
  });

  describe("保存", () => {
    it("选一格就保存：请求体只有 fastMode，没有名单、档位与默认模型；界面立刻显示选择，回执到了仍停在它上面，说明跟着变；点已选中的一格不发请求", async () => {
      show(harness({ models: FAST_MODELS, allowedModels: ["m-a", "m-b"], allowedEfforts: { "m-c": ["low"] }, userDefaultModel: "m-b" }));
      fastPick("禁止开启");
      expect(calls).toEqual([undefined]);
      expect(effortCalls).toEqual([undefined]);
      expect(defaultCalls).toEqual([undefined]);
      expect(fastCalls).toEqual(["disabled"]);
      expect(fastLabel()).toBe("禁止开启");
      expect(notes()).toContain("一律用标准速度");

      await settle();
      expect(fastLabel()).toBe("禁止开启");
      expect(store.get().harnesses[0]).toMatchObject({ fastMode: "disabled", allowedModels: ["m-a", "m-b"], allowedEfforts: { "m-c": ["low"] }, userDefaultModel: "m-b" });
      expect(marks()).toEqual(["Alpha:on", "Beta:on", "Gamma:off"]);

      fastPick("禁止开启");
      expect(fastCalls).toHaveLength(1);

      fastPick("默认关闭");
      expect(fastCalls).toEqual(["disabled", "off"]);
      await settle();
      expect(fastLabel()).toBe("默认关闭");
      expect(store.get().harnesses[0]).not.toHaveProperty("fastMode");
    });

    it("与模型编辑共用一条队列：在途的模型编辑之后点 Fast，下一个请求是单独的 fastMode，同一时刻只有一个在途", async () => {
      show(harness({ models: FAST_MODELS, allowedModels: ["m-a", "m-b"] }));
      tick("Gamma");
      fastPick("默认开启");
      // 排队中也立刻显示用户的选择。
      expect(fastLabel()).toBe("默认开启");
      expect(calls).toEqual([["m-a", "m-b", "m-c"]]);
      expect(fastCalls).toEqual([undefined]);

      await settle();
      expect(calls).toEqual([["m-a", "m-b", "m-c"], undefined]);
      expect(fastCalls).toEqual([undefined, "on"]);
      expect(stats.peak).toBe(1);
      expect(fastLabel()).toBe("默认开启");
      expect(store.get().harnesses[0]).toMatchObject({ allowedModels: ["m-a", "m-b", "m-c"], fastMode: "on" });
      expect(store.get().pendingModelSettings).toEqual({});
    });

    it("名单不设限（allowed 是 null）时，在途请求之后同时改的档位与 Fast 一起发出：下一个请求带着新的档位，名单仍是 null，而不是单独的 fastMode", async () => {
      show(harness({ models: FAST_MODELS }));
      // 请求 1：指定默认模型。名单不设限，所以名单是 null、没有任何档位记录。
      act(() => pickOf("Beta")!.click());
      expect(calls).toEqual([null]);
      expect(defaultCalls).toEqual(["m-b"]);
      expect(fastCalls).toEqual([undefined]);

      // 它在途期间，在这份不设限的名单上同时改了 Gamma 的档位与 Fast。
      expand("Gamma");
      act(() => levelInput("Gamma", "high").click());
      fastPick("默认开启");
      expect(calls).toHaveLength(1);
      expect(fastLabel()).toBe("默认开启");

      await settle();
      expect(calls).toEqual([null, null]);
      expect(effortCalls).toEqual([{}, { "m-c": ["low"] }]);
      // 默认模型请求 1 已经保存，不重发；Fast 只在被改的这一批里带。
      expect(defaultCalls).toEqual(["m-b", undefined]);
      expect(fastCalls).toEqual([undefined, "on"]);
      expect(stats.peak).toBe(1);
      expect(store.get().harnesses[0]).toMatchObject({ userDefaultModel: "m-b", allowedEfforts: { "m-c": ["low"] }, fastMode: "on" });
      expect(store.get().harnesses[0]?.allowedModels).toBeUndefined();
      expect(levelInput("Gamma", "high").checked).toBe(false);
    });

    it("另一页面刚把 Fast 设成禁止：本页在途的模型编辑回执带来它，排队的模型编辑不带 fastMode，控件显示的是禁止开启", async () => {
      show(harness({ models: FAST_MODELS, allowedModels: ["m-a", "m-b", "m-c"] }));
      tick("Gamma"); // A：在途
      tick("Beta"); // B：排队
      expect(calls).toEqual([["m-a", "m-b"]]);
      expect(fastLabel()).toBe("默认关闭");

      elsewhere({ fastMode: "disabled" });
      await act(async () => {
        pending.shift()!.resolve();
      });
      expect(fastLabel()).toBe("禁止开启");
      expect(calls).toEqual([["m-a", "m-b"], ["m-a"]]);
      expect(fastCalls).toEqual([undefined, undefined]);

      await settle();
      expect(fastLabel()).toBe("禁止开启");
      expect(store.get().harnesses[0]).toMatchObject({ allowedModels: ["m-a"], fastMode: "disabled" });
    });

    it("保存失败：控件回到服务端确认的那一格并提示，不让界面停在没有生效的策略上", async () => {
      show(harness({ models: FAST_MODELS, fastMode: "on" }));
      fastPick("禁止开启");
      expect(fastLabel()).toBe("禁止开启");

      await act(async () => {
        pending.shift()!.reject(new ApiError("internal", "boom", 500));
      });
      expect(fastLabel()).toBe("默认开启");
      expect(store.get().toasts.at(-1)?.text).toContain("没能保存模型设置");
      expect(store.get().harnesses[0]?.fastMode).toBe("on");
      expect(store.get().pendingModelSettings).toEqual({});
    });
  });

  describe("设置损坏（invalid_entry）", () => {
    it("改 Fast 不是在修那份名单：模型区的说明留着，请求体仍是单独的 fastMode；勾选模型才是修复，说明随之让位，Fast 不受牵连", async () => {
      show(harness({ models: FAST_MODELS, modelSettingsIssue: "invalid_entry" }));
      expect(issueNote()).toContain("模型名单无效");

      fastPick("默认开启");
      expect(calls).toEqual([undefined]);
      expect(fastCalls).toEqual(["on"]);
      expect(issueNote()).toContain("模型名单无效");
      await settle();
      expect(issueNote()).toContain("模型名单无效");
      expect(store.get().harnesses[0]).toMatchObject({ modelSettingsIssue: "invalid_entry", fastMode: "on" });

      tick("Alpha");
      expect(calls.at(-1)).toEqual(["m-a"]);
      expect(fastCalls.at(-1)).toBeUndefined();
      expect(issueNote()).toBeUndefined();
      await settle();
      expect(store.get().harnesses[0]).not.toHaveProperty("modelSettingsIssue");
      expect(store.get().harnesses[0]?.fastMode).toBe("on");
      expect(fastLabel()).toBe("默认开启");
    });
  });
});

/** happy-dom 没有版式：宽窄窗口下的对齐只能钉住样式源码里的几条声明（与 SegmentedMark.test.tsx 同一个做法）。 */
describe("设置 · 执行端：Fast 分区的样式", () => {
  const strip = (file: string): string => readFileSync(`src/web/styles/${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const body = (css: string, selector: string): string => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[[\].()]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  // 找不到规则时不能悄悄通过：每一条被检查的规则都必须存在。
  const rule = (css: string, selector: string): string => {
    const found = body(css, selector);
    expect(found, selector).not.toBe("");
    return found;
  };
  const pick = strip("model-pick.css");

  it("控件列：宽窗口里与设置行的控件列（.setting-aside）同宽 320，窄窗口里随可用宽度收窄；三格等宽、能收窄，放不下的文字才省略，不撑出横向滚动条", () => {
    expect(rule(strip("overlays.css"), ".setting-aside")).toMatch(/(?<![-\w])width:\s*320px/);
    const control = rule(pick, ".settings .setting-control.fast-control");
    expect(control).toMatch(/(?<![-\w])width:\s*100%/);
    expect(control).toMatch(/max-width:\s*320px/);
    const cell = rule(pick, ".settings .setting-control.fast-control button");
    expect(cell).toMatch(/flex:\s*1 1 0/);
    expect(cell).toMatch(/min-width:\s*0/);
    expect(cell).toMatch(/overflow:\s*hidden/);
    expect(cell).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("左缘与“访问权限”同在 --pad + 24 的轴上；这一块没有圆角", () => {
    const axis = "calc(var(--pad, 16px) + 24px)";
    expect(rule(pick, ".fast-body")).toContain(axis);
    expect(rule(strip("sidebar.css"), ".access-list li")).toContain(axis);
    expect(pick.slice(pick.indexOf(".fast-body"))).not.toMatch(/radius/);
  });
});
