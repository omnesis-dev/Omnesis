// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { parseTurn } from "../../../brain-life/luna.mts";
import {
  recordTurnSuccess,
  turnReservation,
  verifyTurnSuccess,
} from "../../../brain-life/turn-receipt.mts";
import {
  recordReadings,
  verifiedReadings,
  recordModelFailure,
  reserveModelAttempt,
  recordModelSuccess,
  verifiedModelFailure,
  requireIndependentCases,
} from "../../../brain-life/reader-receipt.mts";

it("preserves a single terminal answer after the CLI reconnects before starting any items", () => {
  const began = [{ type: "thread.started" }, { type: "turn.started" }];
  const notice = {
    type: "error",
    message: "Reconnecting... 2/5 (stream disconnected before completion: connection closed)",
  };
  const output = { type: "item.completed", item: { type: "agent_message", text: "ok" } };
  const end = {
    type: "turn.completed",
    usage: { input_tokens: 101, cached_input_tokens: 80, output_tokens: 5 },
  };
  const read = (...rows) =>
    parseTurn([...began, ...rows].map((row) => JSON.stringify(row)).join("\n"));
  expect(read(notice, output, end)).toEqual({
    text: "ok",
    inputTokens: 21,
    cachedTokens: 80,
    outputTokens: 5,
  });
  for (const sequence of [
    [notice, output],
    [notice, output, { type: "turn.failed" }],
    [notice, { type: "turn.started" }, output, end],
    [notice, output, output, end],
    [notice, output, end, notice],
    [output, notice, end],
    [{ type: "error", message: "fatal" }, output, end],
    [{ type: "item.started", item: { type: "command_execution" } }, notice, output, end],
    [notice, output, { ...end, usage: { ...end.usage, cached_input_tokens: 102 } }],
  ])
    expect(() => read(...sequence)).toThrow();
});

const key = "a".repeat(64);
const submission = [{ id: "awning", quotes: [], answer: "No record", decision: "insufficient" }];

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "reading-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, "answer.json") };
}

it.each(["answer", "verify"])("only accepts the exact packet and aggregate for %s", (stage) => {
  const { dir, file } = scratch();
  recordReadings(dir, key, stage, submission);
  expect(verifiedReadings(file, key)).toEqual({ items: submission, modelFailures: [] });
  expect(() => verifiedReadings(file, "b".repeat(64))).toThrow(/packet/);
  writeFileSync(file, JSON.stringify({ items: [{ ...submission[0], answer: "Red" }] }));
  expect(() => verifiedReadings(file, key)).toThrow(/packet/);
  expect(() => recordReadings(dir, key, stage, submission)).toThrow(/aggregate/);
});

it("keeps legacy answer bytes intact when a full replay matches and refuses a second binding", () => {
  const { dir, file } = scratch();
  const bytes = JSON.stringify({ items: submission });
  writeFileSync(file, bytes);
  expect(() => verifiedReadings(file, key)).toThrow();
  expect(() => recordReadings(dir, key, "answer", [])).toThrow(/aggregate/);
  recordReadings(dir, key, "answer", submission);
  expect(readFileSync(file, "utf8")).toEqual(bytes);
  expect(verifiedReadings(file, key).items).toEqual(submission);
  expect(() => recordReadings(dir, "b".repeat(64), "answer", submission)).toThrow(/EEXIST/);
  expect(verifiedReadings(file, key).items).toEqual(submission);
});

const events = (types) => types.map((type) => JSON.stringify({ type })).join("\n") + "\n";

it.each(["plan", "select", "follow", "refine"])(
  "binds the %s exit to the assignment, answer and event log before publication",
  (stage) => {
    const { dir, file } = scratch();
    const meta = { stage, count: 1, fingerprint: key };
    const plan = { awning: ["A"] };
    const answer = JSON.stringify({ items: [{ id: "awning", subjects: plan.awning }] });
    const eventPath = join(dir, "events.jsonl");
    const log =
      events(["thread.started", "turn.started"]) +
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: answer } }) +
      "\n" +
      JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 20, cached_input_tokens: 0, output_tokens: 8 },
      }) +
      "\n";
    const attempt = join(dir, "attempt.json");
    const published = join(dir, "plan.json");
    writeFileSync(attempt, JSON.stringify(turnReservation(meta)));
    writeFileSync(file, answer);
    writeFileSync(eventPath, log);
    expect(parseTurn(log.trim()).text).toBe(answer);
    const verify = () => verifyTurnSuccess(dir, meta, { plan });
    expect(verify).toThrow(/completion/);
    recordTurnSuccess(dir, meta);
    expect(verify).not.toThrow();
    expect(() => recordTurnSuccess(dir, meta)).toThrow(/EEXIST/);
    expect(() => verifyTurnSuccess(dir, { ...meta, count: 2 }, { plan })).toThrow();
    for (const [path, text] of [
      [file, answer],
      [eventPath, log],
    ]) {
      writeFileSync(path, text + "\n");
      expect(verify).toThrow(/completion/);
      writeFileSync(path, text);
    }
    writeFileSync(attempt, JSON.stringify(meta));
    expect(verify).toThrow();
    rmSync(join(dir, "turn-completion.json"));
    expect(verify).toThrow();
    writeFileSync(published, JSON.stringify({ awning: ["B"] }));
    expect(verify).toThrow(/legacy plan/);
    writeFileSync(published, JSON.stringify(plan));
    expect(verify).not.toThrow();
    writeFileSync(attempt, JSON.stringify(turnReservation(meta)));
    expect(verify).toThrow(/completion/);
  },
);

function failedCase(
  stage = "answer",
  stdout = events(["thread.started", "turn.started", "error", "turn.failed"]),
) {
  const { dir, file } = scratch();
  const attempt = { model: "scripted", stage, count: 1, fingerprint: "c".repeat(64) };
  const scope = { id: "lost", packetSha256: key, attempt };
  const run = { pid: 42, status: 1, signal: null, stdout, stderr: "sensitive CLI detail" };
  writeFileSync(join(dir, "dry.json"), JSON.stringify(attempt));
  reserveModelAttempt(dir, scope);
  writeFileSync(join(dir, "events.jsonl"), stdout);
  writeFileSync(join(dir, "stderr.log"), run.stderr);
  return { dir, file, scope, run };
}

it.each(["answer", "verify", "grade", "points"])(
  "retains a proven %s failure without an invisible retry or log disclosure",
  (stage) => {
    const { dir, file, scope, run } = failedCase(stage);
    expect(() => verifiedModelFailure(dir, scope)).toThrow(/Missing/);
    recordModelFailure(dir, scope, run);
    const failure = verifiedModelFailure(dir, scope);
    expect(failure).toMatchObject({ id: "lost", stage, status: 1 });
    expect(JSON.stringify(failure)).not.toContain(run.stderr);
    expect(() => recordModelFailure(dir, scope, run)).toThrow(/EEXIST/);
    expect(() => verifiedModelFailure(dir, { ...scope, id: "changed" })).toThrow(/Changed/);
    expect(() => verifiedModelFailure(dir, { ...scope, packetSha256: "d".repeat(64) })).toThrow(
      /Changed/,
    );
    expect(() =>
      verifiedModelFailure(dir, { ...scope, attempt: { ...scope.attempt, model: "other" } }),
    ).toThrow();
    if (stage === "answer" || stage === "verify") {
      const aggregate = scratch();
      recordReadings(aggregate.dir, key, stage, submission, [failure]);
      expect(verifiedReadings(aggregate.file, key)).toEqual({
        items: submission,
        modelFailures: [failure],
      });
      writeFileSync(aggregate.file, JSON.stringify({ items: submission }));
      expect(() => verifiedReadings(aggregate.file, key)).toThrow();
    }
    writeFileSync(file, "{}");
    expect(() => verifiedModelFailure(dir, scope)).toThrow(/ambiguous/);
  },
);

it("refuses launch errors, interrupted processes, success and conflicting evidence", () => {
  const { dir, scope, run } = failedCase();
  for (const change of [
    { pid: 0 },
    { status: 0 },
    { status: null },
    { signal: "SIGKILL" },
    { error: new Error("spawn") },
    { stdout: "" },
    { stderr: "" },
  ]) {
    expect(() => recordModelFailure(dir, scope, { ...run, ...change })).toThrow();
    expect(() => verifiedModelFailure(dir, scope)).toThrow(/Missing/);
  }
  for (const output of [
    "",
    "bad json",
    events(["turn.failed"]),
    events(["turn.started"]),
    events(["turn.started", "turn.completed", "turn.failed"]),
    events(["turn.started", "turn.failed", "turn.started", "turn.failed"]),
    events(["turn.started"]) +
      JSON.stringify({ type: "item.completed", item: { type: "agent_message" } }) +
      "\n" +
      events(["turn.failed"]),
  ]) {
    const bad = failedCase("grade", output);
    expect(() => recordModelFailure(bad.dir, bad.scope, bad.run)).toThrow(/ambiguous/);
  }
});

it("requires a clean exit for new answers even when the turn looked complete", () => {
  const { dir, file, scope, run } = failedCase(
    "answer",
    events(["turn.started", "turn.completed"]),
  );
  writeFileSync(file, JSON.stringify({ items: submission }));
  expect(() => recordModelFailure(dir, scope, run)).toThrow(/ambiguous/);
  expect(() => verifiedModelFailure(dir, scope)).toThrow(/Missing/);
  expect(() => reserveModelAttempt(dir, scope)).toThrow(/EEXIST/);
  recordModelSuccess(dir, scope);
  expect(verifiedModelFailure(dir, scope)).toBeUndefined();
  writeFileSync(join(dir, "failure.json"), "{}");
  expect(() => verifiedModelFailure(dir, scope)).toThrow(/ambiguous/);
  rmSync(join(dir, "failure.json"));
  writeFileSync(file, JSON.stringify({ items: [] }));
  expect(() => verifiedModelFailure(dir, scope)).toThrow(/Changed/);
  rmSync(join(dir, "completion.json"));
  expect(() => verifiedModelFailure(dir, scope)).toThrow(/Missing/);
  // Legacy success is still subject to the original event/answer replay.
  writeFileSync(join(dir, "attempt.json"), JSON.stringify(scope.attempt));
  expect(verifiedModelFailure(dir, scope)).toBeUndefined();
});

it("binds an empty output file, the exact logs and the nonzero exit to the attempt", () => {
  for (const name of [
    "events.jsonl",
    "stderr.log",
    "dry.json",
    "attempt.json",
    "failure.json",
    "answer.json",
  ]) {
    const { dir, file, scope, run } = failedCase();
    writeFileSync(file, "");
    recordModelFailure(dir, scope, run);
    expect(verifiedModelFailure(dir, scope)).toBeDefined();
    const path = join(dir, name);
    if (name === "answer.json") rmSync(path);
    else if (name === "failure.json")
      writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), status: 2 }));
    else writeFileSync(path, name === "events.jsonl" ? run.stdout + "\n" : "{}");
    expect(() => verifiedModelFailure(dir, scope)).toThrow();
  }
});

it("isolates every holdout stage and new dated grades, retaining earlier development replay", () => {
  const check =
    (split, probe, mode = "live", isolated = false) =>
    () =>
      requireIndependentCases(split, [probe], isolated, mode);
  expect(check("holdout", { holdout: true })).toThrow(/independent/);
  expect(check("holdout", { holdout: true }, "rescore")).toThrow(/independent/);
  expect(check("holdout", { holdout: true }, "live", true)).not.toThrow();
  expect(check("dev", { holdout: true }, "live", true)).toThrow(/split/);
  expect(check("stream-dev", { asOf: "2026-01-23" })).toThrow(/independent/);
  expect(check("stream-dev", { asOf: "2026-01-23" }, "rescore")).not.toThrow();
  expect(check("stream-pressure-dev", {}, "rescore")).toThrow(/independent/);
  expect(check("dev", {})).not.toThrow();
});
