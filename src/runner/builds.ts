import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Folders of a packaged UE server that never hold the launcher and are slow to walk. */
const SKIP = new Set(["Content", "Engine", "Saved"]);

/**
 * The program to start in a packaged server folder.
 * Windows: <Project>/Binaries/Win64/<Name>Server*.exe (the .exe in the root only forwards to it).
 * Linux: the <Name>Server.sh that packaging writes next to the project folder.
 */
export async function findServer(root: string, platform: "windows" | "linux"): Promise<string | undefined> {
  const wanted = platform === "windows" ? /Server(-Win64-[A-Za-z]+)?\.exe$/i : /Server(-Linux-[A-Za-z]+)?\.sh$/;
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isFile() && wanted.test(entry.name)) found.push(path);
      else if (entry.isDirectory() && depth < 5 && !SKIP.has(entry.name)) await walk(path, depth + 1);
    }
  };
  await walk(root, 0);
  const inBinaries = found.find((p) => /[\\/]Binaries[\\/]Win64[\\/]/i.test(p));
  return platform === "windows" ? (inBinaries ?? found[0]) : found.sort((a, b) => a.length - b.length)[0];
}

/** Uploads made on Windows lose the execute bit; give it back to the launcher and the server binary. */
export async function makeExecutable(launcher: string): Promise<void> {
  await chmod(launcher, 0o755);
  const root = join(launcher, "..");
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const bin = join(root, entry.name, "Binaries", "Linux");
    for (const file of await readdir(bin).catch(() => [] as string[])) {
      if (!file.includes(".")) await chmod(join(bin, file), 0o755);
    }
  }
}

/** Unpacks a .zip or .tar.gz (told apart by its first bytes) into `into`, both relative to `cwd`. */
export async function unpack(cwd: string, archive: string, into: string): Promise<void> {
  const handle = await open(join(cwd, archive), "r");
  const magic = Buffer.alloc(2);
  await handle.read(magic, 0, 2, 0).finally(() => handle.close());
  // tar runs with relative names only: GNU tar reads "C:\..." as a remote host.
  if (magic[0] !== 0x50 || magic[1] !== 0x4b) {
    await run("tar", ["-xzf", archive, "-C", into], { cwd });
  } else if (process.platform === "win32") {
    // Windows' own tar reads zip; the GNU tar that Git puts on the PATH does not.
    await run(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", archive, "-C", into], { cwd });
  } else {
    await run("unzip", ["-q", "-o", archive, "-d", into], { cwd, maxBuffer: 16 * 1024 * 1024 }).catch((error: { code?: number | string }) => {
      if (error.code === "ENOENT") throw new Error("This runner has no unzip program: install it or upload a .tar.gz.");
      if (error.code !== 1) throw error; // 1 = warnings only (Windows zips with backslashes in names)
    });
  }
}

/**
 * Downloads and unpacks one uploaded build into <cacheDir>/<id> (once).
 */
export async function fetchBuild(cacheDir: string, id: string, url: string, headers: Record<string, string>): Promise<string> {
  const target = join(cacheDir, id);
  if (await stat(target).then((s) => s.isDirectory(), () => false)) return target;
  await mkdir(cacheDir, { recursive: true });
  const archive = `${id}.tar.gz`;
  const unpacking = `${id}.tmp`;
  try {
    const response = await fetch(url, { headers });
    if (!response.ok || !response.body) throw new Error(`Build download failed (HTTP ${response.status})`);
    await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), createWriteStream(join(cacheDir, archive)));
    await rm(join(cacheDir, unpacking), { recursive: true, force: true });
    await mkdir(join(cacheDir, unpacking));
    await unpack(cacheDir, archive, unpacking);
    await rename(join(cacheDir, unpacking), target);
    return target;
  } finally {
    await rm(join(cacheDir, archive), { force: true });
    await rm(join(cacheDir, unpacking), { recursive: true, force: true });
  }
}
