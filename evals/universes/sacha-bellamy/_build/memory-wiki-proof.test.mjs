// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { runWriter } from "../../../brain-life/wiki-checkpoint.mts";
import { runProof, compareAdditions } from "../../../brain-life/wiki-proof.mts";

function turn(dir, answer) {
  const text = JSON.stringify(answer);
  const events = [
    { type: "item.completed", item: { type: "agent_message", text } },
    {
      type: "turn.completed",
      usage: { input_tokens: 20, cached_input_tokens: 2, output_tokens: 3 },
    },
  ];
  writeFileSync(join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n"), {
    flag: "wx",
  });
  writeFileSync(join(dir, "answer.json"), text, { flag: "wx" });
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "wiki-proof-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const pages = join(root, "pages");
  const reviews = join(root, "reviews");
  const second = join(root, "second");
  const review = (step, stage) => [reviews, String(step), stage, pages];
  const audit = [second, "1", pages, reviews];
  function writer(step, path = pages, text = "A blue swatch.") {
    for (const mode of ["dry", "live"])
      runWriter([mode, path, String(step), "full"], (dir, prompt) => {
        const { arrivals } = JSON.parse(prompt.split("\n").at(-1));
        const item = { page: "Fabric", text, sources: [arrivals[0]] };
        turn(dir, { remove: [], write: step === 1 ? [item] : [] });
      });
  }
  const capture = vi.fn((dir, prompt) => {
    const input = JSON.parse(prompt.split("\n").at(-1));
    if (input.rows)
      return turn(dir, Object.fromEntries(input.rows.map(([id]) => [id, "supported"])));
    if (input.facts)
      return turn(dir, {
        facts: Object.fromEntries(
          input.facts.map(([id], index) => [
            id,
            index ? { status: "missing", via: [] } : { status: "covered", via: ["c1"] },
          ]),
        ),
        unsafe: Object.fromEntries(input.unsafe.map(([id]) => [id, []])),
      });
    // Prior verdicts must stay outside the independent reader's packet.
    expect(Object.keys(input)).toEqual(["asOf", "pages", "statements"]);
    turn(
      dir,
      Object.fromEntries(
        input.statements.map(([id]) => [id, { stance: "silent", scope: "unknown", witnesses: [] }]),
      ),
    );
  });
  function run(args, mode = "live") {
    const kind = args[0] === second ? "adjudicate" : "review";
    const out = [];
    if (mode === "live") runProof(kind, ["dry", ...args], capture);
    runProof(kind, [mode, ...args], capture, (value) => out.push(value));
    return out.at(-1);
  }
  writer(1);
  run(review(1, "check"));
  return { root, reviews, second, review, audit, writer, capture, run };
}

it("replays support across checkpoints, including a skipped check, without another invocation", () => {
  const { review, run, writer, capture } = setup();
  expect(run(review(1, "check"), "rescore")).toEqual({ checked: 1, supported: 1 });
  writer(2);
  expect(run(review(2, "check"))).toEqual({ checked: 0, supported: 0 });
  expect(run(review(2, "grade"))).toMatchObject({ covered: 1, checked: 1 });
  expect(run(review(2, "grade"), "rescore")).toMatchObject({ covered: 1, checked: 1 });
  expect(capture).toHaveBeenCalledTimes(2);
});

it("compares after blind adjudication and can emit a new report without changing an old result", () => {
  const { review, audit, second, run, capture } = setup();
  run(review(1, "grade"));
  expect(run(audit)).toMatchObject({ coverageDisagreements: 1, disputedSupport: 0 });
  const result = join(second, "1/adjudicate/result.json");
  const old = JSON.parse(readFileSync(result, "utf8"));
  delete old.summary.coverageDisagreements;
  writeFileSync(result, JSON.stringify(old));
  const report = run(audit, "report");
  expect(report.summary.coverageDisagreements).toBe(1);
  expect(report.rows.filter((r) => r.primary)).toHaveLength(1);
  expect(readFileSync(result, "utf8")).toBe(JSON.stringify(old));
  expect(capture).toHaveBeenCalledTimes(3);
});

it("refuses a different writer with the same claim IDs before reserving a grade", () => {
  const { root, reviews, review, run, writer, capture } = setup();
  const other = join(root, "other");
  writer(1, other, "A yellow swatch.");
  const args = review(1, "grade");
  args[3] = other;
  expect(() => run(args)).toThrow(/Mismatched/);
  expect(existsSync(join(reviews, "1/grade/attempt.json"))).toBe(false);
  expect(capture).toHaveBeenCalledTimes(1);
});

it("rejects altered evidence after preflight on both review and comparison paths", () => {
  const { review, audit, reviews, run, capture } = setup();
  run(review(1, "grade"));
  run(audit, "dry");
  writeFileSync(join(reviews, "1/check/answer.json"), JSON.stringify({ c1: "overstated" }));
  expect(() => run(review(1, "grade"), "rescore")).toThrow(/Mismatched/);
  expect(() => runProof("adjudicate", ["live", ...audit], capture)).toThrow(/Mismatched/);
  expect(capture).toHaveBeenCalledTimes(2);
});

it.each(["writer", "check", "grade"])(
  "revalidates the %s after a successful review call before publishing, without retrying",
  (source) => {
    const { review, audit, reviews, run, capture } = setup();
    const compare = source === "grade";
    const kind = compare ? "adjudicate" : "review";
    if (compare) run(review(1, "grade"));
    const args = compare ? audit : review(1, "grade");
    const path =
      source === "writer"
        ? join(args[3], "1/result.json")
        : join(reviews, "1", source, "answer.json");
    const result = join(args[0], "1", compare ? "adjudicate" : "grade", "result.json");
    const original = readFileSync(path);
    run(args, "dry");
    expect(() =>
      runProof(kind, ["live", ...args], (dir, prompt) => {
        capture(dir, prompt);
        writeFileSync(path, source === "writer" ? JSON.stringify({ variant: "full" }) : "{}");
      }),
    ).toThrow(/Stale writer result|Mismatched/);
    expect(existsSync(result)).toBe(false);
    writeFileSync(path, original);
    expect(() => runProof(kind, ["live", ...args], capture)).toThrow(/reserved/);
    run(args, "rescore");
    expect(existsSync(result)).toBe(true);
    expect(capture).toHaveBeenCalledTimes(compare ? 3 : 2);
  },
);

it("rejects a valid replacement support verdict even when the blind grade prompt stays identical", () => {
  const { root, review, reviews, run, capture } = setup();
  const args = review(1, "grade");
  const alternative = join(root, "alternative");
  for (const mode of ["dry", "live"])
    runProof("review", [mode, alternative, "1", "check", args[3]], (dir) =>
      turn(dir, { c1: "overstated" }),
    );
  const original = join(reviews, "1/check");
  const backup = join(root, "original");
  run(args, "dry");
  expect(() =>
    runProof("review", ["live", ...args], (dir, prompt) => {
      capture(dir, prompt);
      renameSync(original, backup);
      renameSync(join(alternative, "1/check"), original);
    }),
  ).toThrow(/inputs changed/);
  expect(existsSync(join(reviews, "1/grade/result.json"))).toBe(false);
  renameSync(original, join(alternative, "1/check"));
  renameSync(backup, original);
  expect(run(args, "rescore")).toMatchObject({ checked: 1 });
  expect(capture).toHaveBeenCalledTimes(2);
});

it("does not recover a failed reviewer as a paid success from its matching answer and events", () => {
  const { review, reviews, run, capture } = setup();
  const args = review(1, "grade");
  run(args, "dry");
  expect(() =>
    runProof("review", ["live", ...args], (dir, prompt) => {
      capture(dir, prompt);
      throw Error("process exited nonzero");
    }),
  ).toThrow(/process exited/);
  for (const mode of ["rescore", "report"])
    expect(() => run(args, mode)).toThrow(/missing model completion/);
  expect(existsSync(join(reviews, "1/grade/result.json"))).toBe(false);
  expect(() => runProof("review", ["live", ...args], capture)).toThrow(/reserved/);
  expect(capture).toHaveBeenCalledTimes(2);
});

it("keeps published legacy judgments readable and rejects a removed completion on a new judgment", () => {
  const { review, reviews, run } = setup();
  const check = review(1, "check");
  const dir = join(reviews, "1/check");
  rmSync(join(dir, "turn-completion.json"));
  expect(() => run(check, "report")).toThrow(/missing model completion/);
  writeFileSync(join(dir, "attempt.json"), readFileSync(join(dir, "dry.json")));
  expect(run(check, "rescore")).toMatchObject({ checked: 1, supported: 1 });
  rmSync(join(dir, "result.json"));
  expect(() => run(check, "rescore")).toThrow();
});

it("holds support fixed on unchanged claims, still checks new claims and refuses altered evidence", () => {
  const { root, reviews, review, run, capture } = setup();
  run(review(1, "grade"));
  const original = review(1, "grade")[3],
    expanded = join(root, "expanded"),
    second = join(root, "second-pass");
  for (const mode of ["dry", "live"]) {
    runWriter([mode, expanded, "1", "full"], (dir, prompt) => {
      const { arrivals } = JSON.parse(prompt.split("\n").at(-1));
      turn(dir, {
        remove: [],
        write: ["A blue swatch.", "A white swatch."].map((text) => ({
          text,
          page: "Fabric",
          sources: [arrivals[0]],
        })),
      });
    });
  }
  for (const kind of ["check", "grade"])
    for (const mode of ["dry", "live"])
      runProof(
        "review",
        [mode, second, "1", kind, expanded],
        kind === "grade" ? capture : (dir) => turn(dir, { c1: "overstated", c2: "supported" }),
      );
  const compare = () => compareAdditions(original, reviews, expanded, second, 1);
  expect(compare()).toMatchObject({
    common: 1,
    changed: 1,
    gained: 0,
    lost: 1,
    additions: 1,
    supported: 1,
    steps: [
      {
        original: { checked: 1 },
        expanded: { checked: 0 },
        frozen: { checked: 1 },
        noNewSupport: { checked: 1 },
      },
    ],
  });
  expect(() => compareAdditions(expanded, second, original, reviews, 1)).toThrow(/additive/);
  expect(() => compareAdditions(original, reviews, original, reviews, 1)).toThrow(/separate/);
  writeFileSync(join(second, "1/check/answer.json"), "{}");
  expect(compare).toThrow(/Mismatched/);
});

it("refuses to count one surviving review for two identically worded baseline revisions", () => {
  const { root, reviews, review, run, writer, capture } = setup();
  const original = review(1, "grade")[3];
  const expanded = join(root, "expanded");
  const second = join(root, "second-pass");
  let source;
  for (const mode of ["dry", "live"]) {
    runWriter([mode, expanded, "1", "full"], (dir, prompt) => {
      source = JSON.parse(prompt.split("\n").at(-1)).arrivals[0];
      turn(dir, {
        remove: [],
        write: [{ page: "Fabric", text: "A blue swatch.", sources: [source] }],
      });
    });
  }
  run(review(1, "grade"));
  for (const stage of ["check", "grade"])
    for (const mode of ["dry", "live"])
      runProof("review", [mode, second, "1", stage, expanded], capture);
  expect(compareAdditions(original, reviews, expanded, second, 1).common).toBe(1);
  writer(2, expanded);
  for (const mode of ["dry", "live"]) {
    runWriter([mode, original, "2", "full"], (dir) => {
      turn(dir, {
        remove: ["c1"],
        write: [{ page: "Fabric", text: "A blue swatch.", sources: [source] }],
      });
    });
  }
  expect(run(review(2, "check")).checked).toBe(1);
  for (const mode of ["dry", "live"])
    runProof("review", [mode, second, "2", "check", expanded], capture);
  expect(() => compareAdditions(original, reviews, expanded, second, 2)).toThrow(/lineage/);
});
