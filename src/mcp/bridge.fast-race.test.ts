import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import type { DelegateRequest } from "@shared/protocol";
import type { ModelInfo } from "@shared/types";
import { ManualExecutor } from "../server/testing";
import { EnsembleBridge } from "./bridge";
import { closeTestBridges, connectBridge, simulateOlderService, startTestService } from "./bridge.fixtures";
import { ServiceClient } from "./client";

/**
 * 显式的 `fast`（true 与 false 都算）老服务会静默丢掉：它不认识 Fast，既不会开，也不会去推翻用户自己 Codex 里的全局 Fast。
 * 桥在构造请求体时问过 `supports("fast-mode")`，而那个答案属于当时连着的服务——到请求真的发出去之前，构造请求体还要等宿主（MCP roots、宿主记录）。
 * 这段等待里，同一个桥上并发的另一个请求可能已经重新发现、把客户端的连接换成了老服务；本请求自己没有失败、没有重试，`rebuildBody` 不会被触发，
 * 请求体就原样发给了老服务（见 docs/manual.zh-CN.md 里的角色兼容章节，对 `profile` 记着同一个口子）。
 *
 * 这里把这个窗口用确定的方式打开：`delegate` 向宿主问 `roots/list` 的那一刻（构造请求体的等待之中），测试在客户端的应答里让桥的服务客户端发一个请求，
 * 并让它遇到一次“连接被拒绝”，于是它重新发现，连上的是被改成老服务样子的 service.json（只是模拟，服务本身还是新的）。没有时序上的偶然。
 * 用真服务（临时状态目录、模拟执行端）与进程内的 MCP 客户端；“桥 ↔ 服务”仍是真实的本地 HTTP。服务客户端一层的行为见 client.verify-target.test.ts。
 */

afterEach(closeTestBridges);

interface Sent {
  method: string;
  path: string;
  body: string | undefined;
}

/** 与连接被拒绝时 fetch 抛出的错误同一个形状：TypeError，原因里带 ECONNREFUSED。 */
function connectionRefused(): Error {
  return Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" }) });
}

/** 目录里的模型支持 Fast：显式的 `fast: true` 在新服务上才会被接受（不被服务另外拒绝），“没有换连接”的对照才站得住。 */
const MODELS: ModelInfo[] = [{ id: "m-fast", label: "Fast", isDefault: true, supportsFast: true }];

async function setup() {
  const service = await startTestService({
    homePrefix: "ensemble-mcp-fast-race-",
    executors: [new ManualExecutor("codex", { models: MODELS }), new ManualExecutor("pi")],
    env: {},
  });
  const sent: Sent[] = [];
  let refuseNextRequest = false;
  let delegationRefusal: (() => void) | undefined;
  const client = new ServiceClient({
    paths: service.paths,
    ensure: async () => {
      throw new Error("the service should already be running");
    },
    fetchImpl: (async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      sent.push({ method, path: url.pathname, body: typeof init?.body === "string" ? init.body : undefined });
      if (refuseNextRequest) {
        refuseNextRequest = false;
        throw connectionRefused();
      }
      if (delegationRefusal && method === "POST" && url.pathname === "/api/sessions") {
        const beforeRefusing = delegationRefusal;
        delegationRefusal = undefined;
        beforeRefusing();
        throw connectionRefused();
      }
      return fetch(input, init);
    }) satisfies typeof fetch,
  });
  const bridge = new EnsembleBridge({ paths: service.paths, version: "test", env: {}, cwd: tmpdir(), client, openExternal: () => {} });
  // 客户端声明了 roots 能力，桥在构造 delegate 的请求体时（第一次委派）会问一次 roots/list。
  const session = await connectBridge(bridge, { roots: [tmpdir()] });

  let swapDuringPreparation = false;
  let advertised: readonly string[] | undefined;
  session.client.setRequestHandler(ListRootsRequestSchema, async () => {
    if (swapDuringPreparation) {
      swapDuringPreparation = false;
      // 并发的另一个请求：服务“重启”成了老版本（service.json 里没有 features），它的第一次发送被拒绝，重新发现之后客户端连着的是老服务。
      advertised = simulateOlderService(service);
      refuseNextRequest = true;
      await client.request("GET", "/api/sessions");
    }
    return { roots: [{ uri: pathToFileURL(tmpdir()).href, name: "root" }] };
  });

  return {
    service,
    session,
    client,
    sent,
    /** 换连接之前新服务公布的功能清单（没发生过换连接就是 undefined）。 */
    advertisedBeforeTheSwap: (): readonly string[] | undefined => advertised,
    /** 下一次 `delegate` 构造请求体、向宿主问 roots 的时候，连接被并发的另一个请求换成了老服务。只作用一次。 */
    swapWhileTheNextDelegationIsPrepared(): void {
      swapDuringPreparation = true;
    },
    /** 下一次 `POST /api/sessions` 发不出去（连接被拒绝）；发之前先做 `beforeRefusing`（例如把服务换成老版本）。只作用一次。 */
    refuseNextDelegation(beforeRefusing: () => void = () => {}): void {
      delegationRefusal = beforeRefusing;
    },
  };
}

type Harness = Awaited<ReturnType<typeof setup>>;

const isDelegation = (request: Sent): boolean => request.method === "POST" && request.path === "/api/sessions";

/** 发给 `POST /api/sessions` 的请求体，按发出的先后（含被拒绝的那一次）。 */
function delegationBodies({ sent }: Harness): DelegateRequest[] {
  return sent.filter(isDelegation).map((request) => JSON.parse(request.body ?? "{}") as DelegateRequest);
}

const delegating = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ harness: "codex", task: "Review the parser", cwd: tmpdir(), ...extra });

describe("a delegation whose connection is swapped for an older service by a concurrent request while it is being prepared", () => {
  it("refuses an explicit `fast: true` before anything is sent: an older service would silently drop it", async () => {
    const harness = await setup();
    harness.swapWhileTheNextDelegationIsPrepared();

    const result = await harness.session.call("delegate", delegating({ fast: true }));

    expect(harness.advertisedBeforeTheSwap(), "the new service advertises Fast, so the swap really took it away").toContain("fast-mode");
    expect(harness.client.supports("fast-mode")).toBe(false);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("older than this plugin and does not know Fast mode");
    expect(result.text).toContain("`fast: true`");
    expect(result.text).toContain("Nothing was sent and no session was started");
    expect(result.text).toContain("restart the local Ensemble service");
    // 没有任何委派请求发出，服务那边也什么都没有被创建。
    expect(delegationBodies(harness)).toEqual([]);
    expect(harness.service.hub.allSummaries()).toEqual([]);
  });

  it("refuses an explicit `fast: false` as well: the older service cannot honour the standard speed the caller insisted on either", async () => {
    const harness = await setup();
    harness.swapWhileTheNextDelegationIsPrepared();

    const result = await harness.session.call("delegate", delegating({ fast: false }));

    expect(harness.advertisedBeforeTheSwap()).toContain("fast-mode");
    expect(result.isError).toBe(true);
    expect(result.text).toContain("does not know Fast mode");
    expect(result.text).toContain("`fast: false`");
    expect(result.text).toContain("Nothing was sent and no session was started");
    expect(delegationBodies(harness)).toEqual([]);
    expect(harness.service.hub.allSummaries()).toEqual([]);
  });

  it("does not touch a delegation that carries no `fast`: it goes to the swapped-in service as it always did, and its body has no `fast`", async () => {
    const harness = await setup();
    harness.swapWhileTheNextDelegationIsPrepared();

    const result = await harness.session.call("delegate", delegating());

    expect(harness.advertisedBeforeTheSwap()).toContain("fast-mode");
    expect(harness.client.supports("fast-mode")).toBe(false);
    expect(result.isError, result.text).toBe(false);
    const bodies = delegationBodies(harness);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty("fast");
    expect(harness.service.hub.allSummaries()).toHaveLength(1);
  });

  it("is not a refusal of Fast in general: without the swap the same `fast: true` is delivered, and the session was asked to run in Fast", async () => {
    const harness = await setup();

    const result = await harness.session.call("delegate", delegating({ fast: true }));

    expect(result.isError, result.text).toBe(false);
    const bodies = delegationBodies(harness);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ harness: "codex", fast: true });
    const [stored] = harness.service.hub.allSummaries();
    expect(stored).toMatchObject({ harness: "codex" });
    expect(harness.service.hub.state(stored?.id ?? "")?.meta.requestedFast).toBe(true);
  });
});

describe("a delegation with `fast` that has to be re-sent after the service is re-discovered", () => {
  it("is refused with the same words when the service that answers is older (the body is rebuilt for it, and rebuilding refuses), and nothing is created", async () => {
    const harness = await setup();
    let advertised: readonly string[] | undefined;
    harness.refuseNextDelegation(() => {
      advertised = simulateOlderService(harness.service);
    });

    const result = await harness.session.call("delegate", delegating({ fast: false }));

    expect(advertised).toContain("fast-mode");
    expect(result.isError).toBe(true);
    expect(result.text).toContain("older than this plugin and does not know Fast mode");
    expect(result.text).toContain("`fast: false`");
    expect(result.text).toContain("Nothing was sent and no session was started");
    // 只发出过被拒绝的那一次；老服务那边什么都没有被创建。
    expect(delegationBodies(harness)).toHaveLength(1);
    expect(harness.service.hub.allSummaries()).toEqual([]);
  });

  it("is sent again unchanged, still carrying `fast`, when the service that answers declares Fast too (the usual case: it was only restarted)", async () => {
    const harness = await setup();
    harness.refuseNextDelegation();

    const result = await harness.session.call("delegate", delegating({ fast: true }));

    expect(result.isError, result.text).toBe(false);
    const [refused, resent] = harness.sent.filter(isDelegation);
    expect(refused?.body).toBeDefined();
    expect(resent?.body).toBe(refused?.body);
    expect(delegationBodies(harness)[0]).toMatchObject({ harness: "codex", fast: true });
    expect(harness.service.hub.allSummaries()).toHaveLength(1);
  });
});
