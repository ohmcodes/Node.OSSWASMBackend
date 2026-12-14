import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { findServer, unpack } from "../src/runner/builds.js";
import { restartRoom, type RoomRow, stopRoom } from "../src/rooms.js";
import { detectAddress, firstAddress, multihomeArgs } from "../src/runner/address.js";
import { launchArgsProblem, splitLaunchArgs } from "../src/runner/launch-args.js";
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

  it("splits launch parameters and refuses the ones the runner sets", () => {
    expect(splitLaunchArgs('  Map?game=x  -a="b c" -d ')).toEqual(["Map?game=x", "-a=b c", "-d"]);
    expect(launchArgsProblem("-NoSteam -ExecCmds=\"stat fps\"")).toBe("");
    expect(launchArgsProblem("-Port=1")).toContain("-Port");
    expect(launchArgsProblem('"-WasmOssPublicAddress=evil:1"')).toContain("-WasmOssPublicAddress");
    expect(launchArgsProblem("-a\n-b")).not.toBe("");
  });

  it("detects its own address, skipping self-assigned ones", async () => {
    const adapter = (address: string, internal = false) => ({ address, internal, family: "IPv4" }) as never;
    expect(firstAddress({ lo: [adapter("127.0.0.1", true)], a: [adapter("169.254.1.2")], b: [adapter("192.168.1.50")] })).toBe("192.168.1.50");
    expect(firstAddress({})).toBe("127.0.0.1");
    expect(await detectAddress()).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  });

  it("binds servers only to an address this machine really has", () => {
    const adapter = (address: string, internal = false) => ({ address, internal, family: "IPv4" }) as never;
    const adapters = { lo: [adapter("127.0.0.1", true)], eth0: [adapter("192.168.1.190")], docker0: [adapter("172.17.0.1")] };
    expect(multihomeArgs("192.168.1.190", adapters)).toEqual(["-multihome=192.168.1.190"]);
    expect(multihomeArgs("203.0.113.7", adapters)).toEqual([]);
    expect(multihomeArgs("127.0.0.1", adapters)).toEqual([]);
    expect(launchArgsProblem("-multihome=10.0.0.1")).toContain("-multihome");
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
    const app = await buildApp(loadConfig({ JWT_SECRET: "s", SERVER_KEYS: "k", RUNNER_KEY: "rk", ROOM_LAUNCH_ARGS: 'Arena -TestName="a b"' }, { databasePath: ":memory:" }));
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
      // The map goes first; a quoted value stays one argument.
      expect(app.roomLogs.read(room.roomId, 0)?.text).toMatch(/args Arena \| -log .*-TestName=a b/);

      // Stopped, changed and started again before the runner noticed: same code, new parameters.
      const row = () => app.db.prepare("SELECT * FROM rooms WHERE id = ?").get(room.roomId) as unknown as RoomRow;
      stopRoom(app.db, room.roomId);
      app.db.prepare("UPDATE rooms SET launch_args = '-TestName=second' WHERE id = ?").run(room.roomId);
      expect(restartRoom(app, row())).toBeUndefined();
      await until(async () => row().status === "ready");
      expect(row().code).toBe(room.code);
      await until(async () => (app.roomLogs.read(room.roomId, 0)?.text ?? "").includes("-TestName=second"));
      messages.length = 0;

      await app.inject({ method: "DELETE", url: `/v1/rooms/${room.roomId}`, headers });
      await until(async () => messages.some((m) => m.startsWith("closing room")));
    } finally {
      runner.stop();
      await app.close();
    }
  }, 30_000);
});
