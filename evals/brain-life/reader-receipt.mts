// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { SpawnSyncReturns } from "node:child_process";
import type { Reading } from "./cold-score.mjs";

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function load(file: string) {
  return JSON.parse(readFileSync(file, "utf8"));
}
const write = (name: string, obj: unknown) =>
  writeFileSync(name, JSON.stringify(obj, null, 2) + "\n", { flag: "wx", mode: 0o600 });

type Scope = {
  id: string;
  packetSha256: string;
  attempt: { model: string; stage: string; count: number; fingerprint: string };
};

// New attempts require a terminal receipt. Without this distinction a
// child that produced a valid answer and then crashed could look identical
// to a successful run recorded before exit tracking.
const reservation = (scope: Scope) => ({ ...scope.attempt, outcome: digest(scope) });
export function reserveModelAttempt(dir: string, scope: Scope) {
  write(join(dir, "attempt.json"), reservation(scope));
}
function successReceipt(dir: string, scope: Scope) {
  return {
    sha256: digest([
      scope,
      load(join(dir, "answer.json")),
      readFileSync(join(dir, "events.jsonl"), "utf8"),
    ]),
  };
}
export function recordModelSuccess(dir: string, scope: Scope) {
  write(join(dir, "completion.json"), successReceipt(dir, scope));
}

// The CLI may fail before a turn starts, after it produced an answer, or
// without a terminal event. None is evidence of a completed, failed turn.
function failedTurn(output: string) {
  try {
    const events = output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    if (events[0]?.type === "thread.started") events.shift();
    if (events.shift()?.type !== "turn.started" || events.pop()?.type !== "turn.failed")
      return false;
    return events.every(
      (event) =>
        event.type === "error" ||
        (["item.started", "item.completed"].includes(event.type) &&
          event.item?.type === "reasoning"),
    );
  } catch {
    return false;
  }
}

function failureReceipt(dir: string, scope: Scope, status: number) {
  const { id, attempt } = scope;
  const events = readFileSync(join(dir, "events.jsonl"), "utf8");
  const stderr = readFileSync(join(dir, "stderr.log"), "utf8");
  const answer = lstatSync(join(dir, "answer.json"), { throwIfNoEntry: false });
  if (
    !Number.isInteger(status) ||
    status < 1 ||
    status > 255 ||
    !["answer", "verify", "grade", "points"].includes(attempt.stage) ||
    attempt.count !== 1 ||
    digest(load(join(dir, "dry.json"))) !== digest(attempt) ||
    digest(load(join(dir, "attempt.json"))) !== digest(reservation(scope)) ||
    !failedTurn(events) ||
    (answer && (!answer.isFile() || answer.size !== 0))
  )
    throw Error("Unconfirmed or ambiguous model failure");
  return {
    id,
    stage: attempt.stage,
    status,
    sha256: digest([scope, status, events, stderr, !!answer]),
  };
}
export type ModelFailure = ReturnType<typeof failureReceipt>;

/** Only an observed nonzero exit can create this marker. A replay never
 * infers a failure from an absent answer, even when the logs look final. */
export function recordModelFailure(
  dir: string,
  scope: Scope,
  run: Pick<SpawnSyncReturns<string>, "pid" | "status" | "signal" | "error" | "stdout" | "stderr">,
) {
  if (
    !(run.pid > 0) ||
    run.error ||
    run.signal !== null ||
    run.status === null ||
    readFileSync(join(dir, "events.jsonl"), "utf8") !== run.stdout ||
    readFileSync(join(dir, "stderr.log"), "utf8") !== run.stderr
  )
    throw Error("Model launch or exit could not be verified");
  write(join(dir, "failure.json"), failureReceipt(dir, scope, run.status));
}

export function verifiedModelFailure(dir: string, scope: Scope) {
  const attempt = load(join(dir, "attempt.json"));
  const path = join(dir, "failure.json"),
    completed = join(dir, "completion.json");
  const failed = existsSync(path),
    succeeded = existsSync(completed);
  if (attempt.outcome === undefined && !failed && !succeeded) return;
  if (digest(attempt) !== digest(reservation(scope))) throw Error("Changed model attempt");
  if (failed === succeeded) throw Error("Missing or ambiguous model exit");
  if (succeeded) {
    if (digest(load(completed)) !== digest(successReceipt(dir, scope)))
      throw Error("Changed completed turn");
    return;
  }
  const stored = load(path);
  const receipt = failureReceipt(dir, scope, stored.status);
  if (digest(receipt) !== digest(stored)) throw Error("Changed model failure receipt");
  return receipt;
}

/** Only the replay path writes a receipt, after checking every dry run,
 * attempt, recorded event and response against the exact input. A legacy
 * aggregate may be retained only if it matches that replay. */
export function recordReadings(
  root: string,
  packetSha256: string,
  stage: string,
  items: unknown[],
  modelFailures: ModelFailure[] = [],
) {
  if (!["answer", "verify"].includes(stage) || !/^[0-9a-f]{64}$/.test(packetSha256))
    throw Error("Invalid reader receipt");
  const file = join(root, "answer.json");
  const receipt = join(root, "answer-proof.json");
  const value = { items, ...(modelFailures.length ? { modelFailures } : {}) };
  if (existsSync(file)) {
    if (digest(load(file)) !== digest(value)) throw Error("Mismatched aggregate answers");
  } else write(file, value);
  write(receipt, { packetSha256, stage, answerSha256: digest(value) });
}

/** Bind answers before forming a judge request, including when the same
 * question IDs occur under different evidence budgets or passage order. */
export function verifiedReadings(
  file: string,
  packetSha256: string,
): { items: Reading[]; modelFailures: ModelFailure[] } {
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
  const failures: ModelFailure[] = value.modelFailures ?? [];
  if (
    !Array.isArray(failures) ||
    new Set(failures.map((f) => f.id)).size !== failures.length ||
    failures.some(
      (f) => f.stage !== receipt.stage || value.items.some((item: Reading) => item.id === f.id),
    )
  )
    throw Error("Conflicting reader outcomes");
  return { items: value.items, modelFailures: failures };
}

/** Older development grades can be replayed as recorded. A shared prompt
 * would let one cutoff, paired wording or reference answer reveal another. */
export function requireIndependentCases(
  split: string,
  probes: readonly { asOf?: string; holdout?: boolean }[],
  isolated: boolean,
  mode: string,
) {
  const heldOut = split.endsWith("holdout");
  if (probes.some((p) => !!p.holdout !== heldOut)) throw Error("Inconsistent held-out split");
  if (
    !isolated &&
    (heldOut ||
      split.startsWith("stream-pressure-") ||
      (mode !== "rescore" && probes.some((p) => p.asOf !== undefined)))
  )
    throw Error("Use one independent question at a time");
}
