// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Reading } from "./cold-score.mjs";

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function load(file: string) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Only the replay path writes a receipt, after checking every dry run,
 * attempt, recorded event and response against the exact input. A legacy
 * aggregate may be retained only if it matches that replay. */
export function recordReadings(
  root: string,
  packetSha256: string,
  stage: string,
  items: unknown[],
) {
  if (!["answer", "verify"].includes(stage) || !/^[0-9a-f]{64}$/.test(packetSha256))
    throw Error("Invalid reader receipt");
  const file = join(root, "answer.json");
  const receipt = join(root, "answer-proof.json");
  const value = { items };
  const write = (name: string, obj: unknown) =>
    writeFileSync(name, JSON.stringify(obj, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  if (existsSync(file)) {
    if (digest(load(file)) !== digest(value)) throw Error("Mismatched aggregate answers");
  } else write(file, value);
  write(receipt, { packetSha256, stage, answerSha256: digest(value) });
}

/** Bind answers before forming a judge request, including when the same
 * question IDs occur under different evidence budgets or passage order. */
export function verifiedReadings(file: string, packetSha256: string): Reading[] {
  if (basename(file) !== "answer.json") throw Error("Use the reader's answer.json");
  const receipt = load(join(dirname(file), "answer-proof.json"));
  const value = load(file);
  if (
    !Array.isArray(value.items) ||
    !["answer", "verify"].includes(receipt.stage) ||
    !/^[0-9a-f]{64}$/.test(packetSha256) ||
    receipt.packetSha256 !== packetSha256 ||
    receipt.answerSha256 !== digest(value)
  )
    throw Error("Reader answers do not match this packet");
  return value.items;
}
