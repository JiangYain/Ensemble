import { afterEach, describe, expect, it, vi } from "vitest";
import type { InstalledCopy, UpdateTarget, VersionStatus } from "@shared/updates";
import { api, boot, closeServices } from "./service.fixtures";
import { ReleaseUpdates, type PublishedRelease, type UpdatePorts } from "./updates";

afterEach(closeServices);

function fixture() {
  const copies: InstalledCopy[] = [{ target: "cursor", version: "0.9.9" }, { target: "codex", version: "0.9.10" }];
  const ports = {
    list: async () => ({ activeTarget: "cursor" as const, copies: copies.map((c) => ({ ...c })) }),
    latest: vi.fn(async (): Promise<PublishedRelease> => ({ version: "0.10.0" })),
    install: vi.fn(async (target: UpdateTarget, release: PublishedRelease) => {
      copies.find((c) => c.target === target)!.version = release.version;
    }),
  } satisfies UpdatePorts;
  return { ports, copies, manager: new ReleaseUpdates("0.10.0-rc.2", ports) };
}

describe("版本与手动更新", () => {
  it("按语义版本比较，多页共用一次检查，失败时保留上次发布结果并停止更新", async () => {
    const { manager, ports } = fixture();
    const [a, b] = await Promise.all([manager.status(), manager.status()]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ running: "0.10.0-rc.2", latest: "0.10.0", relation: "available", checkFailed: false });
    expect(a.copies.map((c) => c.relation)).toEqual(["available", "available"]);
    expect(ports.latest).toHaveBeenCalledTimes(1);
    ports.latest.mockRejectedValueOnce(new Error("offline"));
    expect(await manager.status(true)).toMatchObject({ latest: "0.10.0", relation: "unknown", checkFailed: true });
    await expect(manager.start("cursor", "0.10.0")).rejects.toMatchObject({ code: "conflict" });
    expect(ports.install).not.toHaveBeenCalled();
  });

  it("再次核对 latest，避免安装已被替换的发布版本", async () => {
    const { manager, ports } = fixture();
    await manager.status();
    ports.latest.mockResolvedValue({ version: "0.11.0" });
    await manager.start("cursor", "0.10.0");
    await vi.waitFor(() => expect(manager.busy).toBe(false));
    expect((await manager.status()).job).toMatchObject({ phase: "failed", failure: "release_changed" });
    expect(ports.install).not.toHaveBeenCalled();
  });

  it("重复请求共用进行中的安装，其他目标不被改写，运行版本直到重启才变化", async () => {
    const { manager, ports, copies } = fixture();
    let complete!: () => void;
    const gate = new Promise<void>((resolve) => { complete = resolve; });
    ports.install.mockImplementationOnce(async () => { await gate; copies[0]!.version = "0.10.0"; });
    await manager.status();
    expect((await manager.start("cursor", "0.10.0")).job?.phase).toBe("installing");
    expect((await manager.start("cursor", "0.10.0")).job?.phase).toBe("installing");
    await expect(manager.start("codex", "0.10.0")).rejects.toMatchObject({ code: "conflict" });
    complete();
    await manager.finish();
    const done = await manager.status();
    expect(done.job?.phase).toBe("installed");
    expect(done.running).toBe("0.10.0-rc.2");
    expect(done.copies.map((c) => c.version)).toEqual(["0.10.0", "0.9.10"]);
    expect(ports.install).toHaveBeenCalledTimes(1);
  });

  it("HTTP 只接受已有目标与确切版本；更新失败可重试，跨来源和无令牌的请求不触发安装", async () => {
    const { ports } = fixture();
    const service = await boot({ updatePorts: ports });
    const client = api(service);
    expect((await fetch(service.url + "/api/version")).status).toBe(403);
    const url = "/api/version/update";
    expect((await client.post(url, { target: "cursor", version: "0.10.0" }, { origin: "https://example.org" })).status).toBe(403);
    for (const invalid of [{ target: "other", version: "0.10.0" }, { target: "cursor", version: "latest" }, { target: "codex", version: "0.10.0", path: "/tmp" }]) {
      expect((await client.post(url, invalid)).status).toBe(400);
    }
    const request = { target: "cursor", version: "0.10.0" };
    const read = async () => client.json<VersionStatus>(await client.get("/api/version"));
    expect((await read()).latest).toBe("0.10.0");
    expect((await client.post(url, { target: "global", version: "0.10.0" })).status).toBe(409);
    ports.install.mockRejectedValueOnce(new Error("installation failed"));
    expect((await client.post(url, request)).status).toBe(202);
    await vi.waitFor(async () => expect((await read()).job?.phase).toBe("failed"));
    expect((await client.post(url, request)).status).toBe(202);
    await vi.waitFor(async () => expect((await read()).job?.phase).toBe("installed"));
    expect((await client.post(url, request)).status).toBe(409);
  });
});
