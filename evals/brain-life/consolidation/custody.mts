// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { collect, hash } from "../packet-study.mjs";
import { exclusive } from "../qualification-custody.mjs";
import { sealedTrials } from "../sealed-trials.mjs";
import { callerOwns, modeLacks } from "../private-stat.mjs";
import type { packetCommand, Plan, Reading } from "../packet-study.mjs";

type Command = ReturnType<typeof packetCommand>;
type Receipt<T> = { signature: string; source: string; rows: Reading<T>[]; guard?: string };
export function complete<T>(receipt: Receipt<T>, expected?: string) {
  const { signature, source, rows, guard } = receipt;
  if (!guard || (expected !== undefined && expected !== guard) || rows.some((r) => !r.reserved))
    throw Error("Incomplete upstream stage or different guard");
  // Exact v2 dayPlan origin. Do not drop interrupted attempts or usage.
  return { guard, origin: hash([signature, source, rows]) };
}

export async function capture<T>(
  cmd: Command,
  plan: Plan<T>,
  expected: string,
  driver?: Parameters<typeof collect>[2],
): Promise<Receipt<T>> {
  if (!expected) throw Error("No upstream guard");
  if (plan.packets.length) return collect(cmd, plan, driver, expected);
  // Nothing to pay for. Still lock an empty roster to the full source,
  // upstream guard and split. No fake reservation or model invocation.
  const source = plan.source();
  const signature = hash([cmd.split, plan.version, source, expected, []]);
  return exclusive(cmd.root, cmd.stage === "dry", async (location) => {
    const journal = sealedTrials(cmd.root, location, plan.version, source);
    if (cmd.stage === "dry") journal.put("empty", signature);
    const { get, finish } = journal.open();
    if (get("empty") !== signature || source !== plan.source() || plan.packets.length)
      throw Error("Changed empty roster");
    finish();
    return { source, signature, guard: expected, rows: [] };
  });
}

export function independent(paths: string[]) {
  for (const [i, path] of paths.entries()) {
    if (
      !isAbsolute(path) ||
      path !== resolve(path) ||
      path === dirname(path) ||
      paths.some((other, j) => j !== i && (other === path || other.startsWith(path + sep)))
    )
      throw Error("Expected separate canonical directories");
  }
}

// The local encoder must never write into the v2 cache or a receipt
// directory. A new, explicitly marked store is the only writable target.
export function vectorStore(path: string, split: string, origin: string, create = false) {
  independent([path]);
  if (realpathSync(dirname(path)) !== dirname(path)) throw Error("Noncanonical parent");
  for (let d = path; d !== dirname(d); d = dirname(d)) {
    if (existsSync(join(d, ".git"))) throw Error("Keep vectors outside a checkout");
  }
  const marker = join(path, "consolidation-origin");
  const pin = hash([split, origin]);
  if (create && !existsSync(path)) {
    mkdirSync(path, { mode: 0o700 });
    writeFileSync(marker, pin, { flag: "wx", mode: 0o600 });
  }
  for (const file of [path, marker]) {
    const stat = lstatSync(file);
    if (
      realpathSync(file) !== file ||
      !callerOwns(stat) ||
      !modeLacks(stat, 0o077) ||
      (file === path ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
    )
      throw Error("Expected private cache");
  }
  if (readFileSync(marker, "utf8") !== pin) throw Error("Another history's cache");
  return path;
}
