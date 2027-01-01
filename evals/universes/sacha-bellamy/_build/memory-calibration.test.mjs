// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { accountsDocuments, accountsQuestions } from "../../../brain-life/transfer/accounts.ts";
import { transferCalibration } from "../../../brain-life/transfer/calibration.ts";
import { editionsDocuments, editionsQuestions } from "../../../brain-life/transfer/editions.ts";
import { tripsDocuments, tripsQuestions } from "../../../brain-life/transfer/trips.ts";
import { yardDocuments, yardQuestions } from "../../../brain-life/transfer/yard.ts";

// Use the four development exports directly. No aggregate pool, model or grader.
const questions = [...accountsQuestions, ...editionsQuestions, ...tripsQuestions, ...yardQuestions];
const documents = [...accountsDocuments, ...editionsDocuments, ...tripsDocuments, ...yardDocuments];
const byId = new Map(documents.map((doc) => [doc.id, doc]));

it("covers exactly the 60 development questions and pins the order of their evidence", () => {
  const ids = questions.map((q) => q.id).sort();
  expect(new Set(ids).size).toBe(60);
  expect(questions.some((q) => q.holdout)).toBe(false);
  expect(Object.keys(transferCalibration).sort()).toEqual(ids);
  // Revisit the authored criteria after a reference edit or locator reorder.
  // The digest excludes the criteria themselves and ignores file ordering.
  const references = questions
    .map(({ id, asOf, kind, question, answer, evidence }) => [
      id,
      asOf,
      kind,
      question,
      answer,
      evidence.map(({ id, anchor }) => [id, anchor]),
    ])
    .sort(([a], [b]) => a.localeCompare(b));
  expect(createHash("sha256").update(JSON.stringify(references)).digest("hex")).toBe(
    "48d6ed33668877eecf699cf32e2308d44323260a385ccd46957e8e67c859cdef",
  );
});

it("ties every evidence index to a visible original and a unique literal locator", () => {
  expect(byId.size).toBe(documents.length);
  for (const q of questions) {
    const { required } = transferCalibration[q.id];
    const used = new Set();
    for (const { anchors } of required) {
      expect(new Set(anchors).size, q.id).toBe(anchors.length);
      for (const n of anchors) {
        expect(Number.isInteger(n) && n >= 0 && n < q.evidence.length, q.id).toBe(true);
        used.add(n);
      }
    }
    expect(used, q.id).toEqual(new Set(q.evidence.keys()));
    for (const { id, anchor } of q.evidence) {
      const doc = byId.get(id);
      expect(doc, q.id).toBeDefined();
      expect(Date.parse(doc.arrived ?? doc.at), q.id).toBeLessThanOrEqual(Date.parse(q.asOf));
      if (doc.deleted) expect(Date.parse(doc.deleted), q.id).toBeGreaterThan(Date.parse(q.asOf));
      expect(anchor.trim(), q.id).not.toBe("");
      expect(doc.body.split(anchor), q.id).toHaveLength(2);
    }
  }
});

it("distinguishes absent facts from ambiguous choices and keeps revisions separate", () => {
  const earlier = new Map();
  for (const q of questions) {
    const entry = transferCalibration[q.id];
    const actions = entry.required.filter((point) => !point.anchors.length);
    if (q.kind === "absent") {
      expect(q.evidence, q.id).toHaveLength(0);
      expect(actions, q.id).toEqual(entry.required);
    } else if (q.kind === "ambiguous") {
      expect(actions, q.id).toHaveLength(1);
      expect(actions[0].claim, q.id).toMatch(/\bask\b/i);
      expect(entry.required.length - actions.length, q.id).toBeGreaterThanOrEqual(2);
    } else {
      expect(actions, q.id).toHaveLength(0);
    }
    const prev = earlier.get(q.question);
    if (prev) {
      expect(q.asOf, q.id).not.toBe(prev.asOf);
      expect(entry.required, q.id).not.toEqual(transferCalibration[prev.id].required);
    }
    earlier.set(q.question, q);
  }
  expect(earlier.size).toBe(51);
});

it("keeps the review criteria independent of generated answers, scores and fixture loaders", () => {
  const source = readFileSync(
    new URL("../../../brain-life/transfer/calibration.ts", import.meta.url),
    "utf8",
  );
  expect(source).not.toMatch(
    /\bimport\b|\brequire\s*\(|\bexport\s+[^\n]*\bfrom\s+["']|\bprocess\.|\bfetch\s*\(/,
  );
  for (const q of questions) {
    const { required, critical } = transferCalibration[q.id];
    expect(required.length, q.id).toBeGreaterThan(0);
    expect(critical.length, q.id).toBeGreaterThan(0);
    const points = [...required.map((p) => p.claim), ...critical];
    expect(new Set(points).size, q.id).toBe(points.length);
    for (const text of points) {
      expect(text.trim(), q.id).not.toBe("");
      expect(text, q.id).not.toContain(q.question);
      expect(text, q.id).not.toContain(q.answer);
      expect(text, q.id).not.toMatch(/\b[a-f0-9]{14}\b/);
    }
  }
});
