// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { packetId, reader } from "../../../brain-life/sleep/reader.mts";
import { adapt, run } from "../../../brain-life/decision-read.mts";

const at = "2028-07-23T13:23:00Z";
const item = reader(
  "unseen",
  "What is the plan?",
  [{ id: "one", updated: at, title: "Show", content: "Topaz, at ten." }],
  at,
);
const control = { ...item, id: packetId(item) };
const reply = { answer: "Topaz", citations: [{ record: 1, quote: "Topaz, at ten." }] };
it("changes only field order in the first ablation and preserves the complete delivery in both", () => {
  const a = adapt(control, "cite"),
    b = adapt(control, "matrix");
  expect(a.system).toBe(control.system);
  expect(a.input).toBe(control.input);
  expect(b.input).toBe(control.input);
  expect(a.schema.required).toEqual(["citations", "answer"]);
  expect(b.schema.required).toEqual(["citations", "options", "answer"]);
  expect(a.schema.properties).toEqual(control.schema.properties);
  expect(new Set([control.id, a.id, b.id]).size).toBe(3);
  for (const packet of [a, b]) expect(packet.id).toBe(packetId(packet));
  expect(a.validate(reply)).toEqual(reply);
  expect(b.validate({ ...reply, options: [{ name: "Topaz", status: "fits" }] })).toEqual(reply);
});
it("rejects missing rows, repeated options, a mutated source, and shape changes to the answer", () => {
  const b = adapt(control, "matrix");
  const row = { name: "Coral", status: "ruled_out" };
  for (const proposal of [
    reply,
    { ...reply, options: [row, row] },
    { ...reply, options: [row], bogus: [] },
    { ...reply, options: [row], answer: "" },
    { ...reply, options: [row], citations: [{ record: 0, quote: "bad" }] },
  ])
    expect(() => b.validate(proposal)).toThrow();
  expect(() => adapt({ ...control, input: "new" }, "cite")).toThrow();
});
it("cannot call a model in CI or tests", async () => {
  await expect(
    run(["matrix", "all", "/a", "/b", "/c", "live", "dev", "/d", "/guard"], { CI: "true" }),
  ).rejects.toThrow(/Manual/);
});

it("can veto an unproved decision without promoting a different answer", () => {
  const rows = [
    { id: "a", updated: at, title: "Hall", content: "We must arrive before eleven." },
    { id: "b", updated: at, title: "Slots", content: "Topaz opens at ten. Zircon opens at noon." },
  ];
  const original = reader("", "Which slot?", rows, at);
  const p = adapt({ ...original, id: packetId(original) }, "elim");
  const citations = rows.map(({ content }, i) => ({ record: i + 1, quote: content }));
  const fit = { name: "Topaz", status: "fits", witness: 1, condition: "before eleven" };
  const no = { ...fit, name: "Zircon", status: "ruled_out" };
  const proposed = { citations, offer: 2, options: [fit, no], answer: "Topaz" };
  expect(p.input).toEqual(original.input);
  expect(p.schema.required).toEqual(["citations", "offer", "options", "answer"]);
  expect(p.validate(proposed)).toEqual({ citations, answer: "Topaz" });
  for (const row of [
    { options: [fit] },
    { options: [fit, { ...no, name: "Ruby" }] },
    { options: [fit, { ...no, status: "unresolved" }] },
    { options: [fit, { ...no, condition: "after noon" }] },
    { options: [fit, { ...no, witness: 2, condition: "at noon" }] },
    { options: [fit, { ...no, witness: 0, condition: "" }] },
    { options: [fit, { ...no, status: "fits" }] },
    { offer: 1 },
    { citations: [citations[1]] },
    { citations: [citations[0], { record: 2, quote: "Topaz opens at ten." }] },
    { citations: [{ record: 1, quote: "We moved to before eleven." }, citations[1]] },
    { answer: "Zircon" },
    { answer: "UNKNOWN" },
  ])
    expect(p.validate({ ...proposed, ...row }).answer).toBe("UNKNOWN");
  expect(() => p.validate({ ...proposed, options: [fit, { ...fit, name: "TOPAZ" }] })).toThrow();
});
