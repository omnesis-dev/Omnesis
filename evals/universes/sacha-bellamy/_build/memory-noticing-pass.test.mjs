// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { runNight } from "../../../brain-life/noticing/outcome.mts";
import { settings } from "../../../brain-life/noticing/pass.mts";
import { receipt, evaluate, score } from "../../../brain-life/noticing/outcome-score.mts";

const scene = {
  id: "lens",
  language: "en",
  reason: "The lens will be available for a demonstration.",
  records: ["Lens", "Rack", "Sheet", "Resin"].map((title, i) => ({
    title,
    body: [
      "The lens is ready for collection.",
      "The rack supports three wheels.",
      "The tour requires the lens.",
      "The resin has set.",
    ][i],
    via: "source-" + i,
    id: "line-" + i,
    hours: [93, 30, 99, 7][i],
  })),
  pairs: [["line-0", "line-2"]],
};

test("a scripted night uses both ordinary and expanded menus and scores the stored originals", async () => {
  const cases = [true, false].map((preview) => ({ scene, preview }));
  const entries = [];
  for (const trial of cases) {
    const trace = await runNight(scene.records, trial.preview, AbortSignal.timeout(15000));
    const usage = { input: 100, cached: 5, output: 20, calls: trace.calls };
    entries.push(receipt.parse({ trace, usage }));
    expect(evaluate(trial, trace)).toMatchObject({
      previewed: trial.preview,
      read: true,
      literal: true,
      grounded: true,
      errors: 0,
    });
    const note = trace.saved[0];
    for (const changed of [
      { ...trace, seen: [] },
      { ...trace, listed: false },
      { ...trace, saved: [{ ...note, quotes: note.quotes.slice(1) }] },
      {
        ...trace,
        saved: [{ ...note, quotes: note.quotes.map((q) => ({ ...q, passage: "Unavailable." })) }],
      },
      { ...trace, saved: [{ ...note, citations: [...note.citations, 3] }] },
    ])
      expect(evaluate(trial, changed).grounded).toBe(false);
    expect(() => receipt.parse({ usage: { ...usage, calls: 1 }, trace })).toThrow();
  }
  const quiet = cases.map((t) => ({ ...t, scene: { ...scene, id: "quiet", pairs: [] } }));
  const recorded = score([...cases, ...quiet], [entries[0], undefined, undefined, entries[1]]);
  expect(recorded.preview).toMatchObject({ grounded: 1, interrupted: 1, quiet: 0 });
  expect(recorded.ordinary).toMatchObject({ grounded: 0, interrupted: 1, alarm: 1, quiet: 0 });
  expect(recorded.paired).toMatchObject({ complete: 0, gained: 0, lost: 0, avoided: 0 });
  const abstain = { ...entries[1], trace: { ...entries[1].trace, noted: 0, saved: [] } };
  const paired = score([...cases, ...quiet], [entries[0], abstain, abstain, entries[1]]);
  expect(paired.paired).toEqual({ complete: 2, gained: 1, lost: 0, newAlarm: 0, avoided: 1 });
}, 20000);

test("the manual command needs an explicit study length and admission check", () => {
  const live = ["live", "/out", "/check", "80"];
  expect(settings(live, {})).toMatchObject({ mode: "live", n: 80 });
  for (const env of [{ CI: "true" }, { VITEST: "1" }, { NODE_ENV: "test" }])
    expect(() => settings(live, env)).toThrow();
  for (const cmd of [
    live.slice(0, -1),
    ["live", "/out", "/check", "81"],
    ["live", "/out", "relative", "1"],
    ["dry", "/out", "/check"],
  ])
    expect(() => settings(cmd, {})).toThrow();
});

test("a proposed connection depends on two full reads and an applicable consequence", async () => {
  for (const outcome of ["supported", "uncertain", "none", "duplicate", "decline"]) {
    let calls = 0;
    const trace = await runNight(
      scene.records,
      true,
      AbortSignal.timeout(12000),
      async (_system, input) => {
        const log = JSON.parse(input);
        const tool = log.at(-1);
        const respond = (value) => ({
          text: JSON.stringify(value),
          inputTokens: 0,
          cachedTokens: 0,
          outputTokens: 0,
        });
        if (++calls === 1) {
          expect(tool.name).toBe("observation_list");
          const { openings } = JSON.parse(tool.content).data;
          const id = (title) => openings.find((r) => r.title === title).documentId;
          return respond({
            first: id("Lens"),
            second: id(outcome === "duplicate" ? "Lens" : "Sheet"),
            check: "lens availability",
            inspect: outcome !== "decline",
          });
        }
        expect(tool.name).toBe("fetch_many");
        expect(log.filter((r) => r.role === "tool").map((r) => r.name)).toEqual([
          "observation_list",
          "search_many",
          "fetch_many",
        ]);
        return respond({
          subject: outcome === "uncertain" ? "uncertain" : "applies_to",
          effect: outcome === "none" ? "none" : "dependency",
          quoteFirst: scene.records[0].body,
          quoteSecond: scene.records[2].body,
          summary: "The lens needed for the tour is ready.",
          consequence: "Collect the lens before the tour.",
          save: true,
        });
      },
    );
    const stop = outcome === "decline" || outcome === "duplicate";
    expect(trace).toMatchObject({
      sample: true,
      calls: stop ? 1 : 2,
      searches: stop ? 0 : 1,
      reads: stop ? 0 : 2,
      failed: 0,
      noted: outcome === "supported" ? 1 : 0,
    });
    if (trace.noted) {
      expect(trace.saved[0].citations.toSorted()).toEqual([0, 2]);
      expect(evaluate({ scene, preview: true }, trace)).toMatchObject({
        literal: true,
        grounded: true,
      });
    }
  }
}, 20000);

test("two alternatives require full reads and name the surviving pair", async () => {
  for (const outcome of ["supported", "uncertain", "none", "duplicate", "decline"]) {
    let calls = 0;
    const trace = await runNight(
      scene.records,
      true,
      AbortSignal.timeout(12000),
      async (_system, input) => {
        const log = JSON.parse(input);
        const tool = log.at(-1);
        const respond = (value) => ({
          text: JSON.stringify(value),
          inputTokens: 0,
          cachedTokens: 0,
          outputTokens: 0,
        });
        if (++calls === 1) {
          expect(tool.name).toBe("observation_list");
          const { sample: openings } = JSON.parse(tool.content);
          const id = (title) => openings.find((r) => r.title === title).number;
          return respond({
            links:
              outcome === "decline"
                ? []
                : [
                    ...(outcome === "supported"
                      ? [
                          {
                            first: id("Rack"),
                            second: id("Resin"),
                            check: "parts",
                            change: "batch",
                          },
                        ]
                      : []),
                    {
                      first: id("Lens"),
                      second: id(outcome === "duplicate" ? "Lens" : "Sheet"),
                      check: "lens availability",
                      change: "timing",
                    },
                  ],
          });
        }
        expect(tool.role).toBe("user");
        expect(log.filter((r) => r.role === "tool").map((r) => r.name)).toEqual([
          "observation_list",
          "search_many",
          "fetch_many",
        ]);
        return respond({
          selection: outcome === "supported" ? 2 : 1,
          subject: outcome === "uncertain" ? "uncertain" : "applies_to",
          effect: outcome === "none" ? "none" : "dependency",
          quoteFirst: scene.records[0].body,
          quoteSecond: scene.records[2].body,
          summary: "The lens needed for the tour is ready.",
          consequence: "Collect the lens before the tour.",
          save: true,
        });
      },
      true,
    );
    const stop = outcome === "decline" || outcome === "duplicate";
    expect(trace).toMatchObject({
      sample: true,
      calls: stop ? 1 : 2,
      searches: stop ? 0 : 1,
      reads: stop ? 0 : outcome === "supported" ? 4 : 2,
      failed: 0,
      noted: outcome === "supported" ? 1 : 0,
    });
    if (trace.noted) {
      expect(trace.saved[0].citations.toSorted()).toEqual([0, 2]);
      expect(evaluate({ scene, preview: true }, trace)).toMatchObject({
        literal: true,
        grounded: true,
      });
    }
  }
}, 20000);

test("a truncated competing original prevents any judgment or credit for reading", async () => {
  let called = 0;
  const records = scene.records.map((v, i) =>
    i === 2 ? { ...v, body: "A painting. ".repeat(5000) } : v,
  );
  const trace = await runNight(
    records,
    true,
    AbortSignal.timeout(18000),
    async (_system, input) => {
      expect(++called).toBe(1);
      const { sample } = JSON.parse(JSON.parse(input).at(-1).content);
      const id = (title) => sample.find((row) => row.title === title).number;
      const link = (a, b) => ({ first: id(a), second: id(b), change: "delivery", check: "date" });
      return {
        text: JSON.stringify({ links: [link("Lens", "Rack"), link("Sheet", "Resin")] }),
        inputTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
      };
    },
    true,
  );
  expect(trace).toMatchObject({ calls: 1, noted: 0, seen: [] });
  expect(trace.failed).toBeGreaterThan(0);
}, 20000);
