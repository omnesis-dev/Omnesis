// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { describe, expect, it } from "vitest";
import { score, summarize } from "./score.js";

const at = "2027-01-01T00:00:00Z";
const want = { at, evidence: ["a"], subject: "item-1" };
const got = { firedAt: at, observedAt: at, externalIds: ["a"], payload: { ids: ["item-1"] } };
describe("WatchBench outcomes", () => {
  it("pairs overlapping windows without relying on order", () => {
    expect(score([{ at }, want], [got, { ...got, payload: {} }]).pass).toBe(true);
    expect(score([want], [got, got])).toMatchObject({ pass: false, matched: 1, duplicates: 1 });
  });
  it("checks the instant visible, subject and evidence", () => {
    for (const f of [
      { ...got, forced: true },
      { ...got, externalIds: [] },
      { ...got, payload: "item-10" },
      { ...got, observedAt: "2027-01-01T00:00:01Z" },
    ]) {
      expect(score([want], [f])).toMatchObject({
        pass: false,
        matched: 0,
        missed: [want],
        extra: [f],
      });
    }
    expect(
      score([{ ...want, withinMs: 1000 }], [{ ...got, observedAt: "2027-01-01T00:00:01Z" }]).pass,
    ).toBe(true);
  });
  it("counts failed and silent requests, including refusals", () => {
    expect(score([], []).pass).toBe(true);
    expect(score([], [], ["parked"]).pass).toBe(false);
    const row = {
      id: "x",
      tags: [],
      frontier: true,
      sample: 1,
      days: 3,
      variant: "base",
      installed: false,
      compiled: false,
    };
    expect(
      summarize([
        { ...row, ...score([want], [], ["refused"]) },
        { ...row, installed: true, compiled: true, ...score([want], [got]) },
      ]),
    ).toMatchObject({ attempts: 2, exact: 0.5, recall: 0.5, precision: 1 });
  });
});
