// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { recordReadings, verifiedReadings } from "../../../brain-life/reader-receipt.mts";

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
  expect(verifiedReadings(file, key)).toEqual(submission);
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
  expect(verifiedReadings(file, key)).toEqual(submission);
  expect(() => recordReadings(dir, "b".repeat(64), "answer", submission)).toThrow(/EEXIST/);
  expect(verifiedReadings(file, key)).toEqual(submission);
});
