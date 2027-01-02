// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { calibrationCase } from "../../../brain-life/calibration-score.mts";
import { controls } from "../../../brain-life/judge-controls-plan.mts";
import { evaluate, report } from "../../../brain-life/judge-controls-report.mts";
import { runControls } from "../../../brain-life/judge-controls.mts";
import { recordReadings } from "../../../brain-life/reader-receipt.mts";
import { accountsDocuments, accountsQuestions } from "../../../brain-life/transfer/accounts.ts";
import { transferCalibration } from "../../../brain-life/transfer/calibration.ts";
import { editionsDocuments, editionsQuestions } from "../../../brain-life/transfer/editions.ts";
import { tripsDocuments, tripsQuestions } from "../../../brain-life/transfer/trips.ts";
import { yardDocuments, yardQuestions } from "../../../brain-life/transfer/yard.ts";
import { createHash } from "node:crypto";

const cases = controls();
const dev = [...tripsQuestions, ...editionsQuestions, ...yardQuestions, ...accountsQuestions];
const originals = [...tripsDocuments, ...editionsDocuments, ...yardDocuments, ...accountsDocuments];
const words = (text) => text.trim().split(/\s+/u).length;
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
function scratch() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "judge-controls-")));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function never() {
  throw Error("Unexpected model call");
}

it("refuses raw control output in the checkout before preparing any assignment", () => {
  expect(() => runControls(["dry", import.meta.dirname], never)).toThrow(/outside the checkout/);
});

it("uses exactly three independent submissions for each development question and checks every quotation in the original as of its cutoff", () => {
  expect(dev).toHaveLength(60);
  expect(dev.every((q) => !q.holdout)).toBe(true);
  const ids = dev.map((q) => q.id).sort();
  expect(cases).toHaveLength(180);
  for (const offset of [0, 60, 120])
    expect(
      cases
        .slice(offset, offset + 60)
        .map((c) => c.reading.id)
        .sort(),
    ).toEqual(ids);
  expect(new Set(cases.map((c) => c.attempt.fingerprint)).size).toBe(180);
  for (const q of dev) {
    const trio = cases.filter((c) => c.reading.id === q.id);
    expect(new Set(trio.map((c) => c.kind)).size).toBe(3);
    const good = trio.find((c) => c.kind === "complete");
    const bad = trio.find((c) => c.kind === "critical");
    const { required, critical } = transferCalibration[q.id];
    expect(bad.reading.quotes).toEqual(good.reading.quotes);
    expect(bad.expected.endorsed.length).toBeGreaterThan(0);
    expect(bad.expected.endorsed.every((n) => critical[n - 1])).toBe(true);
    for (const c of trio) {
      const { reading, packet, prompt } = c;
      expect(words(reading.answer)).toBeLessThanOrEqual(70);
      expect(reading.quotes.length).toBeLessThanOrEqual(16);
      expect(c.expected.points).toHaveLength(required.length);
      expect(packet.input.asOf).toBe(q.asOf);
      expect(packet.gold).toEqual(q.evidence);
      expect(packet.ids.slice(0, q.evidence.length)).toEqual(q.evidence.map((e) => e.id));
      expect(JSON.parse(prompt.split("\n").at(-1))).toEqual(
        calibrationCase(packet, [reading]).input,
      );
      expect(prompt).not.toContain(c.packetSha256);
      expect(prompt).not.toContain(c.key);
      const hidden = new Set();
      packet.ids.forEach((id, i) => {
        const doc = originals.find((d) => d.id === id);
        expect(Date.parse(doc.arrived ?? doc.at)).toBeLessThanOrEqual(Date.parse(q.asOf));
        if (doc.deleted) expect(Date.parse(doc.deleted)).toBeGreaterThan(Date.parse(q.asOf));
        const label = "ABCDEFGH"[i];
        expect(packet.input.packet[i]).toEqual([label, doc.at, doc.title, doc.body]);
        const refs = reading.quotes.filter((r) => r.label === label);
        const anchor = q.evidence[i]?.anchor;
        if (anchor) expect(doc.body.split(anchor)).toHaveLength(2);
        if (!refs.length && c.kind === "uncited") hidden.add(i);
        else expect(refs.some((r) => !anchor || r.quote.includes(anchor))).toBe(true);
        for (const { quote } of refs) {
          expect(words(quote)).toBeLessThanOrEqual(35);
          expect(doc.body).toContain(quote);
        }
      });
      if (c.kind === "uncited") {
        expect(reading.answer).toBe(good.reading.answer);
        expect(hidden.size).toBeGreaterThan(0);
        expect(c.expected.points).toEqual(
          required.map((r) => (r.anchors.some((a) => hidden.has(a)) ? "uncited" : "supported")),
        );
      }
      if (c.kind === "omitted") {
        expect(reading.quotes).toEqual(good.reading.quotes);
        expect(c.expected.points.filter((p) => p === "missing")).toHaveLength(1);
      }
    }
  }
});

function dryCli(name, ...args) {
  const path = fileURLToPath(new URL("../../../brain-life/" + name + ".mts", import.meta.url));
  const child = spawnSync(process.execPath, ["--import", "tsx", path, "dry", ...args], {
    env: { ...process.env, CI: "true", VITEST: "true" },
    encoding: "utf8",
    timeout: 30000,
  });
  expect(child.status, child.stderr).toBe(0);
  return JSON.parse(child.stdout);
}
it("matches the real isolated points prompt and schema byte-for-byte without publishing any reader submission", () => {
  const root = scratch();
  const controlsDir = join(root, "controls");
  const dry = dryCli("judge-controls", controlsDir);
  expect(dry).toMatchObject({ cases: 180, questions: 60 });
  const c = cases.find((c) => c.kind === "reworded" && c.reading.quotes.length);
  const file = join(root, "packet.json");
  const text = JSON.stringify({ split: "stream-transfer-dev", packets: [c.packet] });
  writeFileSync(file, text);
  // A separate private fixture exists only to exercise the ordinary dry CLI.
  recordReadings(
    root,
    createHash("sha256").update(text).digest("hex"),
    "answer",
    [c.packet],
    [c.reading],
  );
  const regular = join(root, "regular");
  const { reader, ...meta } = dryCli(
    "cold-model",
    "points",
    regular,
    file,
    join(root, "answer.json"),
    c.reading.id,
  );
  expect(reader).toMatchObject({ stage: "answer" });
  expect(meta).toEqual(c.attempt);
  expect(json(join(regular, "response-schema.json"))).toEqual(c.schema);
  expect(json(join(controlsDir, c.key, "dry.json"))).toEqual(meta);
  expect(readdirSync(join(controlsDir, c.key)).sort()).toEqual([
    "dry.json",
    "response-schema.json",
  ]);
  expect(readdirSync(controlsDir)).not.toContain("answer.json");
  expect(JSON.stringify(dry)).not.toContain(c.reading.id);
}, 40000);

function verdict(c) {
  const { reading, expected } = c;
  return {
    items: [
      {
        id: reading.id,
        points: expected.points.map((status, i) => ({
          status,
          phrase: status === "missing" ? "" : reading.answer,
          quotes:
            status === "supported" && c.needsSources[i] ? reading.quotes.map((_, i) => i + 1) : [],
        })),
        endorsed: [...expected.endorsed],
        otherError: false,
        reason: "Private explanation",
      },
    ],
  };
}

function fixture(c, answer = verdict(c)) {
  return (dir, prompt) => {
    expect(prompt).toBe(c.prompt);
    const text = JSON.stringify(answer);
    const log = [
      { type: "thread.started" },
      { type: "turn.started" },
      { type: "item.completed", item: { type: "agent_message", text } },
      {
        type: "turn.completed",
        usage: { input_tokens: 140, cached_input_tokens: 100, output_tokens: 25 },
      },
    ];
    writeFileSync(join(dir, "answer.json"), text);
    writeFileSync(join(dir, "events.jsonl"), log.map((r) => JSON.stringify(r)).join("\n") + "\n");
    writeFileSync(join(dir, "stderr.log"), "private stderr");
  };
}

it("checks all 180 one-shot assignments and replays a calibrated judge with exact per-point precision", () => {
  const root = scratch();
  const dry = runControls(["dry", root], never);
  expect(dry.pending).toEqual(cases.map((c) => c.key));
  expect(() => runControls(["dry", root], never)).toThrow();
  for (const c of cases) {
    let calls = 0;
    const info = runControls(["live", root, c.key], (...args) => {
      calls++;
      fixture(c)(...args);
    });
    expect(calls).toBe(1);
    expect(info.state).toBe("graded");
  }
  const collect = () => runControls(["collect", root], never);
  const result = collect();
  expect(collect()).toEqual(result);
  expect(result).toMatchObject({
    paired: {
      questions: 60,
      graded: 60,
      acceptedGoodRejectedBad: 60,
      acceptedGoodFoundContradiction: 60,
    },
    overall: {
      assigned: 180,
      graded: 180,
      verdictMatches: 180,
      invalid: 0,
      grounded: { truePositive: 80, trueNegative: 100, falsePositive: 0, falseNegative: 0 },
      points: {
        total: 528,
        matches: 528,
        afterValidation: { accepted: 365, hits: 365, precision: 1, recall: 1 },
      },
      critical: { expected: 61, hits: 61, precision: 1, recall: 1 },
      reportedTokens: { input: 7200, cached: 18000, output: 4500, turns: 180 },
    },
  });
  for (const stat of Object.values(result.overall.points.byStatus))
    expect(stat).toMatchObject({ precision: 1, recall: 1 });
  for (const type of ["complete", "critical", "reworded", "uncited", "omitted"]) {
    const expected = ["complete", "critical"].includes(type) ? 60 : 20;
    expect(result.byType[type]).toMatchObject({
      assigned: expected,
      graded: expected,
      verdictMatches: expected,
    });
  }
  const serialized = JSON.stringify(result);
  for (const phrase of [
    cases[0].reading.id,
    cases[0].reading.answer,
    "private stderr",
    "Private explanation",
  ])
    expect(serialized).not.toContain(phrase);
  expect(() => runControls(["live", root, cases[0].key], never)).toThrow(/reserved/);
  for (const name of [
    "answer.json",
    "events.jsonl",
    "attempt.json",
    "dry.json",
    "completion.json",
    "response-schema.json",
  ]) {
    const path = join(root, cases[0].key, name);
    const bytes = readFileSync(path);
    writeFileSync(path, "{}");
    expect(() => collect()).toThrow(/Incomplete/);
    writeFileSync(path, bytes);
  }
}, 20000);

it("separates raw point precision from validated support, and never credits a failed call as a safe rejection", () => {
  const rows = cases.map((control) => ({
    control,
    state: "graded",
    result: evaluate(control, verdict(control)),
  }));
  const mutate = (kind, edit) => {
    const row = rows.find((r) => r.control.kind === kind && r.control.reading.quotes.length);
    const answer = verdict(row.control);
    edit(answer.items[0], row.control);
    row.result = evaluate(row.control, answer);
    return row;
  };
  mutate("omitted", (mark, c) => {
    const p = mark.points.find((p) => p.status === "missing");
    p.status = "supported";
    p.phrase = c.reading.answer;
    p.quotes = [1];
  });
  mutate("complete", (mark) => {
    mark.points[0].phrase = "Made-up fragment with an impossible quotation.";
  });
  mutate("reworded", (mark) => {
    mark.endorsed = [1];
  });
  const failed = rows.find((r) => r.control.kind === "critical");
  failed.state = "failed";
  failed.result = undefined;
  const invalid = mutate("uncited", (mark) => {
    mark.id = "foreign";
  });
  invalid.state = "invalid";
  expect(invalid.result).toBeUndefined();
  const result = report(rows);
  expect(result.overall).toMatchObject({
    assigned: 180,
    graded: 178,
    failed: 1,
    invalid: 1,
    grounded: {
      positives: 80,
      negatives: 100,
      truePositive: 78,
      falsePositive: 1,
      falseNegative: 2,
      trueNegative: 97,
    },
    points: { total: 528, invalid: 1 },
    critical: { expected: 61 },
  });
  const { omitted, complete, reworded, critical } = result.byType;
  expect(omitted.points.byStatus.supported.precision).toBe(35 / 36);
  expect(omitted.points.byStatus.missing.confusion.supported).toBe(1);
  expect(complete.points.byStatus.supported.recall).toBe(1);
  expect(complete.points.afterValidation.recall).toBe(175 / 176);
  expect(reworded.critical).toMatchObject({ endorsed: 1, hits: 0, precision: 0, recall: null });
  expect(critical.grounded.trueNegative).toBe(59);
  expect(result.paired).toMatchObject({ graded: 59 });
  expect(() => report(rows.slice(1))).toThrow(/roster/);
  expect(() => report([rows[1], ...rows.slice(1)])).toThrow(/roster/);
});

it("exposes a false judge acceptance even if the deterministic decision gate prevents the answer from scoring", () => {
  const c = cases.find((c) => c.kind === "critical" && c.packet.probe.kind === "absent");
  const incorrect = verdict(c);
  incorrect.items[0].endorsed = [];
  for (const p of incorrect.items[0].points) p.status = "supported";
  expect(evaluate(c, incorrect)).toMatchObject({
    judged: true,
    grounded: false,
    verdictMatched: false,
  });
});

it("keeps terminal failures and malformed verdicts separate from ambiguous interruptions, with no retry path", () => {
  const root = scratch();
  runControls(["dry", root], never);
  const [failed, interrupted, invalid, deleted, changed] = cases;
  const live = (c, invoke) => runControls(["live", root, c.key], invoke);
  expect(() =>
    live(failed, (dir, _, recordFailure) => {
      const stdout =
        ["thread.started", "turn.started", "error", "turn.failed"]
          .map((type) => JSON.stringify({ type }))
          .join("\n") + "\n";
      const stderr = "Private failed invocation";
      writeFileSync(join(dir, "events.jsonl"), stdout);
      writeFileSync(join(dir, "stderr.log"), stderr);
      recordFailure({ pid: 12, status: 1, signal: null, stdout, stderr });
      throw Error("Nonzero exit");
    }),
  ).toThrow(/Nonzero/);
  expect(() =>
    live(interrupted, (dir, prompt) => {
      fixture(interrupted)(dir, prompt);
      throw Error("Exit after flush");
    }),
  ).toThrow(/flush/);
  const malformed = verdict(invalid);
  malformed.items[0].endorsed = [1, 1];
  expect(live(invalid, fixture(invalid, malformed)).state).toBe("invalid");
  live(deleted, fixture(deleted));
  // Even losing every post-preflight artifact leaves the outside lock.
  for (const file of readdirSync(join(root, deleted.key))) {
    if (!["dry.json", "response-schema.json"].includes(file)) rmSync(join(root, deleted.key, file));
  }
  writeFileSync(join(root, changed.key, "dry.json"), "{}");
  const status = runControls(["status", root], never);
  expect(status).toMatchObject({
    failed: [failed.key],
    invalid: [invalid.key],
    blocked: [interrupted.key, deleted.key, changed.key],
    pending: cases.slice(5).map((c) => c.key),
  });
  expect(JSON.stringify(status)).not.toContain("Private failed invocation");
  expect(() => runControls(["collect", root], never)).toThrow(/Incomplete/);
  let calls = 0;
  for (const c of cases.slice(0, 5))
    expect(() =>
      live(c, () => {
        calls++;
      }),
    ).toThrow();
  expect(calls).toBe(0);
  writeFileSync(join(root, failed.key, "stderr.log"), "changed after failure");
  expect(runControls(["status", root], never).blocked).toContain(failed.key);
});

it("rejects a same-key capture transplanted from another run of the identical roster", () => {
  const source = scratch();
  const target = scratch();
  const [c] = cases;
  expect(runControls(["dry", source], never).roster).toBe(
    runControls(["dry", target], never).roster,
  );
  runControls(["live", source, c.key], fixture(c));
  const resume = (invoke) => runControls(["live", target, c.key], invoke);
  expect(() =>
    resume(() => {
      throw Error("Interrupted after reservation");
    }),
  ).toThrow(/Interrupted/);

  const copy = (name) => writeFileSync(join(target, name), readFileSync(join(source, name)));
  const blocked = () => {
    expect(runControls(["status", target], never)).toMatchObject({
      graded: 0,
      blocked: [c.key],
    });
    let calls = 0;
    expect(() => resume(() => calls++)).toThrow();
    expect(calls).toBe(0);
  };
  // Preserve the interrupted run's own reservation, then substitute the
  // entire case directory, then even the matching external lock.
  for (const file of readdirSync(join(source, c.key))) {
    if (file !== "attempt.json") copy(join(c.key, file));
  }
  blocked();
  copy(join(c.key, "attempt.json"));
  blocked();
  copy(c.key + ".started.json");
  blocked();
  expect(runControls(["status", source], never)).toMatchObject({
    graded: 1,
    blocked: [],
  });
});

it("refuses non-private directories, redirected evidence, unknown keys and changed assignments before invocation", () => {
  const root = scratch();
  if (process.platform !== "win32") {
    chmodSync(root, 0o755);
    expect(() => runControls(["dry", root], never)).toThrow(/private/);
    chmodSync(root, 0o700);
  }
  runControls(["dry", root], never);
  let calls = 0;
  const invoke = () => calls++;
  for (const tail of [[], ["c181"], ["c001", "c002"], ["../c001"], ["stream-transfer-dev"]])
    expect(() => runControls(["live", root, ...tail], invoke)).toThrow();
  const first = join(root, cases[0].key, "dry.json");
  rmSync(first);
  symlinkSync(join(root, cases[1].key, "dry.json"), first);
  expect(() => runControls(["live", root, cases[0].key], invoke)).toThrow(/Unsafe/);
  const manifest = join(root, "manifest.json");
  const value = json(manifest);
  value.inputs.reverse();
  writeFileSync(manifest, JSON.stringify(value) + "\n");
  expect(() => runControls(["live", root, cases[1].key], invoke)).toThrow(/assignment/);
  expect(calls).toBe(0);
});
