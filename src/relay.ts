import { createSocket, type Socket } from "node:dgram";
import { lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { isIPv4 } from "node:net";
import type { Duplex } from "node:stream";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import { originMatcher } from "./cors.js";
import { now } from "./db.js";
import { GAME_ID_PATTERN, gameUsable, getGame } from "./game.js";

/**
 * WebSocket-to-UDP relay, compatible with the engine's web socket layer (Engine/Platforms/Wasm/Source/Runtime/Sockets)
 * and its Python ws_relay.py:   wss://<backend>/udp?to=<ipv4>:<port>
 * A browser can't send UDP, so each datagram travels as one binary WebSocket message; this relay forwards it as UDP to
 * the dedicated server and sends every UDP reply back as one message. One UDP socket per WebSocket, so the server sees
 * every browser as its own client.
 *
 * Unlike ws_relay.py the destination allow-list is the set of servers currently registered with this backend (their
 * connectUrl), so the relay can't be used to reach anything else. Point the web build at it with
 * -WebRelay=<backend host>:443 (Wasm Page Args). Not supported: /beacon (LAN discovery) and /tcp.
 */

/** One open browser <-> UDP bridge. Shown on the admin dashboard. */
export interface RelaySession {
  id: string;
  ip: string;
  origin: string;
  host: string;
  port: number;
  since: number;
  /** Game this connection was opened for (null in self-host mode when none was given). */
  gameId: string | null;
  /** Datagrams and bytes browser -> server (up) and server -> browser (down). */
  datagramsUp: number;
  datagramsDown: number;
  bytesUp: number;
  bytesDown: number;
  /** Close this connection (used when an admin removes the server it points at). */
  close: (reason: string) => void;
}

export interface RelayState {
  connections: number;
  sessions: Map<string, RelaySession>;
  /** Lifetime totals since the process started. */
  totals: { opened: number; datagramsUp: number; datagramsDown: number; bytesUp: number; bytesDown: number };
}

export function createRelayState(): RelayState {
  return {
    connections: 0,
    sessions: new Map(),
    totals: { opened: 0, datagramsUp: 0, datagramsDown: 0, bytesUp: 0, bytesDown: 0 },
  };
}

declare module "fastify" {
  interface FastifyInstance {
    relay: RelayState;
  }
}

const MAX_BUFFERED = 1024 * 1024; // a browser that isn't reading drops datagrams instead of growing memory
const IDLE_MS = 5 * 60_000; // no datagram from the browser for this long: close
const PING_MS = 30_000;

type Target = { host: string; port: number };

/** Host and port of a registered server's connectUrl ("host:port", "ws://host:port/path"). */
export function parseConnectUrl(value: string): Target | undefined {
  const text = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split("/")[0] ?? "";
  const colon = text.lastIndexOf(":");
  if (colon <= 0) return undefined;
  const port = Number(text.slice(colon + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  return { host: text.slice(0, colon).replace(/^\[|\]$/g, ""), port };
}

function ipToInt(ip: string): number {
  return ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
}

function inCidr(ip: string, cidr: string): boolean {
  const [base, bitsText] = cidr.split("/");
  if (!base || !isIPv4(base)) return false;
  const bits = bitsText === undefined ? 32 : Number(bitsText);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const shift = 2 ** (32 - bits);
  return Math.floor(ipToInt(ip) / shift) === Math.floor(ipToInt(base) / shift);
}

export default async function relayPlugin(app: FastifyInstance) {
  const { config, db } = app;
  const state = app.relay; // decorated on the root app in buildApp (plugins are encapsulated)
  if (!config.relayEnabled) return;

  const originAllowed = originMatcher(config.allowedOrigins);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8192, perMessageDeflate: false });
  const perIp = new Map<string, number>();
  const dnsCache = new Map<string, { ips: string[]; expires: number }>();
  const liveServers = db.prepare("SELECT connect_url FROM servers WHERE last_heartbeat >= ?");
  const liveGameServers = db.prepare("SELECT connect_url FROM servers WHERE last_heartbeat >= ? AND game_id = ?");

  /**
   * Resolved IPv4 address -> ports of registered servers. Hostnames are resolved (cached 60 s).
   * With a game id only that game's servers count (browsers can't set headers on a WebSocket, so the public game id
   * comes as ?game=). Without one (self-host only) every registered server counts, as before.
   */
  async function allowedDestinations(gameId: string | undefined): Promise<Set<string>> {
    const out = new Set<string>();
    const since = now() - config.serverTtl * 1000;
    const rows = (gameId === undefined ? liveServers.all(since) : liveGameServers.all(since, gameId)) as { connect_url: string }[];
    for (const row of rows) {
      const target = parseConnectUrl(row.connect_url);
      if (!target) continue;
      if (isIPv4(target.host)) {
        out.add(`${target.host}:${target.port}`);
        continue;
      }
      let entry = dnsCache.get(target.host);
      if (!entry || entry.expires < now()) {
        const ips = await lookup(target.host, { family: 4, all: true }).then((r) => r.map((a) => a.address), () => []);
        entry = { ips, expires: now() + 60_000 };
        dnsCache.set(target.host, entry);
      }
      for (const ip of entry.ips) out.add(`${ip}:${target.port}`);
    }
    return out;
  }

  async function destinationAllowed(host: string, port: number, gameId: string | undefined): Promise<boolean> {
    if (config.relayAllow.some((cidr) => inCidr(host, cidr))) return true;
    return (await allowedDestinations(gameId)).has(`${host}:${port}`);
  }

  function clientIp(request: IncomingMessage): string {
    if (config.trustProxy) {
      const forwarded = request.headers["x-forwarded-for"];
      const last = (Array.isArray(forwarded) ? forwarded.join(",") : forwarded)?.split(",").pop()?.trim();
      if (last) return last;
    }
    return request.socket.remoteAddress ?? "unknown";
  }

  const refuse = (socket: Duplex, status: string, reason: string, log: Record<string, unknown> = {}) => {
    app.log.info({ relay: "refused", reason, ...log }, "relay connection refused");
    socket.write(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  };

  app.server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://relay");
      // The game may come as /g/<gameId>/udp (the engine appends "/udp" to -WebRelay=, so this form works with a stock
      // engine) or as ?game=<gameId>.
      const pathMatch = /^(?:\/g\/([A-Za-z0-9_.-]{1,64}))?\/udp$/.exec(url.pathname);
      if (!pathMatch) return refuse(socket, "404 Not Found", "path", { path: url.pathname });

      const origin = request.headers.origin;
      if (origin && !originAllowed(origin)) return refuse(socket, "403 Forbidden", "origin", { origin });

      const to = url.searchParams.get("to") ?? "";
      const colon = to.lastIndexOf(":");
      const host = to.slice(0, colon);
      const port = Number(to.slice(colon + 1));
      if (colon <= 0 || !isIPv4(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
        return refuse(socket, "400 Bad Request", "bad target", { to });
      }
      const game = pathMatch[1] ?? url.searchParams.get("game") ?? undefined;
      if (game !== undefined && !GAME_ID_PATTERN.test(game)) return refuse(socket, "400 Bad Request", "bad game id");
      if (config.hostedMode) {
        if (!game) return refuse(socket, "400 Bad Request", "game id required");
        if (!gameUsable(getGame(db, game))) return refuse(socket, "403 Forbidden", "game unavailable", { game });
      }
      if (!(await destinationAllowed(host, port, game))) return refuse(socket, "403 Forbidden", "destination not registered", { to });

      const ip = clientIp(request);
      if (state.connections >= config.relayMaxTotal) return refuse(socket, "503 Service Unavailable", "busy");
      if ((perIp.get(ip) ?? 0) >= config.relayMaxPerIp) return refuse(socket, "429 Too Many Requests", "per-ip limit", { ip });

      wss.handleUpgrade(request, socket, head, (ws) => bridge(ws, host, port, ip, origin ?? "", game ?? null));
    })().catch((err) => {
      app.log.warn({ err }, "relay upgrade failed");
      socket.destroy();
    });
  });

  function bridge(ws: WebSocket, host: string, port: number, ip: string, origin: string, gameId: string | null) {
    state.connections++;
    state.totals.opened++;
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    const udp: Socket = createSocket("udp4");
    let closed = false;
    let lastFromBrowser = now();
    let windowStart = now();
    let windowCount = 0;
    const session: RelaySession = {
      id: randomUUID(), ip, origin, host, port, since: now(), gameId,
      datagramsUp: 0, datagramsDown: 0, bytesUp: 0, bytesDown: 0,
      close: (reason) => finish(reason),
    };
    state.sessions.set(session.id, session);

    const finish = (reason: string) => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      state.connections--;
      state.sessions.delete(session.id);
      const left = (perIp.get(ip) ?? 1) - 1;
      if (left <= 0) perIp.delete(ip);
      else perIp.set(ip, left);
      try {
        udp.close();
      } catch {
        /* already closed */
      }
      if (ws.readyState === WebSocket.OPEN) ws.close(1000, reason.slice(0, 100));
      app.log.debug({ relay: "close", to: `${host}:${port}`, reason, up: session.datagramsUp, down: session.datagramsDown }, "relay connection closed");
    };

    udp.on("error", (err) => finish(`udp error: ${err.message}`));
    udp.on("message", (data) => {
      if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > MAX_BUFFERED) return; // UDP semantics: drop
      session.datagramsDown++;
      session.bytesDown += data.length;
      state.totals.datagramsDown++;
      state.totals.bytesDown += data.length;
      ws.send(data, { binary: true });
    });
    // Connected socket: only that server's replies come back. Datagrams that arrive before connect() finishes wait here.
    let connected = false;
    const early: Buffer[] = [];
    const sendUdp = (buffer: Buffer) => udp.send(buffer, (err) => err && app.log.debug({ err }, "relay udp send failed"));
    udp.connect(port, host, () => {
      connected = true;
      for (const buffer of early.splice(0)) sendUdp(buffer);
    });

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (!isBinary || closed) return;
      const t = now();
      lastFromBrowser = t;
      if (t - windowStart >= 1000) {
        windowStart = t;
        windowCount = 0;
      }
      if (++windowCount > config.relayMaxPps) return ws.close(1008, "too many datagrams");
      const buffer = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      session.datagramsUp++;
      session.bytesUp += buffer.length;
      state.totals.datagramsUp++;
      state.totals.bytesUp += buffer.length;
      if (connected) sendUdp(buffer);
      else if (early.length < 64) early.push(buffer);
    });
    ws.on("close", () => finish("browser closed"));
    ws.on("error", (err) => finish(`websocket error: ${err.message}`));

    // Pings keep proxies (Nginx Proxy Manager closes idle WebSockets after 60 s) from dropping a quiet connection.
    const timer = setInterval(() => {
      if (now() - lastFromBrowser > IDLE_MS) return finish("idle");
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }, PING_MS);
    timer.unref();
  }

  app.addHook("onClose", async () => {
    for (const client of wss.clients) client.terminate();
    wss.close();
  });
}
