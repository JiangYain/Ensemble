import { afterEach, describe, expect, it } from "vitest";
import { serviceSupports, type ServiceFile } from "../server/discovery";
import { FixtureExecutor } from "../server/executors/fixture";
import { boot, closeServices, stopService, tempHome } from "../server/service.fixtures";
import { simulateOlderService } from "./bridge.fixtures";
import { ServiceClient } from "./client";

/**
 * `RequestOptions.verifyTarget`：请求真正发出之前，按“实际要发往的那个服务”再校验一次。
 *
 * 要防的是这个竞态：调用方构造请求体时问 `supports`（答案属于当时连着的服务），到 `request` 选定连接发送之间，
 * 同一个客户端上并发的另一个请求可能已经重新发现、把连接换成了老服务——本请求自己没有失败、没有重试，`rebuildBody` 不会被触发，
 * 老服务又会把不认识的字段（`delegate` 的 `fast`）静默丢掉。这里不起 MCP 桥，只测客户端：换连接用“只改 service.json + 让另一个请求遇到一次连接被拒绝”造出来，
 * 先后次序全由测试排定，没有时序上的偶然。桥这一层（真的有一个 `delegate` 正在构造请求体时被换掉连接）见 bridge.fast-race.test.ts。
 */

afterEach(closeServices);

interface Sent {
  method: string;
  path: string;
}

/** 与连接被拒绝时 fetch 抛出的错误同一个形状：TypeError，原因里带 ECONNREFUSED（客户端据此判定“没有送达，可以重新发现并重试”）。 */
function connectionRefused(): Error {
  return Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" }) });
}

/** 不复用连接：服务换掉之后，连接池里不能留着指向已关闭服务的连接，否则第一个请求撞上的是被掐断的连接，而不是“令牌被拒”。 */
const freshConnection: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("connection", "close");
  return fetch(input, { ...init, headers });
};

const executors = () => [new FixtureExecutor("pi", { speed: 0 })];

/**
 * 一个已经连上新服务（service.json 里声明了 fast-mode）的客户端。`sent` 记下客户端发出的每个请求（含被造成“连接被拒绝”的那一次）。
 * 请求体里的 `fast: false` 是 pi 也接受的取值（没有 Fast 的执行端遇到显式的标准速度照常委派），所以送达的请求不会被服务端另外拒绝。
 */
async function connected() {
  const home = tempHome("ensemble-client-verify-");
  const service = await boot({ home, executors: executors() });
  const sent: Sent[] = [];
  let refuseNext = false;
  const client = new ServiceClient({
    paths: service.paths,
    ensure: async () => {
      throw new Error("the service should already be running");
    },
    fetchImpl: (async (input, init) => {
      sent.push({ method: init?.method ?? "GET", path: new URL(String(input)).pathname });
      if (refuseNext) {
        refuseNext = false;
        throw connectionRefused();
      }
      return fetch(input, init);
    }) satisfies typeof fetch,
  });
  await client.request("GET", "/api/sessions");
  return {
    client,
    service,
    home,
    sent,
    posts: (): Sent[] => sent.filter((request) => request.method === "POST" && request.path === "/api/sessions"),
    /**
     * 同一个客户端上并发的另一个请求：它的连接被拒绝（服务重启过），重新发现之后，客户端连着的是老服务（service.json 里没有 features，服务本身还是新的）。
     * 返回时连接已经被换掉。
     */
    async anotherRequestRediscoversOlderService(): Promise<void> {
      simulateOlderService(service);
      refuseNext = true;
      await client.request("GET", "/api/sessions");
    },
  };
}

/**
 * 客户端连过一个服务，随后它在同一个端口上换成了另一个服务（新令牌）：客户端手里的令牌是旧的，下一个请求会先被拒绝，重新发现之后才送到。
 * `older`：换上来的这个服务看起来是老版本（service.json 里没有 features）。
 */
async function replacedService(older: boolean) {
  const home = tempHome("ensemble-client-verify-");
  const first = await boot({ home, executors: executors() });
  const client = new ServiceClient({
    paths: first.paths,
    fetchImpl: freshConnection,
    ensure: async () => {
      throw new Error("The replacement service is already running");
    },
  });
  await client.request("GET", "/api/sessions");
  await stopService(first);
  const next = await boot({ home, port: first.port, executors: executors() });
  if (older) simulateOlderService(next);
  return { client, next, home };
}

const delegation = (home: string, task: string) => ({ harness: "pi", task: `[fixture:quick] ${task}`, cwd: home, fast: false });

/** 带 `fast` 的请求用的校验：不认识 fast-mode 的服务就拒绝（桥里是 delegate-tool.ts 的同一条规则）。 */
function refuseWithoutFastMode(file: ServiceFile): void {
  if (!serviceSupports(file, "fast-mode")) throw new Error("this service has no Fast mode");
}

describe("ServiceClient.request: verifyTarget", () => {
  it("is called with the connection the request is about to be sent to, and a request it lets through is delivered", async () => {
    const { client, service, home, posts } = await connected();
    const seen: ServiceFile[] = [];

    await client.request("POST", "/api/sessions", { body: delegation(home, "Delivered"), verifyTarget: (file) => void seen.push(file) });

    expect(seen).toHaveLength(1);
    // 校验用的与发送用的是同一个连接对象：不是“之后再去读一次当前连接”。
    expect(seen[0]).toBe(client.current());
    expect(serviceSupports(seen[0], "fast-mode")).toBe(true);
    expect(posts()).toHaveLength(1);
    expect(service.hub.allSummaries()).toHaveLength(1);
  });

  it("refuses a request whose body was written for a service that has since been swapped for an older one, without sending it", async () => {
    const harness = await connected();
    // 调用方构造请求体时问过 supports：当时连着的服务认识 Fast。
    expect(harness.client.supports("fast-mode")).toBe(true);
    // 之后、发送之前，并发的另一个请求把连接换成了老服务。
    await harness.anotherRequestRediscoversOlderService();
    expect(harness.client.supports("fast-mode")).toBe(false);

    await expect(
      harness.client.request("POST", "/api/sessions", { body: delegation(harness.home, "Must not be sent"), verifyTarget: refuseWithoutFastMode }),
    ).rejects.toThrow("this service has no Fast mode");

    // 没有发出，更没有会话被创建（要是只靠构造请求体时的那次检查，这一份请求会照常发给换上来的服务）。
    expect(harness.posts()).toEqual([]);
    expect(harness.service.hub.allSummaries()).toEqual([]);
  });

  it("is the only thing standing between that body and the swapped-in service: without the callback the request is sent as before", async () => {
    const harness = await connected();
    await harness.anotherRequestRediscoversOlderService();

    await harness.client.request("POST", "/api/sessions", { body: delegation(harness.home, "Sent without a check") });

    // 对照：不给回调就是原来的行为——请求发给了换上来的服务。这正是 `verifyTarget` 要堵的口子。
    expect(harness.posts()).toHaveLength(1);
    expect(harness.service.hub.allSummaries()).toHaveLength(1);
  });

  it("is called again for the connection a retry goes to, and an older service found by re-discovery refuses the retry", async () => {
    const { client, next, home } = await replacedService(true);
    const seen: Array<readonly string[] | undefined> = [];

    await expect(
      client.request("POST", "/api/sessions", {
        body: delegation(home, "Written for the first service"),
        verifyTarget: (file) => {
          seen.push(file.features);
          refuseWithoutFastMode(file);
        },
      }),
    ).rejects.toThrow("this service has no Fast mode");

    // 第一次：要发往原来的连接（认识 Fast，放行，随后令牌被拒）；第二次：重新发现之后的连接（老服务，拒绝）。
    expect(seen).toHaveLength(2);
    expect(seen[0]).toContain("fast-mode");
    expect(seen[1]).toBeUndefined();
    expect(next.hub.allSummaries()).toEqual([]);
  });

  it("runs after the body has been rebuilt for the new service and before anything is sent, so a refused request leaves nothing behind", async () => {
    const { client, next, home } = await replacedService(true);
    const order: string[] = [];

    await expect(
      client.request("POST", "/api/sessions", {
        body: delegation(home, "Written for the first service"),
        rebuildBody: async () => {
          order.push("rebuild");
          return delegation(home, "Rebuilt for the new service");
        },
        verifyTarget: (file) => {
          order.push(serviceSupports(file, "fast-mode") ? "verify: declares fast-mode" : "verify: older");
          refuseWithoutFastMode(file);
        },
      }),
    ).rejects.toThrow("this service has no Fast mode");

    expect(order).toEqual(["verify: declares fast-mode", "rebuild", "verify: older"]);
    expect(next.hub.allSummaries()).toEqual([]);
  });

  it("lets a retry through when the re-discovered service declares fast-mode too (the usual case: it was only restarted)", async () => {
    const { client, next, home } = await replacedService(false);
    let calls = 0;

    await client.request("POST", "/api/sessions", {
      body: delegation(home, "Sent again"),
      verifyTarget: (file) => {
        calls += 1;
        refuseWithoutFastMode(file);
      },
    });

    expect(calls).toBe(2);
    expect(next.hub.allSummaries()).toHaveLength(1);
  });

  it("treats the callback's refusal as the caller's decision, not as a transport failure: thrown as it is, nothing sent, no re-discovery", async () => {
    const harness = await connected();
    // 长得像“连接被拒绝”的错误：若被当成传输错误，客户端会去重新发现并重试。
    const refusal = connectionRefused();
    const before = harness.client.current();
    const sentBefore = harness.sent.length;

    await expect(harness.client.request("POST", "/api/sessions", { body: delegation(harness.home, "Refused"), verifyTarget: () => { throw refusal; } })).rejects.toBe(refusal);
    await expect(
      harness.client.request("POST", "/api/sessions", {
        body: delegation(harness.home, "Refused asynchronously"),
        verifyTarget: async () => {
          throw refusal;
        },
      }),
    ).rejects.toBe(refusal);

    expect(harness.sent).toHaveLength(sentBefore);
    expect(harness.client.current()).toBe(before);
    expect(harness.service.hub.allSummaries()).toEqual([]);
  });
});
