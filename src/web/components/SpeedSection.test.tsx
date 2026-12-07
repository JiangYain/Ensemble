import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { toSummary } from "@shared/projection";
import { begin, finish, newLog, place, stateOf, text, think, tokens, toolEnd, toolStart } from "@shared/speed.fixtures";
import type { EventLog } from "@shared/testing";
import { setLang } from "../lib/app";
import { SummaryPanel } from "./Panels";
import { SpeedSection } from "./SpeedSection";

/** 把速度栏渲染进一个宿主元素，交给 body 去查；渲染前设好语言。 */
function mount(log: EventLog, body: (host: HTMLElement) => void, lang: "zh" | "en" = "zh"): void {
  const state = stateOf(log);
  setLang(lang);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<SpeedSection state={state} />));
    body(host);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
}

interface Row {
  label: string | null | undefined;
  /** 数值那一格（dd 里的第一个元素）。 */
  value: string | null | undefined;
  /** 数值下面的几行小字。 */
  subs: Array<string | null>;
  tip: string;
}

const rowsOf = (host: HTMLElement): Row[] =>
  [...host.querySelectorAll<HTMLElement>(".kvs--speed .kv")].map((row) => ({
    label: row.querySelector("dt")?.textContent,
    value: row.querySelector("dd")?.firstElementChild?.textContent,
    subs: [...row.querySelectorAll(".kv-sub")].map((sub) => sub.textContent),
    tip: row.getAttribute("data-tip") ?? "",
  }));

const click = (element: Element | null): void => {
  act(() => (element as HTMLElement).click());
};

/** r1：1000→11000，400 token；先想了一会儿，再流出文字。 */
function plainRun(): EventLog {
  const log = newLog();
  begin(log, "r1", 1, 1000);
  think(log, 1400);
  text(log, 1900, "Hel");
  text(log, 3000, "lo");
  tokens(log, 10_900, 400);
  finish(log, "r1", 11_000);
  return log;
}

/** 每次运行 5 秒、100 token（20 tok/s），一共 count 次。 */
function manyRuns(count: number): EventLog {
  const log = newLog();
  for (let i = 1; i <= count; i += 1) {
    const runId = `r${i}`;
    const start = i * 20_000;
    begin(log, runId, i, start);
    text(log, start + 500, "x", runId);
    tokens(log, start + 4000, 100, {}, runId);
    finish(log, runId, start + 5000);
  }
  return log;
}

describe("SpeedSection · 单次运行", () => {
  it("三行读数：首次响应、首字、输出速率；每个数都在悬停提示里写明口径", () => {
    mount(plainRun(), (host) => {
      expect(host.querySelector(".section-title")?.textContent).toBe("速度");
      expect(host.querySelector("section")?.hasAttribute("data-open")).toBe(true);
      // 只有一次运行、也不在进行：没有“最近一次”的说明，也没有各次运行的小表。
      expect(host.querySelector(".speed-caption")).toBeNull();
      expect(host.querySelector(".speed-toggle")).toBeNull();

      const [first, firstText, rate] = rowsOf(host);
      expect([first?.label, first?.value, first?.subs]).toEqual(["首次响应", "400ms", []]);
      expect(first?.tip).toContain("从运行开始，到第一次出现推理、文字、工具调用或提问（这次是推理）：400ms。");
      expect(first?.tip).toContain("排队与启动用了");
      expect(first?.tip).toContain("各执行端标记“运行开始”的时间点不同");

      expect([firstText?.label, firstText?.value, firstText?.subs]).toEqual(["首字", "900ms", []]);
      expect(firstText?.tip).toBe("从运行开始，到第一段文字的第一个增量到达 Ensemble：900ms。");

      expect([rate?.label, rate?.value, rate?.subs]).toEqual(["输出速率", "40tok/s", ["400 tokens · 有效 10s"]]);
      expect(rate?.tip).toContain("400 tokens ÷ 有效时长 10s = 40 tok/s");
      expect(rate?.tip).toContain("计时区间：运行开始到运行结束，共 10s。");
      expect(rate?.tip).toContain("有效时长仍含第一个 token 之前的等待与网络往返");
      expect(rate?.tip).toContain("token 数由执行端上报，不按文字长度估算。");
      // 没有扣除任何东西：不出现“已扣除”和“整轮平均”。
      expect(rate?.tip).not.toContain("已扣除");
      expect(rate?.tip).not.toContain("整轮平均");
    });
  });

  it("工具调用在首字之前：首字下面写明前面有几次，提示里拆开占用的时间与最后一步到首字的间隔；速率扣除工具并另给整轮平均", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    toolStart(log, 1200, "c1");
    toolEnd(log, 3200, "c1");
    toolStart(log, 3300, "c2");
    toolEnd(log, 4300, "c2");
    text(log, 5000, "Done");
    tokens(log, 9000, 200);
    finish(log, "r1", 9000);

    mount(log, (host) => {
      const [first, firstText, rate] = rowsOf(host);
      expect(first?.value).toBe("200ms");
      expect([firstText?.value, firstText?.subs]).toEqual(["4.0s", ["此前有 2 次工具调用或等待"]]);
      expect(firstText?.tip).toContain("其中有 2 次工具调用、0 次等待回答，占 3.0s（重叠只算一次）。");
      expect(firstText?.tip).toContain("最后一步结束到首字：700ms。");
      expect([rate?.value, rate?.subs]).toEqual(["40tok/s", ["200 tokens · 有效 5.0s"]]);
      expect(rate?.tip).toContain("已扣除工具调用与等待回答：3.0s（2 次工具、0 次等待，重叠只算一次）。");
      expect(rate?.tip).toContain("整轮平均（不扣除）：25 tok/s。");
    });
  });

  it("执行端一次给出全文：不写首字的时间，只说“全文一次给出”；提示里讲清这不是首字", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    place(log, 4000, { kind: "assistant.completed", data: { itemId: "a1", text: "All at once", phase: "final" } }, "r1");
    tokens(log, 4900, 90);
    finish(log, "r1", 5000);

    mount(log, (host) => {
      const [first, firstText] = rowsOf(host);
      expect(first?.value).toBe("3.0s");
      expect([firstText?.value, firstText?.subs]).toEqual(["—", ["全文一次给出"]]);
      expect(firstText?.tip).toContain("在运行开始 3.0s 后一次给出了全文");
      expect(firstText?.tip).toContain("不是首字");
    });
  });

  it("执行端没有上报输出 token：速率写一条短线并说明原因，不出现 0 tok/s", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    text(log, 2000, "hi");
    finish(log, "r1", 4000);

    mount(log, (host) => {
      const rate = rowsOf(host)[2];
      expect([rate?.value, rate?.subs]).toEqual(["—", ["执行端没有上报输出 token"]]);
      expect(rate?.tip).toBe("执行端没有上报输出 token\ntoken 数由执行端上报，不按文字长度估算。");
      expect(host.textContent).not.toContain("0tok/s");
      expect(host.textContent).not.toContain("0 tok/s");
    });
  });

  it("上报的输出 token 是 0：同样不给速率，说明上报的就是 0", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    tokens(log, 5000, 0);
    finish(log, "r1", 6000);

    mount(log, (host) => {
      const rate = rowsOf(host)[2];
      expect([rate?.value, rate?.subs]).toEqual(["—", ["上报的输出 token 为 0"]]);
    });
  });

  it("读数行支持键盘聚焦与读屏描述；首字前未结束的工具不会误写成“占 <1ms”；旧无 runId 文字如实说明", () => {
    const unfinishedBeforeText = newLog();
    begin(unfinishedBeforeText, "r1", 1, 1000);
    toolStart(unfinishedBeforeText, 1200, "c_hang");
    text(unfinishedBeforeText, 2500, "Hello");
    tokens(unfinishedBeforeText, 5000, 80);
    finish(unfinishedBeforeText, "r1", 5000);

    mount(unfinishedBeforeText, (host) => {
      const kvNodes = [...host.querySelectorAll<HTMLElement>(".kvs--speed .kv")];
      expect(kvNodes.map((node) => node.tabIndex)).toEqual([0, 0, 0]);
      expect(kvNodes.every((node) => (node.getAttribute("aria-description") ?? "").length > 0)).toBe(true);
      const firstText = rowsOf(host)[1];
      expect(firstText?.subs).toEqual(["此前有 1 次工具调用或等待"]);
      expect(firstText?.tip).toContain("另有 1 个工具没有上报结束时间，没能扣除。");
      expect(firstText?.tip).not.toContain("占 <1ms");
    });

    const unattributed = newLog();
    begin(unattributed, "r1", 1, 1000);
    place(unattributed, 2000, { kind: "assistant.completed", data: { itemId: "old", text: "legacy text" } });
    finish(unattributed, "r1", 3000);

    mount(unattributed, (host) => {
      const firstText = rowsOf(host)[1];
      expect(firstText?.tip).toBe("时间线里有文字，但旧记录没有标记它属于哪次运行，无法计入首字。");
    });
  });

  it("运行正在连接执行端（run.starting，尚未 started）时展开说明正在连接，不与页头矛盾", () => {
    const log = newLog();
    log.message("m_r1", "task", "Go");
    log.run("r1", 1, "m_r1", "task");
    place(log, 500, { kind: "run.starting", data: {} }, "r1");

    mount(log, (host) => {
      expect(host.querySelector("section")?.hasAttribute("data-open")).toBe(true);
      expect(host.querySelector(".muted")?.textContent).toBe("正在连接执行端，运行开始后开始计时。");
    });
  });

  it("进行中：写明“进行中”，速率只算到最近一次上报，提示里说明不含此后的时间", () => {
    const log = newLog();
    begin(log, "r1", 1, 1000);
    tokens(log, 5000, 120);

    mount(log, (host) => {
      expect(host.querySelector(".speed-caption")?.textContent).toBe("进行中");
      const [first, firstText, rate] = rowsOf(host);
      // 还没有任何推理、文字或工具：首次响应与首字都还没有，写短线，提示里说明是还没出现。
      expect([first?.value, firstText?.value]).toEqual(["—", "—"]);
      expect(first?.tip).toContain("运行已经开始，还没有出现推理、文字、工具调用或提问。");
      expect(firstText?.tip).toBe("还没有出现文字。");
      expect([rate?.value, rate?.subs]).toEqual(["30tok/s", ["120 tokens · 有效 4.0s"]]);
      expect(rate?.tip).toContain("共 4.0s；运行没有结束（或没收到结束事件），不含此后的时间。");
    });
  });

  it("英文界面：标签、说明与单位", () => {
    mount(
      plainRun(),
      (host) => {
        expect(host.querySelector(".section-title")?.textContent).toBe("Speed");
        const [first, firstText, rate] = rowsOf(host);
        expect([first?.label, firstText?.label, rate?.label]).toEqual(["First response", "First text", "Output speed"]);
        expect(rate?.subs).toEqual(["400 tokens · 10s active"]);
        expect(rate?.tip).toContain("400 tokens ÷ 10s active = 40 tok/s");
        expect(rate?.tip).toContain("Token counts are reported by the harness, never estimated from text length.");
      },
      "en",
    );
  });
});

describe("SpeedSection · 还没有运行开始", () => {
  it("分区默认收起；展开后说明还没有可计时的内容", () => {
    const log = newLog();
    log.message("m_r1", "task", "Go");
    log.run("r1", 1, "m_r1", "task");

    mount(log, (host) => {
      expect(host.querySelector("section")?.hasAttribute("data-open")).toBe(false);
      expect(host.querySelector(".section-body")).toBeNull();
      click(host.querySelector(".section-toggle"));
      expect(host.querySelector(".muted")?.textContent).toBe("还没有运行开始，没有可计时的内容。");
      expect(host.querySelector(".kvs--speed")).toBeNull();
    });
  });
});

describe("SpeedSection · 多次运行", () => {
  it("上面是最近一次运行的读数；各次运行收在一个默认折叠的小表里，展开后四列对齐，并给出整体", () => {
    mount(manyRuns(2), (host) => {
      expect(host.querySelector(".speed-caption")?.textContent).toBe("最近一次 · 第 2 次运行");
      expect(rowsOf(host).map((row) => row.value)).toEqual(["500ms", "500ms", "20tok/s"]);

      const toggle = host.querySelector(".speed-toggle");
      expect(toggle?.getAttribute("aria-expanded")).toBe("false");
      expect([...toggle!.querySelectorAll("span")].map((part) => part.textContent)).toEqual(["各次运行", "2"]);
      expect(host.querySelector(".speed-runs")).toBeNull();

      click(toggle);
      expect(toggle?.getAttribute("aria-expanded")).toBe("true");
      // 每一行的直接子元素就是它的各格（表头、运行序号、各读数、“整体”），按出现顺序读。
      const cells = (row: Element): string[] => [...row.children].map((cell) => cell.textContent ?? "");
      const rows = [...host.querySelectorAll(".speed-runs .speed-run")];
      expect(rows.map(cells)).toEqual([
        ["运行", "首次响应", "首字", "tok/s"],
        ["1", "500ms", "500ms", "20"],
        ["2", "500ms", "500ms", "20"],
        ["整体", "20"],
      ]);
      // 最近一次那一行带标记；每一行的提示把这一次的三个读数各写一行。
      expect(rows.map((row) => row.hasAttribute("data-current"))).toEqual([false, false, true, false]);
      expect(rows[2]?.getAttribute("data-tip")).toBe("第 2 次运行\n首次响应：500ms\n首字：500ms\n输出速率：20 tok/s · 100 tokens · 有效 5.0s");
      expect(rows[3]?.getAttribute("data-tip")).toBe(
        "2 次已结束、有输出 token 上报的运行合计：200 tokens ÷ 有效 10s。运行之间的空闲不计，进行中的运行不计入。",
      );

      click(toggle);
      expect(host.querySelector(".speed-runs")).toBeNull();
    });
  });

  it("运行很多时只列最近 8 次，并说明；计数仍是全部", () => {
    mount(manyRuns(9), (host) => {
      const toggle = host.querySelector(".speed-toggle");
      expect([...toggle!.querySelectorAll("span")].map((part) => part.textContent)).toEqual(["各次运行", "9"]);
      click(toggle);
      // 去掉表头与“整体”这两行，剩下的每行第一格是运行序号。
      const indexes = [...host.querySelectorAll(".speed-runs .speed-run")]
        .slice(1, -1)
        .map((row) => row.firstElementChild?.textContent);
      expect(indexes).toEqual(["2", "3", "4", "5", "6", "7", "8", "9"]);
      expect(host.querySelector(".speed-more")?.textContent).toBe("只列出最近 8 次运行");
    });
  });
});

describe("SummaryPanel · 速度栏的位置", () => {
  it("紧跟在“用量”后面，是概览栏的最后一个分区", () => {
    const state = stateOf(plainRun());
    setLang("zh");
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() => root.render(<SummaryPanel state={state} summary={toSummary(state)} />));
      const titles = [...host.querySelectorAll(".panel-stack > section .section-title")].map((title) => title.textContent);
      expect(titles.slice(-2)).toEqual(["用量", "速度"]);
      expect([...host.querySelector(".panel-stack")!.children].every((child) => child.tagName === "SECTION")).toBe(true);
    } finally {
      act(() => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  });
});
