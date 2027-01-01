// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import {
  assignments,
  examples,
  reframe,
  schema,
} from "../../../brain-life/stages/source-order.mts";
import { proofPairs, requestFor } from "../../../brain-life/stages/proof.mts";

const packet = (s) => JSON.parse(s.slice(s.lastIndexOf("\n") + 1));
it("compares like requests, with no authors' explanations or side information", () => {
  const dev = [...examples("pilot"), ...examples("replica")];
  expect(dev.toSorted((a, b) => a.key.localeCompare(b.key))).toEqual(
    proofPairs().toSorted((a, b) => a.key.localeCompare(b.key)),
  );
  const transfer = examples("transfer");
  expect(transfer.filter((r) => r.yes.length === 2)).toHaveLength(22);
  expect(new Set(transfer.map((r) => r.language)).size).toBe(7);
  expect(transfer.filter((r) => r.yes.every((p, i) => p.quote === r.no[i].quote))).toHaveLength(23);
  for (const study of ["pilot", "replica", "transfer"]) {
    const rows = examples(study);
    const jobs = assignments(study);
    expect(jobs.length).toBe(study === "transfer" ? 192 : 144);
    expect(new Set(jobs.map((j) => j.order)).size).toBe(jobs.length);
    const refs = new Set(jobs.map((j) => j.unit.request.inputHash));
    expect(refs.size).toBe(rows.length * 2);
    for (const arm of new Set(jobs.map((j) => j.arm))) {
      expect(
        new Set(jobs.filter((j) => j.arm === arm).map((j) => j.unit.request.inputHash)),
      ).toEqual(refs);
    }
    for (const { arm, unit } of jobs) {
      const { input, key, request, side } = unit;
      const row = rows.find((r) => r.key === key);
      const frame = packet(input);
      expect(input).not.toContain(row.why);
      expect(frame).toEqual({ ...packet(request.prompt), evidence: frame.evidence });
      const pieces = frame.evidence.evidenceParts ?? [frame.evidence];
      expect(pieces).toHaveLength(row[side].length);
      expect([...request.segments.values()]).toEqual(row[side].map((p) => p.quote));
      const reason = arm === "both" || arm === "reason";
      const inline = arm === "both" || arm === "inline";
      expect(input.includes("Begin each reason")).toBe(reason);
      const form = input.split("\n").at(-2);
      const obj = JSON.parse(form.slice("Schema: ".length, form.indexOf("}. Use each ID") + 1));
      for (const k of ["contentInContext", "placementSupport"]) {
        const keys = Object.keys(obj[k]);
        expect(keys[0]).toBe(reason ? "reason" : "verdict");
        expect(keys).toEqual(Object.keys(schema(arm).properties[k].properties));
      }
      if (arm === "current") expect(input).toBe(request.prompt);
      if (!inline) {
        expect(input.split("\n").at(-1)).toBe(request.prompt.split("\n").at(-1));
        continue;
      }
      const ids = [];
      pieces.forEach(({ sources }, i) => {
        expect(sources).toHaveLength(1);
        const src = sources[0];
        expect(src).not.toHaveProperty("selectedQuotes");
        expect(src).not.toHaveProperty("text");
        const p = row[side][i];
        expect(src.passage[0]).toEqual({ context: p.before });
        expect(src.passage.at(-1)).toEqual({ context: p.after });
        expect(
          src.passage
            .slice(1, -1)
            .map((a) => a.text)
            .join(""),
        ).toBe(p.quote);
        for (const item of src.passage.slice(1, -1)) {
          expect(request.segments.get(item.id)).toBe(item.text);
          ids.push(item.id);
        }
      });
      expect(ids).toEqual([...request.segments.keys()]);
    }
  }
});
it("refuses a changed boundary or a repeated selection", () => {
  const prompt = requestFor(proofPairs()[0], "yes").prompt;
  expect(() => reframe(prompt.replace("Schema: ", "Contract: "), "both")).toThrow();
  const data = packet(prompt);
  const source = (data.evidence.evidenceParts?.[0] ?? data.evidence).sources[0];
  source.text += " " + source.text;
  const ambiguous = prompt.slice(0, prompt.lastIndexOf("\n") + 1) + JSON.stringify(data);
  expect(() => reframe(ambiguous, "inline")).toThrow(/ambiguous/u);
});
