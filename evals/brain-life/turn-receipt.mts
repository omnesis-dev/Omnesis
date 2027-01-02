// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Wiki and search-planning turns. The isolated reader and grader have
 * their own protocol for recording both successful and failed exits. */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { callerOwns } from "./private-stat.mjs";

const file = "turn-completion.json";
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type Meta = { fingerprint: string };
export const turnReservation = (meta: Meta) => ({ ...meta, exitProtocol: "success-v1" });

function bytes(dir: string, name: string) {
  const path = join(dir, name);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || !callerOwns(stat) || stat.size > 32 * 1024 * 1024)
    throw Error("Invalid model turn artifact");
  return readFileSync(path);
}
const read = (dir: string, name: string): unknown => JSON.parse(bytes(dir, name).toString("utf8"));

function completion(dir: string, meta: Meta) {
  return {
    sha256: hash(
      JSON.stringify([
        turnReservation(meta),
        hash(bytes(dir, "answer.json")),
        hash(bytes(dir, "events.jsonl")),
      ]),
    ),
  };
}

/** Call only after the invocation has returned successfully. A CLI can
 * flush a complete-looking answer and event log before exiting nonzero. */
export function recordTurnSuccess(dir: string, meta: Meta) {
  if (!same(read(dir, "attempt.json"), turnReservation(meta)))
    throw Error("Changed turn reservation");
  writeFileSync(join(dir, file), JSON.stringify(completion(dir, meta)) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
}

export function verifyTurnSuccess(
  dir: string,
  meta: Meta,
  stage: "writer" | "review" | { plan: Record<string, string[]> },
  skip = false,
) {
  const attempt = read(dir, "attempt.json");
  const marked = !!lstatSync(join(dir, file), { throwIfNoEntry: false });
  if (skip) {
    if (marked || !same(attempt, meta)) throw Error("Mismatched skipped turn");
    return;
  }
  if (same(attempt, turnReservation(meta))) {
    if (!marked || !same(read(dir, file), completion(dir, meta)))
      throw Error("Mismatched or missing model completion");
    return;
  }
  // Replay legacy runs only when they already reached publication.
  // A new live turn always reserves the new format, even on an old dry run.
  if (marked || !same(attempt, meta))
    throw Error(`Stale ${typeof stage === "string" ? stage : "plan"} attempt`);
  if (typeof stage === "object") {
    if (!same(read(dir, "plan.json"), stage.plan)) throw Error("Changed legacy plan");
    return;
  }
  const published = read(dir, "result.json");
  if (
    !published ||
    typeof published !== "object" ||
    Array.isArray(published) ||
    !("fingerprint" in published) ||
    published.fingerprint !== meta.fingerprint
  )
    throw Error("Incomplete legacy publication");
}
