import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fetchBuild, findServer, makeExecutable } from "./builds.js";

/**
 * The server runner: starts one dedicated server process per room the backend asks for and stops the ones it no longer
 * lists. It only ever calls the backend (/v1/runner/sync), so it can live in a second container or on another PC in the
 * same network. It needs no database and no backend secret besides RUNNER_KEY.
 */

export interface RunnerOptions {
  backendUrl: string;
  /** Backend URL handed to the game servers (differs inside Docker or behind a proxy). */
  serverBackendUrl: string;
  key: string;
  id: string;
  platform: "windows" | "linux";
  capacity: number;
  /** IPv4 address the backend's relay (and players) reach this machine at. */
  address: string;
  portMin: number;
  portMax: number;
  /** A packaged server folder on this machine, used for localGames when no build was uploaded. */
  localBuild: string;
  localGames: string[];
  workDir: string;
  extraArgs: string[];
  /** Tests: run this instead of a packaged server. */
  serverCommand?: string[];
  log?: (message: string) => void;
}

interface StartOrder {
  roomId: string;
  gameId: string;
  code: string;
  key: string;
  maxPlayers: number | null;
  build: { id: string } | null;
}

interface Instance {
  port: number;
  child?: ChildProcess;
  exe?: string;
  exited?: string; // why it ended; reported to the backend once
  stopped?: boolean; // we were told to stop it
}

const portFree = (port: number) =>
  new Promise<boolean>((done) => {
    const socket = createSocket("udp4");
    socket.once("error", () => done(false));
    socket.bind(port, () => socket.close(() => done(true)));
  });

/** Kills the process and everything it started (a Linux .sh launcher or a UE child process). */
function killTree(pid: number): void {
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-pid, "SIGKILL");
  } catch {
    // already gone
  }
}

/** Is `pid` still the program we started? Process ids get reused, so a stale list must never be killed blindly. */
function stillRuns(pid: number, exe: string): boolean {
  try {
    if (process.platform === "win32") {
      const out = execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" });
      return out.toLowerCase().includes(`"${exe.split(/[\\/]/).pop()?.toLowerCase()}"`);
    }
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(exe);
  } catch {
    return false;
  }
}

export class Runner {
  private readonly instances = new Map<string, Instance>();
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private lastError = "";

  constructor(private readonly options: RunnerOptions) {}

  private log(message: string): void {
    (this.options.log ?? ((m: string) => console.log(`[runner] ${m}`)))(message);
  }

  private get pidFile(): string {
    return join(this.options.workDir, "pids.json");
  }

  private savePids(): void {
    const list = [...this.instances.values()]
      .filter((i) => i.child?.pid && !i.exited)
      .map((i) => ({ pid: i.child?.pid, exe: i.exe }));
    writeFileSync(this.pidFile, JSON.stringify(list));
  }

  /** Servers left behind by a runner that was killed hold ports and RAM: stop them. */
  private killLeftovers(): void {
    try {
      for (const { pid, exe } of JSON.parse(readFileSync(this.pidFile, "utf8")) as { pid: number; exe: string }[]) {
        if (stillRuns(pid, exe)) {
          this.log(`stopping leftover server (pid ${pid})`);
          killTree(pid);
        }
      }
    } catch {
      // no pid file
    }
  }

  async start(): Promise<void> {
    mkdirSync(join(this.options.workDir, "logs"), { recursive: true });
    this.killLeftovers();
    this.savePids();
    const loop = async () => {
      const seconds = await this.syncOnce();
      if (!this.stopped) this.timer = setTimeout(loop, seconds * 1000);
    };
    await loop();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    for (const roomId of [...this.instances.keys()]) this.kill(roomId);
  }

  /** One report + the orders that come back. Returns the seconds to wait before the next one. */
  async syncOnce(): Promise<number> {
    const { options } = this;
    const reported = [...this.instances].map(([roomId, i]) => ({
      roomId,
      state: i.exited ? ("exited" as const) : ("running" as const),
      ...(i.exited ? { error: i.exited } : {}),
    }));
    let answer: { intervalSeconds: number; keep: string[]; start: StartOrder[] };
    try {
      const response = await fetch(`${options.backendUrl}/v1/runner/sync`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-runner-key": options.key },
        body: JSON.stringify({
          runnerId: options.id,
          platform: options.platform,
          capacity: options.capacity,
          localGames: options.localBuild || options.serverCommand ? options.localGames : [],
          instances: reported,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      answer = (await response.json()) as typeof answer;
      this.lastError = "";
    } catch (error) {
      // Backend down or restarting: keep the games running and try again.
      const message = `backend not reachable: ${(error as Error).message}`;
      if (message !== this.lastError) this.log(message);
      this.lastError = message;
      return 5;
    }

    const wanted = new Set([...answer.keep, ...answer.start.map((s) => s.roomId)]);
    for (const { roomId, state } of reported) {
      if (state === "exited") this.instances.delete(roomId);
      else if (!wanted.has(roomId)) {
        this.log(`closing room ${roomId}`);
        this.kill(roomId);
      }
    }
    for (const order of answer.start) {
      if (!this.instances.has(order.roomId)) void this.launch(order);
    }
    this.savePids();
    return answer.intervalSeconds;
  }

  private kill(roomId: string): void {
    const instance = this.instances.get(roomId);
    if (!instance) return;
    instance.stopped = true;
    if (instance.child?.pid && !instance.exited) killTree(instance.child.pid);
    this.instances.delete(roomId);
  }

  private async freePort(): Promise<number | undefined> {
    const used = new Set([...this.instances.values()].map((i) => i.port));
    for (let port = this.options.portMin; port <= this.options.portMax; port++) {
      if (!used.has(port) && (await portFree(port))) return port;
    }
    return undefined;
  }

  private async command(order: StartOrder): Promise<string[]> {
    const { options } = this;
    if (options.serverCommand) return options.serverCommand;
    const root = order.build
      ? await fetchBuild(join(options.workDir, "builds"), order.build.id, `${options.backendUrl}/v1/runner/builds/${order.build.id}`, {
          "x-runner-key": options.key,
        })
      : options.localBuild;
    const exe = root ? await findServer(root, options.platform) : undefined;
    if (!exe) throw new Error("No server program found in the build.");
    if (options.platform === "linux") await makeExecutable(exe);
    return [resolve(exe)];
  }

  private async launch(order: StartOrder): Promise<void> {
    const { options } = this;
    // Registered before the first await, so the next sync reports it and the backend does not send it again.
    const instance: Instance = { port: 0 };
    this.instances.set(order.roomId, instance);
    try {
      const port = await this.freePort();
      if (!port) throw new Error("No free game port.");
      instance.port = port;
      const [exe, ...before] = await this.command(order);
      if (instance.stopped || !exe) return;
      const args = [
        ...before,
        "-log",
        "-unattended",
        `-port=${port}`,
        `-WasmOssBackendUrl=${options.serverBackendUrl}`,
        `-WasmOssGameId=${order.gameId}`,
        `-WasmOssPublicAddress=${options.address}:${port}`,
        `-WasmOssServerName=Game-${order.code}`,
        `-WasmOssInviteCode=${order.code}`,
        "-WasmOssRequireTicket",
        ...(order.maxPlayers ? [`-WasmOssMaxPlayers=${order.maxPlayers}`] : []),
        `-ABSLOG=${resolve(options.workDir, "logs", `${order.roomId}.log`)}`,
        ...options.extraArgs,
      ];
      // The server gets its one-room key and nothing of the runner's own secrets.
      const env: NodeJS.ProcessEnv = { ...process.env, OSSWASM_SERVER_KEY: order.key };
      delete env.RUNNER_KEY;
      const child = spawn(exe, args, {
        cwd: dirname(exe),
        env,
        stdio: "ignore",
        detached: process.platform !== "win32", // own process group, so killTree reaches the whole tree
        windowsHide: true,
      });
      instance.child = child;
      instance.exe = exe;
      const ended = (why: string) => {
        if (instance.stopped || instance.exited) return;
        instance.exited = why;
        this.log(`room ${order.roomId}: ${why}`);
      };
      child.once("error", (error) => ended(`Could not start the server: ${error.message}`));
      child.once("exit", (code, signal) => ended(`Server exited (${signal ?? `code ${code}`})`));
      this.savePids();
      this.log(`room ${order.roomId} (code ${order.code}) starting on port ${port}`);
    } catch (error) {
      instance.exited = (error as Error).message.slice(0, 200);
      this.log(`room ${order.roomId}: ${instance.exited}`);
    }
  }
}
