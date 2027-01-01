// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { z } from "zod";
import { toolInputJsonSchema } from "@omnesis/agent";
import { actions } from "../../../brain-life/open/actions.mts";

const original = z.strictObject({
  title: z.string().min(2),
  inputVersions: z.record(z.string(), z.union([z.string(), z.number().int().nonnegative()])),
  attribution: z.string().nullable().optional(),
  claims: z.array(
    z.strictObject({ text: z.string(), validUntil: z.number().nullable().optional() }),
  ),
  deadline: z.unknown().optional(),
});
const provided = {
  function: { name: "knowledge_save", parameters: toolInputJsonSchema(original) },
};
const plan = actions([provided]);
const text = 'The note reads "seven", with a backslash \\ and a newline\n.';
function packed(overrides = {}) {
  return JSON.stringify({
    next: {
      tool: "knowledge_save",
      arguments: {
        title: "Loan terms",
        inputVersions: {
          entriesByKey: [
            { key: "source:blue", value: "rev-9" },
            { key: "wiki:green", value: 2 },
          ],
        },
        attribution: null,
        claims: [
          { text, validUntil: { setNull: "yes" } },
          { text: "Still current", validUntil: null },
        ],
        deadline: { type: "by", date: "2030-01-03", note: null },
        ...overrides,
      },
    },
  });
}
const silent = () => {};
it("carries quoted text, version maps and optional clears through a single JSON parse", () => {
  expect(z.fromJSONSchema(plan.schema).safeParse(JSON.parse(packed())).success).toBe(true);
  const next = plan.read(packed(), silent);
  expect(next).toEqual({
    kind: "tool",
    name: "knowledge_save",
    args: {
      title: "Loan terms",
      inputVersions: { "source:blue": "rev-9", "wiki:green": 2 },
      claims: [{ text, validUntil: null }, { text: "Still current" }],
      deadline: { type: "by", date: "2030-01-03" },
    },
  });
  expect(original.safeParse(next.args).success).toBe(true);
  expect(
    plan.read(packed({ deadline: null, attribution: { setNull: "yes" } }), silent).args,
  ).toMatchObject({ attribution: null });
  expect(plan.read(packed({ deadline: "tomorrow" }), silent).args.deadline).toBe("tomorrow");
});
it("keeps malformed, contradictory and unoffered actions out of the gateway", () => {
  for (const [input, stage] of [
    ["{", "action-json"],
    [JSON.stringify({ next: { tool: "knowledge_save", arguments: "{}" } }), "action-envelope"],
    [JSON.stringify({ next: { tool: "knowledge_edit", arguments: {} } }), "unauthorized-tool"],
    [packed({ claims: [], title: "x" }), "action-arguments"],
    [packed({ unexpected: true }), "action-arguments"],
    [packed({ inputVersions: { entriesByKey: [{ key: "a", value: -1 }] } }), "action-arguments"],
    [
      packed({
        inputVersions: {
          entriesByKey: [
            { key: "a", value: 1 },
            { key: "a", value: 1 },
          ],
        },
      }),
      "action-map",
    ],
    [packed({ inputVersions: { entriesByKey: [{ key: "__proto__", value: "a" }] } }), "action-map"],
  ]) {
    const phases = [];
    expect(() => plan.read(input, (s) => phases.push(s))).toThrow();
    expect(phases.at(-1)).toBe(stage);
  }
});
it("refuses a new open shape or an ambiguous transport field before reserving a turn", () => {
  for (const child of [
    { setNull: { type: "string" } },
    { entriesByKey: { type: "object" } },
    { unbounded: {} },
  ]) {
    expect(() =>
      actions([{ function: { name: "tool", parameters: { type: "object", properties: child } } }]),
    ).toThrow();
  }
});
