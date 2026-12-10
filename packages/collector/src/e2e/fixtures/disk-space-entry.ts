// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Fix only this fixture library's reported free space; all storage I/O stays real. */
import fs, { type BigIntStatsFs, type PathLike, type StatsFs } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";

const configDir = process.env.OMNESIS_CONFIG_DIR!;
const root = resolve(dirname(configDir));
const budgetPath = join(configDir, "e2e-disk-budget.json");
const readFile = fs.readFileSync;
function budget<T extends StatsFs | BigIntStatsFs>(path: PathLike, stat: T): T {
  const value =
    path instanceof URL ? fileURLToPath(path) : Buffer.isBuffer(path) ? path.toString() : path;
  const rel = relative(root, resolve(value));
  if (
    rel === ".." ||
    rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(rel)
  )
    return stat;
  let raw: string;
  try {
    raw = readFile(budgetPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return stat;
    throw error;
  }
  const parsed = JSON.parse(raw) as { freeBytes: number };
  if (!Number.isSafeInteger(parsed.freeBytes) || parsed.freeBytes < 0)
    throw new Error("Invalid fixture disk budget");
  const available =
    typeof stat.bsize === "bigint"
      ? BigInt(parsed.freeBytes) / stat.bsize
      : Math.floor(parsed.freeBytes / stat.bsize);
  return { ...stat, bavail: available, bfree: available } as T;
}
const syncStat = fs.statfsSync;
Object.defineProperty(fs, "statfsSync", {
  value: ((path: PathLike, ...options: unknown[]) =>
    budget(
      path,
      Reflect.apply(syncStat, fs, [path, ...options]) as StatsFs | BigIntStatsFs,
    )) as typeof fs.statfsSync,
});
const asyncStat = fs.promises.statfs;
Object.defineProperty(fs.promises, "statfs", {
  value: (async (path: PathLike, ...options: unknown[]) =>
    budget(
      path,
      (await Reflect.apply(asyncStat, fs.promises, [path, ...options])) as StatsFs | BigIntStatsFs,
    )) as typeof fs.promises.statfs,
});
syncBuiltinESMExports();
await import("@omnesis/gateway");
