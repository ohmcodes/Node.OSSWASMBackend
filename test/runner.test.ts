import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { findServer, unpack } from "../src/runner/builds.js";
import { Runner } from "../src/runner/runner.js";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "osswasm-runner-"));
  dirs.push(dir);
  return dir;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })));

const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("timed out");
};

describe("server runner", () => {
  it("finds the server program of a packaged build", async () => {
    const root = temp();
    mkdirSync(join(root, "Game", "Binaries", "Win64"), { recursive: true });
    writeFileSync(join(root, "GameServer.exe"), "");
    writeFileSync(join(root, "Game", "Binaries", "Win64", "GameServer.exe"), "");
    writeFileSync(join(root, "GameServer.sh"), "");
    expect(await findServer(root, "windows")).toBe(join(root, "Game", "Binaries", "Win64", "GameServer.exe"));
    expect(await findServer(root, "linux")).toBe(join(root, "GameServer.sh"));
    expect(await findServer(temp(), "linux")).toBeUndefined();
  });

  it("unpacks a zip as well as a tar.gz", async () => {
    // A zip with one file, "a.txt" holding "hi" (stored, not compressed).
    const zip = Buffer.from(
      "UEsDBBQAAAAAAAAAIQCsKpPYAgAAAAIAAAAFAAAAYS50eHRoaVBLAQIUABQAAAAAAAAAIQCsKpPYAgAAAAIAAAAFAAAAAAAAAAAAAACAAQAAAABhLnR4dFBLBQYAAAAAAQABADMAAAAlAAAAAAA=",
      "base64",
    );
    const dir = temp();
    writeFileSync(join(dir, "b.tar.gz"), zip);
    mkdirSync(join(dir, "out"));
    await unpack(dir, "b.tar.gz", "out");
    expect(readFileSync(join(dir, "out", "a.txt"), "utf8")).toBe("hi");
  });

  it("starts a server for a room and stops it when the room closes", async () => {
    const app = await buildApp(loadConfig({ JWT_SECRET: "s", SERVER_KEYS: "k", RUNNER_KEY: "rk" }, { databasePath: ":memory:" }));
    const base = await app.listen({ port: 0, host: "127.0.0.1" });
    const messages: string[] = [];
    const runner = new Runner({
      backendUrl: base,
      serverBackendUrl: base,
      key: "rk",
      id: "test",
      platform: process.platform === "win32" ? "windows" : "linux",
      capacity: 2,
      address: "127.0.0.1",
      portMin: 17800,
      portMax: 17850,
      localBuild: "",
      localGames: ["default"],
      workDir: temp(),
      extraArgs: [],
      serverCommand: [process.execPath, resolve("test/fixtures/fake-server.mjs")],
      log: (m) => messages.push(m),
    });
    try {
      await runner.start();
      const login = await app.inject({ method: "POST", url: "/v1/auth/guest", payload: { deviceId: "device-runner-0123456789" } });
      const headers = { authorization: `Bearer ${login.json().token as string}` };
      const room = (await app.inject({ method: "POST", url: "/v1/rooms", headers, payload: {} })).json();
      const status = async () => (await app.inject({ method: "GET", url: `/v1/rooms/${room.roomId}`, headers })).json();
      await until(async () => (await status()).status === "ready");

      const joined = await app.inject({ method: "POST", url: "/v1/join-code", headers, payload: { code: room.code } });
      expect(joined.json().connectUrl).toMatch(/^127\.0\.0\.1:178\d\d$/);

      await until(async () => (app.roomLogs.read(room.roomId, 0)?.text ?? "").includes("fake server up"));
      expect(app.roomLogs.read(room.roomId, 0)?.text).toContain("WasmOssTicket=***");

      await app.inject({ method: "DELETE", url: `/v1/rooms/${room.roomId}`, headers });
      await until(async () => messages.some((m) => m.startsWith("closing room")));
    } finally {
      runner.stop();
      await app.close();
    }
  }, 30_000);
});
