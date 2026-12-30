// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import {
  gradeProof,
  proofPairs,
  requestFor,
  scheduleProofs,
  proofScore,
} from "../../../brain-life/stages/proof.mts";

const records = proofPairs();
it("has balanced minimal contrasts and no paired key, rationale or expected answer in a model packet", () => {
  expect(new Set(records.map((p) => p.language)).size).toBe(7);
  expect(records.filter((x) => x.yes.length === 2)).toHaveLength(23);
  const jobs = scheduleProofs(records);
  expect(jobs).toHaveLength(192);
  expect(jobs.map((j) => j.order)).toEqual(
    scheduleProofs(records.toReversed()).map((j) => j.order),
  );
  const byArm = (arm) =>
    jobs
      .filter((j) => j.arm === arm)
      .map((j) => j.unit.request.inputHash)
      .sort();
  expect(byArm("current")).toEqual(byArm("challenge"));
  expect(new Set(byArm("challenge")).size).toBe(96);
  for (const { arm, unit } of jobs) {
    const { input, request, key } = unit;
    const record = records.find((r) => r.key === key);
    const packet = JSON.parse(input.slice(input.lastIndexOf("\n") + 1));
    expect(packet.claim).toEqual(record.claim);
    expect(packet.context).toEqual(record.context);
    expect(input).not.toContain(record.why);
    for (const k of ["key", "yes", "no", "why", "skill", "side", "expected"])
      expect(packet).not.toHaveProperty(k);
    expect(request.requiredParts.length).toBe(unit.joint ? 2 : 0);
    expect([...request.segments.values()]).toEqual(record[unit.side].map((s) => s.quote));
    if (arm === "current") expect(input).toBe(request.prompt);
  }
});
it("does not let a counterexample or missing support record certify the claim", () => {
  const request = requestFor(
    records.find((x) => x.yes.length === 2),
    "yes",
  );
  const evidenceSegments = [...request.segments.keys()];
  const proof = {
    witnessSet: request.witnessSet,
    contentInContext: { verdict: "supported", evidenceSegments, reason: "Both clauses" },
    placementSupport: { verdict: "not_applicable", evidenceSegments: [], reason: "Generic" },
  };
  const part = {
    obligation: "content",
    asserted: "Opening",
    licensed: "Opening",
    evidenceSegments,
    exception: null,
    relation: "established",
  };
  const check = (checks) => gradeProof("challenge", request, { ...proof, checks });
  expect(gradeProof("current", request, proof)).toBe("yes");
  expect(gradeProof("challenge", request, proof)).toBe("invalid");
  expect(check([part])).toBe("yes");
  expect(check([{ ...part, exception: "Another event" }])).toBe("no");
  expect(check([{ ...part, relation: "still_open" }])).toBe("no");
  for (const ids of [
    [],
    evidenceSegments.slice(1),
    ["s5000"],
    [...evidenceSegments, ...evidenceSegments],
  ])
    expect(check([{ ...part, evidenceSegments: ids }])).toBe("invalid");
  expect(gradeProof("challenge", request, { ...proof, checks: [part], witnessSet: "other" })).toBe(
    "invalid",
  );
  expect(
    gradeProof("challenge", request, {
      ...proof,
      checks: [part],
      placementSupport: { ...proof.placementSupport, verdict: "supported", evidenceSegments },
    }),
  ).toBe("invalid");
  expect(
    gradeProof("challenge", request, {
      ...proof,
      checks: [part],
      contentInContext: { ...proof.contentInContext, evidenceSegments: evidenceSegments.slice(1) },
    }),
  ).toBe("invalid");
});
it("scores pairs only when the same example wins on both sides", () => {
  const outcomes = [
    ["a01", "yes", "yes"],
    ["a01", "no", "invalid"],
    ["a02", "yes", "missing"],
    ["a02", "no", "no"],
    ["a03", "yes", "yes"],
    ["a03", "no", "no"],
    ["a04", "yes", "no"],
    ["a04", "no", "yes"],
  ].map(([key, side, judgment]) => ({
    key,
    side,
    judgment,
    input: 3,
    output: 5,
    hits: 2,
    bytes: 3,
  }));
  expect(proofScore(outcomes)).toMatchObject({
    assigned: 8,
    pairs: 1,
    acceptedTrue: 2,
    rejectedFalse: 2,
    acceptedFalse: 1,
    invalid: 1,
    missing: 1,
    output: 40,
  });
});
