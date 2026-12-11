import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { detectAddress } from "./address.js";
import { Runner } from "./runner.js";

/** Reads the environment (see .env.example, "Server runner") and runs until stopped. */

const env = process.env;
const production = env.NODE_ENV === "production";

const int = (value: string | undefined, fallback: number) => {
  const n = value ? Number.parseInt(value, 10) : NaN;
  return Number.isFinite(n) ? n : fallback;
};
const words = (value: string | undefined) => (value ?? "").split(/\s+/).filter(Boolean);

const key = (env.RUNNER_KEY ?? "").trim() || (production ? "" : "dev-runner-key");
if (!key) throw new Error("RUNNER_KEY must be set (the same value as on the backend)");

const backendUrl = (env.RUNNER_BACKEND_URL || "http://localhost:3000").replace(/\/+$/, "");

const address = env.RUNNER_ADDRESS?.trim() || (await detectAddress());

const runner = new Runner({
  backendUrl,
  serverBackendUrl: (env.RUNNER_SERVER_BACKEND_URL || backendUrl).replace(/\/+$/, ""),
  key,
  id: (env.RUNNER_ID || hostname()).replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 64),
  platform: process.platform === "win32" ? "windows" : "linux",
  capacity: int(env.RUNNER_CAPACITY, 10),
  address,
  portMin: int(env.RUNNER_PORT_MIN, 7800),
  portMax: int(env.RUNNER_PORT_MAX, 7899),
  localBuild: env.RUNNER_LOCAL_BUILD ?? "",
  localGames: (env.RUNNER_LOCAL_GAMES || "default").split(",").map((s) => s.trim()).filter(Boolean),
  workDir: env.RUNNER_WORK_DIR || "./data/runner",
  extraArgs: words(env.RUNNER_SERVER_ARGS),
});

for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"] as const) {
  process.on(signal, () => {
    runner.stop();
    process.exit(0);
  });
}

console.log(`[runner] backend ${backendUrl}`);
console.log(`[runner] game servers are reached at ${address} (${env.RUNNER_ADDRESS?.trim() ? "from RUNNER_ADDRESS" : "detected"})`);
// A 172.16-31 address inside a container is most likely Docker's own network.
if (!env.RUNNER_ADDRESS?.trim() && existsSync("/.dockerenv") && /^172\.(1[6-9]|2\d|3[01])\./.test(address)) {
  console.log("[runner] this looks like a container address that PC players cannot reach: use network_mode: host or set RUNNER_ADDRESS");
}
await runner.start();
