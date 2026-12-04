import { monitorEventLoopDelay } from "node:perf_hooks";
import { existsSync, readFileSync, statSync, statfsSync } from "node:fs";
import { dirname } from "node:path";
import os from "node:os";

/**
 * System metrics for the admin dashboard: this process, the Docker container (cgroup) and the host machine.
 * Inside Docker, os.* reports the HOST (cpu count, memory, load) while /sys/fs/cgroup reports THIS CONTAINER.
 * Nothing here needs the Docker socket.
 */

export interface Sample {
  t: number;
  hostCpu: number; // % of all host cores
  hostMemUsed: number; // bytes
  load1: number;
  procCpu: number; // % of one core
  rss: number;
  heapUsed: number;
  lagMs: number; // event loop delay p99
  ctrCpu: number | null; // % of one core, whole container
  ctrMem: number | null; // bytes
  reqPerSec: number;
  relay: number; // open relay connections
  relayKbpsUp: number;
  relayKbpsDown: number;
  servers: number; // live registered servers
  players: number; // players reported by those servers
}

export interface Container {
  memLimit: number | null; // bytes, null = unlimited
  cpuLimit: number | null; // cores, null = unlimited
  version: 1 | 2;
}

function readNumber(path: string): number | null {
  try {
    const text = readFileSync(path, "utf8").trim();
    if (text === "max" || text === "") return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** cgroup v2 first, then v1. null when not running in a container (e.g. Windows dev). */
export function detectContainer(): Container | null {
  if (existsSync("/sys/fs/cgroup/memory.current")) {
    let cpuLimit: number | null = null;
    try {
      const [quota, period] = readFileSync("/sys/fs/cgroup/cpu.max", "utf8").trim().split(/\s+/);
      if (quota && quota !== "max" && period) cpuLimit = Number(quota) / Number(period);
    } catch {
      /* no cpu.max */
    }
    return { memLimit: readNumber("/sys/fs/cgroup/memory.max"), cpuLimit, version: 2 };
  }
  if (existsSync("/sys/fs/cgroup/memory/memory.usage_in_bytes")) {
    const limit = readNumber("/sys/fs/cgroup/memory/memory.limit_in_bytes");
    const quota = readNumber("/sys/fs/cgroup/cpu/cpu.cfs_quota_us");
    const period = readNumber("/sys/fs/cgroup/cpu/cpu.cfs_period_us");
    return {
      memLimit: limit !== null && limit < 2 ** 60 ? limit : null,
      cpuLimit: quota !== null && quota > 0 && period ? quota / period : null,
      version: 1,
    };
  }
  return null;
}

function containerMem(c: Container): number | null {
  return c.version === 2
    ? readNumber("/sys/fs/cgroup/memory.current")
    : readNumber("/sys/fs/cgroup/memory/memory.usage_in_bytes");
}

/** Cumulative container CPU time in microseconds. */
function containerCpuUsec(c: Container): number | null {
  try {
    if (c.version === 2) {
      const line = readFileSync("/sys/fs/cgroup/cpu.stat", "utf8").split("\n").find((l) => l.startsWith("usage_usec"));
      return line ? Number(line.split(" ")[1]) : null;
    }
    const ns = readNumber("/sys/fs/cgroup/cpuacct/cpuacct.usage");
    return ns === null ? null : ns / 1000;
  } catch {
    return null;
  }
}

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

export interface SamplerInputs {
  /** Cumulative HTTP responses so far. */
  requests: () => number;
  relay: () => { connections: number; bytesUp: number; bytesDown: number };
  servers: () => { servers: number; players: number };
}

export interface Sampler {
  history: () => Sample[];
  since: (t: number) => Sample[];
  latest: () => Sample | undefined;
  container: Container | null;
  stop: () => void;
}

export const SAMPLE_EVERY_MS = 10_000;
const KEEP = 360; // one hour

export function startSampler(inputs: SamplerInputs, everyMs = SAMPLE_EVERY_MS): Sampler {
  const container = detectContainer();
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  const samples: Sample[] = [];

  let prevT = Date.now();
  let prevCpu = cpuTimes();
  let prevProc = process.cpuUsage();
  let prevCtr = container ? containerCpuUsec(container) : null;
  let prevReq = inputs.requests();
  const relay0 = inputs.relay();
  let prevUp = relay0.bytesUp;
  let prevDown = relay0.bytesDown;

  const take = () => {
    const t = Date.now();
    const dt = Math.max(0.001, (t - prevT) / 1000);

    const cpu = cpuTimes();
    const dTotal = cpu.total - prevCpu.total;
    const hostCpu = dTotal > 0 ? (1 - (cpu.idle - prevCpu.idle) / dTotal) * 100 : 0;

    const proc = process.cpuUsage();
    const procCpu = ((proc.user - prevProc.user + (proc.system - prevProc.system)) / 1e6 / dt) * 100;

    let ctrCpu: number | null = null;
    let ctrMem: number | null = null;
    if (container) {
      const usec = containerCpuUsec(container);
      if (usec !== null && prevCtr !== null) ctrCpu = ((usec - prevCtr) / 1e6 / dt) * 100;
      prevCtr = usec;
      ctrMem = containerMem(container);
    }

    const req = inputs.requests();
    const relay = inputs.relay();
    const live = inputs.servers();
    const mem = process.memoryUsage();
    const sample: Sample = {
      t,
      hostCpu: clamp(hostCpu, 0, 100),
      hostMemUsed: os.totalmem() - os.freemem(),
      load1: os.loadavg()[0] ?? 0,
      procCpu: Math.max(0, procCpu),
      rss: mem.rss,
      heapUsed: mem.heapUsed,
      lagMs: Number.isFinite(loop.percentile(99)) ? loop.percentile(99) / 1e6 : 0,
      ctrCpu: ctrCpu === null ? null : Math.max(0, ctrCpu),
      ctrMem,
      reqPerSec: Math.max(0, (req - prevReq) / dt),
      relay: relay.connections,
      relayKbpsUp: Math.max(0, ((relay.bytesUp - prevUp) * 8) / 1000 / dt),
      relayKbpsDown: Math.max(0, ((relay.bytesDown - prevDown) * 8) / 1000 / dt),
      servers: live.servers,
      players: live.players,
    };
    loop.reset();
    prevT = t;
    prevCpu = cpu;
    prevProc = proc;
    prevReq = req;
    prevUp = relay.bytesUp;
    prevDown = relay.bytesDown;
    samples.push(sample);
    if (samples.length > KEEP) samples.shift();
  };

  take();
  const timer = setInterval(take, everyMs);
  timer.unref();

  return {
    history: () => samples.slice(),
    since: (t) => samples.filter((s) => s.t > t),
    latest: () => samples[samples.length - 1],
    container,
    stop: () => {
      clearInterval(timer);
      loop.disable();
    },
  };
}

function clamp(n: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, n));
}

/** Static facts about the machine and the volume the database lives on. */
export function systemInfo(databasePath: string, container: Container | null) {
  let disk: { total: number; free: number } | null = null;
  let dbBytes = 0;
  if (databasePath !== ":memory:") {
    try {
      const fs = statfsSync(dirname(databasePath));
      disk = { total: fs.blocks * fs.bsize, free: fs.bavail * fs.bsize };
    } catch {
      /* unsupported */
    }
    for (const suffix of ["", "-wal"]) {
      try {
        dbBytes += statSync(databasePath + suffix).size;
      } catch {
        /* file may not exist yet */
      }
    }
  }
  const cpus = os.cpus();
  return {
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.arch()}`,
    release: os.release(),
    cpuModel: cpus[0]?.model?.trim() ?? "",
    cpuCount: cpus.length,
    memTotal: os.totalmem(),
    node: process.version,
    pid: process.pid,
    processUptime: process.uptime(),
    hostUptime: os.uptime(),
    docker: container !== null || existsSync("/.dockerenv"),
    container,
    disk,
    dbBytes,
  };
}
