import { createSocket, type Socket } from "node:dgram";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { type Config, loadConfig } from "../src/config.js";
import { parseConnectUrl } from "../src/relay.js";

const SERVER_KEY = "test-server-key";

function testConfig(overrides: Partial<Config> = {}): Config {
  return loadConfig({ JWT_SECRET: "s", SERVER_KEYS: SERVER_KEY }, { databasePath: ":memory:", ...overrides });
}

let app: FastifyInstance;
let udpServer: Socket;
let udpPort: number;
let received: Buffer[];
let base: string;
const sockets: WebSocket[] = [];

async function startApp(overrides: Partial<Config> = {}) {
  app = await buildApp(testConfig(overrides));
  await app.listen({ host: "127.0.0.1", port: 0 });
  base = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}

async function register(connectUrl: string) {
  const res = await app.inject({
    method: "POST",
    url: "/v1/servers/register",
    headers: { "x-server-key": SERVER_KEY },
    payload: { name: "S", version: "1.0", connectUrl, maxPlayers: 4 },
  });
  expect(res.statusCode).toBe(201);
}

/** Resolves with the open socket, or with the HTTP status the relay refused with. */
function connect(to: string, origin?: string): Promise<WebSocket | number> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${base}/udp?to=${to}`, { headers: origin ? { origin } : {} });
    sockets.push(ws);
    ws.on("open", () => resolve(ws));
    ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.on("error", () => undefined);
  });
}

const nextMessage = (ws: WebSocket) => new Promise<Buffer>((resolve) => ws.once("message", (d) => resolve(d as Buffer)));
const until = async (fn: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  expect(fn()).toBe(true);
};

beforeEach(async () => {
  received = [];
  udpServer = createSocket("udp4");
  udpServer.on("message", (msg, rinfo) => {
    received.push(msg);
    udpServer.send(Buffer.concat([Buffer.from("echo:"), msg]), rinfo.port, rinfo.address);
  });
  await new Promise<void>((resolve) => udpServer.bind(0, "127.0.0.1", resolve));
  udpPort = udpServer.address().port;
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  udpServer.close();
  await app?.close();
  app = undefined as unknown as FastifyInstance;
});

describe("parseConnectUrl", () => {
  it("reads host:port in the accepted forms", () => {
    expect(parseConnectUrl("1.2.3.4:7777")).toEqual({ host: "1.2.3.4", port: 7777 });
    expect(parseConnectUrl("ws://game.example.com:7777/x")).toEqual({ host: "game.example.com", port: 7777 });
    expect(parseConnectUrl("nope")).toBeUndefined();
    expect(parseConnectUrl("host:99999")).toBeUndefined();
  });
});

describe("UDP relay", () => {
  it("relays datagrams both ways to a registered server", async () => {
    await startApp();
    await register(`127.0.0.1:${udpPort}`);
    const ws = await connect(`127.0.0.1:${udpPort}`, "http://localhost:8080");
    expect(typeof ws).toBe("object");
    const socket = ws as WebSocket;
    const reply = nextMessage(socket);
    socket.send(Buffer.from([1, 2, 3]), { binary: true });
    expect((await reply).toString()).toBe("echo:\u0001\u0002\u0003");
    expect(received[0]).toEqual(Buffer.from([1, 2, 3]));
    expect(app.relay.connections).toBe(1);
    const health = (await app.inject({ method: "GET", url: "/health" })).json() as { relay: { connections: number } };
    expect(health.relay.connections).toBe(1);
  });

  it("gives every browser its own UDP source port", async () => {
    await startApp();
    await register(`127.0.0.1:${udpPort}`);
    const ports = new Set<number>();
    udpServer.removeAllListeners("message");
    udpServer.on("message", (_msg, rinfo) => ports.add(rinfo.port));
    for (let i = 0; i < 2; i++) {
      const ws = (await connect(`127.0.0.1:${udpPort}`)) as WebSocket;
      ws.send(Buffer.from("x"), { binary: true });
    }
    await until(() => ports.size === 2);
  });

  it("refuses a destination that no server registered", async () => {
    await startApp();
    await register(`127.0.0.1:${udpPort}`);
    expect(await connect(`127.0.0.1:${udpPort + 1}`)).toBe(403);
    expect(await connect("8.8.8.8:53")).toBe(403);
  });

  it("refuses everything while no server is registered, and servers that stopped heartbeating", async () => {
    await startApp({ serverTtl: 1 });
    expect(await connect(`127.0.0.1:${udpPort}`)).toBe(403);
    await register(`127.0.0.1:${udpPort}`);
    expect(typeof (await connect(`127.0.0.1:${udpPort}`))).toBe("object");
    await new Promise((r) => setTimeout(r, 1200));
    expect(await connect(`127.0.0.1:${udpPort}`)).toBe(403);
  });

  it("allows extra networks from RELAY_ALLOW", async () => {
    await startApp({ relayAllow: ["127.0.0.0/8"] });
    expect(typeof (await connect(`127.0.0.1:${udpPort}`))).toBe("object");
  });

  it("rejects bad targets, foreign origins and other paths", async () => {
    await startApp();
    await register(`127.0.0.1:${udpPort}`);
    expect(await connect("not-an-address")).toBe(400);
    expect(await connect("localhost:7777")).toBe(400); // IPv4 literal required, like ws_relay.py
    expect(await connect(`127.0.0.1:${udpPort}`, "https://evil.example.com")).toBe(403);
    expect(typeof (await connect(`127.0.0.1:${udpPort}`, "https://html-classic.itch.zone"))).toBe("object");
    const other = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${base}/other`);
      sockets.push(ws);
      ws.on("unexpected-response", (_r, res) => resolve(res.statusCode ?? 0));
      ws.on("error", () => undefined);
    });
    expect(other).toBe(404);
  });

  it("limits connections per client IP and frees the slot on close", async () => {
    await startApp({ relayMaxPerIp: 2 });
    await register(`127.0.0.1:${udpPort}`);
    const a = (await connect(`127.0.0.1:${udpPort}`)) as WebSocket;
    await connect(`127.0.0.1:${udpPort}`);
    expect(await connect(`127.0.0.1:${udpPort}`)).toBe(429);
    a.close();
    await until(() => app.relay.connections === 1);
    expect(typeof (await connect(`127.0.0.1:${udpPort}`))).toBe("object");
  });

  it("closes a connection that floods datagrams", async () => {
    await startApp({ relayMaxPps: 5 });
    await register(`127.0.0.1:${udpPort}`);
    const ws = (await connect(`127.0.0.1:${udpPort}`)) as WebSocket;
    const closed = new Promise<number>((resolve) => ws.on("close", (code) => resolve(code)));
    for (let i = 0; i < 20; i++) ws.send(Buffer.from("x"), { binary: true });
    expect(await closed).toBe(1008);
  });

  it("is off with RELAY_ENABLED=false", async () => {
    await startApp({ relayEnabled: false });
    await register(`127.0.0.1:${udpPort}`);
    const result = await new Promise<number | string>((resolve) => {
      const ws = new WebSocket(`${base}/udp?to=127.0.0.1:${udpPort}`);
      sockets.push(ws);
      ws.on("open", () => resolve("open"));
      ws.on("error", () => resolve("error"));
      ws.on("unexpected-response", (_r, res) => resolve(res.statusCode ?? 0));
    });
    expect(result).not.toBe("open");
  });
});
