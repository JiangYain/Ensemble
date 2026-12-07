import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { FixtureExecutor } from "../server/executors/fixture";
import { closeTestBridges, connectTestBridge, setupBridge, simulateOlderService, startTestService } from "./bridge.fixtures";

/**
 * Antigravity CLI（执行端 id `agy`）在 MCP 这一层：`delegate` 认这个 id，回执写产品名，以及新桥遇到不认识它的老服务时的样子。
 * 只用模拟执行端与临时状态目录；真实的 agy 适配器有自己的套件。
 */

afterEach(closeTestBridges);

describe("agy 执行端", () => {
  it("delegate 的 harness 接受 agy，回执与会话行写产品名 Antigravity CLI，而不是首字母大写的 “Agy”", async () => {
    const { call, sessions } = await setupBridge({ executors: [new FixtureExecutor("agy", { speed: 0 })] });
    const result = await call("delegate", { harness: "agy", task: "[fixture:quick] say hi", cwd: tmpdir() });
    expect(result.isError).toBe(false);
    expect(result.data?.["harness"]).toBe("agy");
    expect(result.text).toContain("Delegated to Antigravity CLI (simulated)");
    expect(result.text).not.toContain("Agy");
    expect(sessions()[0]?.harness).toBe("agy");
  });

  it("新桥遇到不认识 agy 的老服务：在请求之前拦住并写明出路，没有会话被创建；别的执行端照常", async () => {
    const service = await startTestService({ executors: [new FixtureExecutor("agy", { speed: 0 }), new FixtureExecutor("pi", { speed: 0 })] });
    expect(simulateOlderService(service), "the current service advertises the agy harness, so the downgrade really took it away").toContain("agy-harness");
    const { call } = await connectTestBridge(service);

    const refused = await call("delegate", { harness: "agy", task: "[fixture:quick] say hi", cwd: tmpdir() });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("older than this plugin and does not know the Antigravity CLI harness (`agy`)");
    expect(refused.text).toContain("Nothing was sent and no session was started");
    expect(service.hub.allSummaries()).toHaveLength(0);

    const other = await call("delegate", { harness: "pi", task: "[fixture:quick] say hi", cwd: tmpdir() });
    expect(other.isError).toBe(false);
    expect(service.hub.allSummaries()).toHaveLength(1);
  });
});
