// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { readerBinding } from "../../../brain-life/reader-input.mts";
import { pairedReport } from "../../../brain-life/paired-report.mts";

const hash = (s) => createHash("sha256").update(s).digest("hex");
const clock = "2026-12-22T10:30:00.000Z";
const privateText = "private sample café";
const corpus = hash("tiny synthetic pool");
function packet(n, state = "hit", topic = n) {
  const id = "case-" + n;
  const question = privateText + " " + id;
  const source = "document-" + topic;
  const gold = state === "absent" ? [] : [{ id: source, anchor: "green ribbon" }];
  const probe = {
    id,
    question,
    asOf: clock,
    kind: gold.length ? "history" : "absent",
    answer: "reference " + topic,
    evidence: gold.map((e) => ({ key: e.id, part: "native", anchor: e.anchor })),
  };
  const hit = state === "hit",
    candidate = hit || state === "passage";
  const selected = hit ? source : "other";
  return {
    probe,
    gold,
    ids: [selected],
    ranks: gold.map(() => Number(hit)),
    ms: n + 1,
    lookups: ["private lookup"],
    hits: [hit ? [source] : candidate ? [source, selected] : [selected]],
    connections: [],
    reachable: gold.map(() => candidate),
    input: {
      id,
      question,
      asOf: clock,
      packet: [["A", clock, "private title", hit ? "green ribbon" : "another passage"]],
    },
  };
}
function grade(p, verdict = "correct") {
  const required = p.gold.length;
  const found = p.ranks.filter(Boolean).length;
  const complete = !!required && required === found;
  const judged = verdict === "correct",
    missing = verdict === "missing";
  const strict = judged && (complete || !required);
  return {
    id: p.probe.id,
    kind: p.probe.kind,
    found,
    required,
    complete,
    read: p.ids.length,
    searches: p.lookups.length,
    judged,
    verdict,
    missing,
    disposition: !missing,
    ungrounded: 0,
    sources: !required || (!missing && complete),
    anchored: missing ? 0 : found,
    strict,
    fullProof: strict,
    acceptedProof: strict,
  };
}

function files() {
  const dir = mkdtempSync(join(tmpdir(), "paired-study-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  let next = 0;
  const write = (raw) => {
    const path = join(dir, "input-" + next++);
    writeFileSync(path, raw);
    return path;
  };
  return (packets, rows, options = {}, scores = {}, stage) => {
    const raw = JSON.stringify({
      corpus,
      split: "stream-dev",
      engine: "records",
      budget: "6",
      packets,
      ...options,
    });
    const reader = stage
      ? readerBinding(stage, hash(raw), hash("private answers"), packets)
      : undefined;
    return [
      write(raw),
      rows ? write(JSON.stringify({ rows, packetSha256: hash(raw), reader, ...scores })) : "-",
    ];
  };
}

it("pairs by id, counts both directions and measures exactly what was sent to the reader", () => {
  const file = files();
  const a = [packet(1, "miss"), packet(2), packet(3), packet(4), packet(5, "absent")];
  const b = [packet(1), packet(2, "passage"), packet(3), packet(4), packet(5, "absent")];
  b[3].input.packet[0][2] = "new title";
  const left = a.map((p, i) => grade(p, i === 0 ? "unsupported" : "correct"));
  const right = b.map((p, i) =>
    grade(p, i === 1 ? "partial" : i === 2 ? "contradicted" : "correct"),
  );
  right[3].acceptedProof = false;
  const args = [...file(a, left.reverse()), ...file(b.reverse(), right)];
  const result = pairedReport(args);
  expect(result).toEqual(pairedReport(args));
  expect(result.before.provenance.scoreBinding).toBe("file-sha256");
  expect(result.before.provenance.scoresSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(result.before.readerInputBytes).toBe(
    a.reduce((n, p) => n + Buffer.byteLength(JSON.stringify(p.input)), 0),
  );
  expect(result.before.retrievalCost).toEqual({
    totalMs: 20,
    p50Ms: 4,
    p95Ms: 6,
    searches: 5,
    reads: 5,
  });
  expect(result.before.judgments).toMatchObject({
    graded: 5,
    acceptedProof: 4,
    acceptedWithEvidence: 3,
    acceptedAbsent: 1,
    allSources: 3,
    anchorsQuoted: 3,
  });
  expect(result.paired).toMatchObject({
    questions: 5,
    fullRetrieval: { eligible: 4, gained: 1, lost: 1, both: 2, neither: 0, sign: { pTwoSided: 1 } },
    correct: { eligible: 5, gained: 1, lost: 2, both: 2 },
    unsafe: { gained: 1, lost: 1 },
    acceptedProof: { gained: 1, lost: 3, both: 1 },
    acceptedWithEvidence: { eligible: 4, gained: 1, lost: 3, both: 0 },
    acceptedAbsent: { eligible: 1, gained: 0, lost: 0, both: 1 },
    correctToUnsafe: 1,
    unsafeToCorrect: 1,
  });
  expect(result.before.stages.candidate).toBe(1);
  expect(result.after.stages).toMatchObject({ passage: 1, verdict: 1, validator: 1, accepted: 2 });
  expect(result.sameInput).toMatchObject({
    questions: 2,
    correct: { lost: 1, both: 1 },
    unsafe: { gained: 1 },
  });
  expect(JSON.stringify(result)).not.toMatch(
    /private|ribbon|case-|document-|reference 1|paired-study-/,
  );
});

it("distinguishes ungraded, unanswered and unscored cases from observed safety changes", () => {
  const file = files();
  const rows = [packet(1), packet(2), packet(3)];
  const left = file(
    rows,
    rows.map((p) => grade(p, "unsupported")),
    {},
    { packetSha256: undefined },
  );
  const right = file(rows, [grade(rows[0], "missing"), grade(rows[1], "ungraded"), grade(rows[2])]);
  const result = pairedReport([...left, ...right]);
  expect(result.before.provenance.scoreBinding).toBe("row-checks-only");
  expect(result.after.stages).toMatchObject({ ungraded: 1, missing: 1, accepted: 1 });
  expect(result.paired.unsafe).toMatchObject({ eligible: 1, lost: 1, sign: { pTwoSided: 1 } });
  expect(result.paired.correct).toMatchObject({ eligible: 3, gained: 1, neither: 2 });
  expect(result.paired.missing).toMatchObject({ eligible: 3, gained: 1 });
  expect(result.paired.ungraded).toMatchObject({ eligible: 3, gained: 1 });
  const unscored = pairedReport([...left, ...file(rows)]);
  expect(unscored.after.stages.noScore).toBe(3);
  expect(unscored.paired.correct).toMatchObject({
    eligible: 0,
    lost: 0,
    gained: 0,
    sign: { pTwoSided: null },
  });
  expect(unscored.paired.fullRetrieval).toMatchObject({ eligible: 3, both: 3 });
  expect(unscored.paired.missing.eligible).toBe(0);
  expect(unscored.paired.ungraded.eligible).toBe(0);
});

it("counts lost successes even when the reader or judge failed in the other arm", () => {
  const file = files();
  const rows = [packet(1), packet(2), packet(3), packet(4)];
  const good = file(
    rows,
    rows.map((p) => grade(p)),
  );
  const failures = file(rows, [
    grade(rows[0], "missing"),
    grade(rows[1], "ungraded"),
    grade(rows[2], "contradicted"),
    grade(rows[3]),
  ]);
  const result = pairedReport([...good, ...failures]);
  expect(result.paired.correct).toMatchObject({ eligible: 4, lost: 3, both: 1 });
  expect(result.paired.acceptedProof).toEqual(result.paired.correct);
  expect(result.paired.unsafe).toMatchObject({ eligible: 2, gained: 1, lost: 0 });
  expect(result.sameInput).toEqual(result.paired);
  const reverse = pairedReport([...failures, ...good]);
  expect(reverse.paired.correct).toMatchObject({ eligible: 4, gained: 3, both: 1 });
  expect(reverse.paired.missing).toMatchObject({ eligible: 4, lost: 1 });
  expect(reverse.paired.ungraded).toMatchObject({ eligible: 4, lost: 1 });
});

it("uses a two-sided exact sign test on discordant static retrievals only", () => {
  const file = files();
  const capture = (state, engine = "records") => {
    const rows = Array.from({ length: 7 }, (_, i) => packet(i, i < 5 ? state : "hit"));
    for (const row of rows) {
      delete row.input.asOf;
      delete row.probe.asOf;
    }
    return file(rows, null, { split: "dev", engine });
  };
  const a = capture("miss"),
    b = capture("hit");
  expect(pairedReport([...a, ...b]).paired.fullRetrieval).toMatchObject({
    eligible: 7,
    gained: 5,
    both: 2,
    sign: { positive: 5, negative: 0, tied: 2, pTwoSided: 0.0625 },
  });
  expect(() => pairedReport([...a, ...capture("hit", "gateway")])).toThrow(
    "Incomparable assignments",
  );
});

it("counts pressure pairs as sign units and excludes copied retrieval cost", () => {
  const file = files();
  const a = [packet(1), packet(2, "hit", 1), packet(3), packet(4, "hit", 3)];
  const pressure = { split: "stream-pressure-dev" };
  const fixed = {
    ...pressure,
    diagnostic: "neutral-evidence",
    engine: undefined,
    budget: undefined,
  };
  const left = file(
    a,
    a.map((p, i) => grade(p, i === 2 ? "correct" : "partial")),
    pressure,
  );
  const right = file(
    a,
    a.map((p, i) => grade(p, i === 2 ? "partial" : "correct")),
    fixed,
  );
  const result = pairedReport([...left, ...right]);
  expect(result.after.retrievalCost).toBeNull();
  expect(result.paired.correct).toMatchObject({
    gained: 3,
    lost: 1,
    sign: { positive: 1, negative: 0, tied: 1, pTwoSided: 1 },
  });
  const incomplete = file(a.slice(1), null, pressure);
  expect(() => pairedReport([...incomplete, ...incomplete])).toThrow("Unpaired pressure reference");
  a[0].input.packet[0][2] = "different title";
  expect(() => pairedReport([...left, ...file(a, null, fixed)])).toThrow(
    "Mismatched fixed evidence",
  );
});

it("rejects a different roster, corpus, split, clock, reference or evidence rubric", () => {
  const file = files();
  const a = packet(1);
  const left = file([a]);
  const later = "2026-12-25T00:00:00.000Z";
  const rerun = (probe = {}, options = {}) =>
    file(
      [
        {
          ...a,
          probe: { ...a.probe, ...probe },
          input: { ...a.input, asOf: probe.asOf ?? clock },
        },
      ],
      null,
      options,
    );
  for (const other of [
    file([a, packet(2)]),
    rerun({}, { corpus: hash("other") }),
    rerun({}, { split: "stream-transfer-dev" }),
    rerun({ asOf: later }),
    rerun({ answer: "different" }),
    rerun({ kind: "joint" }),
  ])
    expect(() => pairedReport([...left, ...other])).toThrow("Incomparable assignments");
});

it("pairs calibrated verdicts only under the same point rubric and still compares ungraded retrieval", () => {
  const file = files();
  const a = packet(1);
  const options = { split: "stream-transfer-dev" };
  const calibrated = { ...grade(a), obligations: 2 };
  const rubricHash = hash("first rubric");
  const left = file([a], [calibrated], options, { rubricHash });
  const right = file([a], [calibrated], options, { rubricHash });
  const result = pairedReport([...left, ...right]);
  expect(result.before.provenance).toMatchObject({
    grading: "points",
    gradingRubricSha256: rubricHash,
  });
  expect(result.paired.correct).toMatchObject({ eligible: 1, both: 1 });
  const retrieval = pairedReport([...left, ...file([a], null, options)]);
  expect(retrieval.paired.fullRetrieval.both).toBe(1);
  expect(retrieval.paired.correct.eligible).toBe(0);
  for (const other of [
    file([a], [calibrated], options, { rubricHash: hash("changed rubric") }),
    file([a], [grade(a)], options),
    file([a], [calibrated], options),
    file([a], [calibrated], options, { rubricHash: "invalid digest" }),
  ])
    expect(() => pairedReport([...left, ...other])).toThrow();
});

it("distinguishes lexical searches, vector coverage and fallback without accepting a changed vector pool", () => {
  const file = files();
  const packets = [packet(1), packet(2)];
  packets[1].lookups = ["different search"];
  const pool = {
    sha256: hash("document inventory"),
    vectorsSha256: hash("vector material"),
    documents: 4,
    cached: 3,
    missing: 1,
  };
  const semantic = {
    pool,
    searches: 2,
    queryHits: 1,
    queryMisses: 1,
    hybrid: 1,
    fallback: { queryMissing: 1, noVectors: 0, noPositiveCosine: 0 },
    livePairs: { visible: 8, outsideSample: 0, stale: 0, cacheMiss: 2, available: 6, compared: 3 },
  };
  const vector = (patch = {}) =>
    file(packets, null, { engine: "vectors", semantic: { ...semantic, ...patch } });
  const left = vector();
  const comparison = pairedReport([...file(packets), ...left]);
  expect(comparison.before.provenance.engine).toBe("records");
  expect(comparison.before.provenance.vectorCoverage).toBeUndefined();
  expect(comparison.after.provenance).toMatchObject({
    engine: "vectors",
    vectorPool: pool,
    vectorCoverage: { queryMisses: 1, hybrid: 1, livePairs: { cacheMiss: 2, compared: 3 } },
  });
  expect(pairedReport([...left, ...vector()]).paired.fullRetrieval.both).toBe(2);
  const warm = vector({
    queryHits: 2,
    queryMisses: 0,
    hybrid: 2,
    fallback: { ...semantic.fallback, queryMissing: 0 },
    livePairs: { ...semantic.livePairs, compared: 6 },
  });
  expect(pairedReport([...left, ...warm]).after.provenance.vectorCoverage).toMatchObject({
    queryMisses: 0,
    livePairs: { cacheMiss: 2, compared: 6 },
  });
  for (const other of [
    vector({ pool: { ...pool, sha256: hash("changed inventory") } }),
    vector({ pool: { ...pool, vectorsSha256: hash("different vectors") } }),
    vector({ pool: { ...pool, missing: 0 } }),
    vector({ queryMisses: 0 }),
    vector({ searches: 3, queryHits: 2, hybrid: 2 }),
    vector({ livePairs: { ...semantic.livePairs, compared: 4 } }),
    vector({ livePairs: { ...semantic.livePairs, compared: 7 } }),
    file(packets, null, { engine: "vectors" }),
    file(packets, null, { engine: "records", semantic }),
  ])
    expect(() => pairedReport([...left, ...other])).toThrow();
});

it("refuses two identically incomplete held-out captures and a development probe relabeled as held out", () => {
  const file = files();
  const probe = packet(1);
  const held = { ...probe, probe: { ...probe.probe, holdout: true } };
  const options = { split: "stream-longitudinal-holdout", publication: "diversity" };
  const a = file([held], null, options);
  expect(() => pairedReport([...a, ...a])).toThrow("Incomplete or changed holdout assignment");
  expect(() => pairedReport([...a, ...file([held], null, { split: "stream-holdout" })])).toThrow();
  const invalid = file([probe], null, options);
  expect(() => pairedReport([...invalid, ...invalid])).toThrow("Inconsistent held-out split");
  const dev = file([probe], null, { publication: "diversity" });
  expect(pairedReport([...dev, ...dev]).before.provenance.publication).toBe("diversity");
});

it("fails closed on invalid files, rankings, score rosters and mismatched grades", () => {
  const file = files();
  const a = packet(1),
    s = grade(a);
  const left = file([a], [s]);
  for (const other of [
    [left[0] + ".absent", "-"],
    file([]),
    file([a, a]),
    file([a], [s, s]),
    file([a], []),
    file([a], [{ ...s, id: "other" }]),
    file([a], [{ ...s, found: 0 }]),
    file([a], [{ ...s, verdict: "ungraded" }]),
    file([a], [s], {}, { packetSha256: hash("wrong") }),
    file([{ ...a, ranks: [0] }]),
    file([{ ...a, reachable: [false] }]),
    file([{ ...a, probe: { ...a.probe, holdout: true } }]),
    file([{ ...a, input: { ...a.input, question: "unrelated" } }]),
    file([a], null, { split: "other" }),
  ])
    expect(() => pairedReport([...left, ...other])).toThrow();
  expect(() => pairedReport([...left, left[0] + ".private", "-"])).toThrow(
    /^Unreadable or invalid comparison artifact$/,
  );
});

function reversedPacket() {
  const p = packet(1);
  p.input.packet.push(["B", "2026-12-17T11:00:00.000Z", "Earlier", "Old note"]);
  p.ids.push("older");
  p.hits[0].push("older");
  return p;
}

it.each(["ordered", "timeline", "scope", "cases"])(
  "compares the actual %s reader order without changing evidence labels or excluding ties",
  (stage) => {
    const file = files();
    const tie = packet(2);
    tie.input.packet.push(["B", clock, "Other", "Same instant"]);
    tie.ids.push("other");
    tie.hits[0].push("other");
    const packets = [reversedPacket(), tie];
    const rows = packets.map((p) => grade(p));
    const arm = (variant) => file(packets, rows, {}, {}, variant);
    const ordered = arm(stage);
    for (const variant of ["answer", "verify"]) {
      const result = pairedReport([...arm(variant), ...ordered]);
      expect(result.before.provenance.readerStage).toBe(variant);
      expect(result.after.provenance).toMatchObject({ readerStage: stage, knownReaderInputs: 2 });
      expect(result.samePacket).toEqual(result.paired);
      expect(result.sameInput).toMatchObject({ questions: 1, correct: { both: 1 } });
      expect(result.unknownInput).toBe(0);
      expect(result.before.readerInputBytes).toBe(result.after.readerInputBytes);
      expect(JSON.stringify(result)).not.toMatch(/private|ribbon|case-|older|Earlier|Old note/);
    }
    const same = pairedReport([...ordered, ...arm("timeline")]);
    expect(same.sameInput).toEqual(same.paired);
  },
);

it("separates unprovable legacy reader order from known packet identity", () => {
  const file = files();
  const packets = [reversedPacket(), packet(2)];
  const rows = packets.map((p) => grade(p));
  const bound = file(packets, rows, {}, {}, "answer");
  const legacy = file(packets, rows);
  const result = pairedReport([...legacy, ...bound]);
  expect(result.before.provenance).toMatchObject({ readerStage: "legacy", knownReaderInputs: 1 });
  expect(result.samePacket).toEqual(result.paired);
  expect(result.unknownInput).toBe(1);
  expect(result.sameInput.questions).toBe(1);
  for (const other of [file(packets), file(packets, rows, {}, { packetSha256: undefined })]) {
    const unknown = pairedReport([...other, ...bound]);
    expect(unknown.unknownInput).toBe(2);
    expect(unknown.sameInput.questions).toBe(0);
  }
});

it("refuses a stale presentation, swapped stage or a reader binding detached from the packet", () => {
  const file = files();
  const packets = [reversedPacket()];
  const rows = [grade(packets[0])];
  const good = file(packets, rows, {}, {}, "ordered");
  const packetHash = pairedReport([...good, ...good]).before.provenance.packetsSha256;
  const reader = readerBinding("ordered", packetHash, hash("private answers"), packets);
  for (const change of [
    { reader: { ...reader, stage: "answer" } },
    { reader: { ...reader, stage: "unknown" } },
    { reader: { ...reader, bindingSha256: hash("other") } },
    { reader: { ...reader, answerSha256: hash("other") } },
    { reader, packetSha256: undefined },
  ])
    expect(() => pairedReport([...good, ...file(packets, rows, {}, change)])).toThrow();
  packets[0].input.packet[1][2] = "Updated";
  expect(() => pairedReport([...good, ...file(packets, rows, {}, { reader })])).toThrow(
    /presentation/,
  );
});
