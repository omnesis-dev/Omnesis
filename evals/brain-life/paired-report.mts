// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Read-only comparison of like splits. Use "-" for an unscored retrieval run.
 * tsx evals/brain-life/paired-report.mts packetsA scoreA packetsB scoreB */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { z } from "zod";
import { assertHoldoutRoster } from "./holdout-roster.mjs";
import {
  orderByRecord,
  readerBinding,
  readerInput,
  readerStages,
  type ReaderStage,
} from "./reader-input.mjs";

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const digest = (value: unknown) => hash(JSON.stringify(value));
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative();
const text = z.string().min(1);
const at = z.iso.datetime();
const kind = z.enum([
  "joint",
  "history",
  "paraphrase",
  "ambiguous",
  "absent",
  "multilingual",
  "native",
]);
const strings = z.array(text);
const passage = z.tuple([text, z.string(), z.string(), z.string()]);
const reader = z.strictObject({
  id: text,
  question: text,
  asOf: at.optional(),
  packet: z.array(passage).max(8),
});
const packet = z.object({
  probe: z.object({
    id: text,
    question: text,
    kind,
    asOf: at.optional(),
    holdout: z.boolean().optional(),
    answer: text,
    evidence: z.array(
      z.object({
        key: text,
        part: z.enum(["early", "bridge", "late", "distraction", "native"]),
        anchor: text,
      }),
    ),
  }),
  gold: z.array(z.object({ id: text, anchor: text })),
  // Preserve the original field order when measuring the exact reader prompt.
  input: z.custom<z.infer<typeof reader>>((v) => reader.safeParse(v).success),
  ids: strings,
  ranks: z.array(count),
  reachable: z.array(z.boolean()),
  hits: z.array(strings),
  connections: z.array(strings),
  lookups: strings,
  ms: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
// The document inventory and the actual vectors are independent. Even a
// warm document cache does not guarantee a vector for every search phrase.
const semantic = z.object({
  pool: z.object({
    sha256: sha,
    vectorsSha256: sha,
    documents: count,
    cached: count,
    missing: count,
  }),
  searches: count,
  queryHits: count,
  queryMisses: count,
  hybrid: count,
  fallback: z.object({ queryMissing: count, noVectors: count, noPositiveCosine: count }),
  livePairs: z.object({
    visible: count,
    outsideSample: count,
    stale: count,
    cacheMiss: count,
    available: count,
    compared: count,
  }),
});
const capture = z.object({
  split: z.enum([
    "dev",
    "stream-dev",
    "stream-transfer-dev",
    "stream-pressure-dev",
    "holdout",
    "stream-holdout",
    "stream-transfer-holdout",
    "stream-pressure-holdout",
    "stream-longitudinal-holdout",
  ]),
  publication: z.enum(["diversity", "all"]).optional(),
  corpus: sha,
  engine: z.enum(["fts", "records", "gateway", "hybrid", "vectors"]).optional(),
  budget: z
    .string()
    .regex(/^[1-8]$/)
    .optional(),
  links: z.enum(["on", "off"]).optional(),
  diagnostic: z.literal("neutral-evidence").optional(),
  libraryHash: sha.optional(),
  semantic: semantic.optional(),
  packets: z.array(packet).min(1).max(1000),
});
const score = z.object({
  id: text,
  kind,
  complete: z.boolean(),
  found: count,
  required: count,
  read: count,
  searches: count,
  missing: z.boolean(),
  disposition: z.boolean(),
  ungrounded: count,
  sources: z.boolean(),
  anchored: count,
  judged: z.boolean(),
  strict: z.boolean(),
  fullProof: z.boolean(),
  acceptedProof: z.boolean(),
  obligations: count.optional(),
  verdict: z.enum([
    "correct",
    "partial",
    "contradicted",
    "unsupported",
    "unnecessary_abstention",
    "missing",
    "ungraded",
  ]),
});
const scores = z.object({
  rows: z.array(score),
  packetSha256: sha.optional(),
  rubricHash: sha.optional(),
  reader: z
    .strictObject({
      stage: z.enum(readerStages),
      answerSha256: sha,
      bindingSha256: sha,
    })
    .optional(),
});
type Packet = z.infer<typeof packet>;
type Score = z.infer<typeof score>;

function load<T>(path: string, schema: z.ZodType<T>) {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw Error();
    const bytes = readFileSync(path);
    return { sha256: hash(bytes), value: schema.parse(JSON.parse(bytes.toString("utf8"))) };
  } catch {
    // Never echo filesystem paths, questions, references or validation payloads.
    throw Error("Unreadable or invalid comparison artifact");
  }
}

const unsafe = (s: Score) => s.verdict === "contradicted" || s.verdict === "unsupported";
function observation(
  p: Packet,
  s: Score | undefined,
  dated: boolean,
  stage: ReaderStage | "legacy" | undefined,
) {
  const { probe, gold, input, ids, ranks, lookups } = p;
  const required = gold.length;
  const found = ranks.filter(Boolean).length;
  const complete = required > 0 && found === required;
  const hits = new Set([...p.hits.flat(), ...p.connections.flat()]);
  if (
    input.id !== probe.id ||
    input.question !== probe.question ||
    input.asOf !== probe.asOf ||
    dated !== !!probe.asOf ||
    (probe.kind === "absent") !== (required === 0) ||
    ids.length !== input.packet.length ||
    new Set(ids).size !== ids.length ||
    input.packet.some(([label], i) => label !== String.fromCharCode(65 + i)) ||
    p.hits.length !== lookups.length ||
    ids.some((id) => !hits.has(id)) ||
    [probe.evidence, ranks, p.reachable].some((rows) => rows.length !== required) ||
    gold.some(({ id, anchor }, i) => {
      const ref = probe.evidence[i]!;
      const rank = ids.findIndex((d, j) => d === id && input.packet[j]![3].includes(anchor)) + 1;
      return (
        ref.anchor !== anchor ||
        (ref.part === "native" && ref.key !== id) ||
        ranks[i] !== rank ||
        p.reachable[i] !== hits.has(id)
      );
    })
  )
    throw Error("Inconsistent retrieval or reference");
  if (s) {
    const strict =
      s.judged && s.sources && s.disposition && !s.ungrounded && (complete || !required);
    if (
      s.kind !== probe.kind ||
      s.required !== required ||
      s.found !== found ||
      s.complete !== complete ||
      s.read !== ids.length ||
      s.searches !== lookups.length ||
      s.anchored > required ||
      (s.sources && gold.some((g) => !ids.includes(g.id))) ||
      (!s.sources && s.anchored === required) ||
      s.missing !== (s.verdict === "missing") ||
      s.judged !== (s.verdict === "correct") ||
      s.strict !== strict ||
      s.fullProof !== (strict && s.anchored === required) ||
      (s.acceptedProof && !s.fullProof)
    )
      throw Error("Score disagrees with packet or rubric");
  }
  const graded = s && !s.missing && s.verdict !== "ungraded" ? s : undefined;
  const candidate = required > 0 && p.reachable.every(Boolean);
  // Older scores bind the packet but not the reader variant. If the two
  // historical presentations coincide, the serialized input is still known.
  // Without a packet binding there is no reader comparison to make.
  const raw = JSON.stringify(input);
  const presented =
    stage === "legacy"
      ? JSON.stringify(orderByRecord(input)) === raw
        ? raw
        : undefined
      : stage
        ? JSON.stringify(readerInput(stage, input))
        : undefined;
  return { p, s, graded, required, found, complete, candidate, raw, presented };
}
type Row = ReturnType<typeof observation>;

function vectorCoverage(run: z.infer<typeof capture>) {
  if (run.engine !== "vectors") {
    if (run.semantic) throw Error("Unexpected vector coverage");
    return;
  }
  if (!run.semantic || !run.split.startsWith("stream-")) throw Error("Missing vector timeline");
  const { pool, ...coverage } = run.semantic;
  const { searches, queryHits, queryMisses, hybrid, fallback, livePairs: pairs } = coverage;
  if (
    pool.documents !== pool.cached + pool.missing ||
    searches !== run.packets.reduce((sum, p) => sum + p.lookups.length, 0) ||
    searches !== queryHits + queryMisses ||
    queryMisses !== fallback.queryMissing ||
    queryHits !== hybrid + fallback.noVectors + fallback.noPositiveCosine ||
    pairs.visible !== pairs.available + pairs.cacheMiss + pairs.outsideSample + pairs.stale ||
    pairs.cacheMiss > pool.missing * searches ||
    pairs.compared < hybrid + fallback.noPositiveCosine ||
    pairs.compared > pairs.available ||
    pairs.compared > pool.cached * (queryHits - fallback.noVectors) ||
    pairs.available - pairs.compared > pool.cached * queryMisses
  )
    throw Error("Inconsistent vector coverage");
  return coverage;
}

function arm(packetFile: string, scoreFile: string) {
  const { value: run, sha256 } = load(packetFile, capture);
  assertHoldoutRoster(run.split, run.packets);
  const file = scoreFile === "-" ? undefined : load(scoreFile, scores);
  const binding = file?.value.packetSha256;
  const gradingRubricSha256 = file?.value.rubricHash;
  const presentation = file?.value.reader;
  if (
    presentation &&
    (!binding ||
      readerBinding(presentation.stage, sha256, presentation.answerSha256, run.packets)
        .bindingSha256 !== presentation.bindingSha256)
  )
    throw Error("Inconsistent reader presentation");
  const stage = presentation?.stage ?? (binding ? "legacy" : undefined);
  if (
    (gradingRubricSha256 && run.split !== "stream-transfer-dev") ||
    file?.value.rows.some((r) => (r.obligations !== undefined) !== !!gradingRubricSha256)
  )
    throw Error("Inconsistent grading rubric");
  const fixed = !!run.diagnostic;
  if (
    (fixed && !run.split.startsWith("stream-pressure-")) ||
    (!fixed && (!run.engine || !run.budget)) ||
    (file && run.split.endsWith("holdout") && !binding) ||
    (binding && binding !== sha256)
  )
    throw Error("Incompatible packet provenance");
  const byId = new Map(file?.value.rows.map((s) => [s.id, s] as const));
  if (file && (byId.size !== file.value.rows.length || byId.size !== run.packets.length))
    throw Error("Duplicate or incomplete score roster");
  const rows = new Map<string, Row>();
  for (const p of run.packets) {
    const id = p.probe.id;
    if (rows.has(id) || (file && !byId.has(id))) throw Error("Duplicate or unmatched question");
    rows.set(id, observation(p, byId.get(id), run.split.startsWith("stream-"), stage));
  }
  // Compare canonical assignments, independently of file order. Never infer
  // equivalent references just because their IDs or anchor counts agree.
  const ordered = [...rows.keys()].sort().map((id) => rows.get(id)!.p);
  const assignment = {
    split: run.split,
    corpusSha256: run.corpus,
    staticSample:
      !run.split.startsWith("stream-") && (run.engine === "gateway" || run.engine === "hybrid"),
    questionsAndCutoffsSha256: digest(ordered.map(({ probe: q }) => [q.id, q.question, q.asOf])),
    rubricSha256: digest(ordered.map(({ probe: q, gold }) => [q.id, q.kind, q.evidence, gold])),
    referencesSha256: digest(ordered.map(({ probe: q }) => [q.id, q.answer])),
  };
  const provenance = {
    packetsSha256: sha256,
    scoresSha256: file?.sha256 ?? null,
    scoreBinding: binding ? "file-sha256" : file ? "row-checks-only" : "none",
    readerStage: stage ?? null,
    readerBindingSha256: presentation?.bindingSha256 ?? null,
    knownReaderInputs: [...rows.values()].filter((r) => r.presented !== undefined).length,
    grading: gradingRubricSha256 ? "points" : file ? "grade" : "none",
    gradingRubricSha256,
    engine: run.engine,
    budget: run.budget,
    links: run.links,
    diagnostic: run.diagnostic,
    publication: run.publication,
    librarySha256: run.libraryHash,
    vectorPool: run.semantic?.pool,
    vectorCoverage: vectorCoverage(run),
  };
  return { assignment, rows, report: { provenance, ...describe([...rows.values()], fixed) } };
}

function describe(rows: Row[], fixed: boolean) {
  const countWhere = (f: (row: Row) => boolean) => rows.filter(f).length;
  const sum = (f: (row: Row) => number) => rows.reduce((total, row) => total + f(row), 0);
  const times = rows.map((r) => r.p.ms).sort((a, b) => a - b);
  const round = (n: number) => Math.round(n * 1000) / 1000;
  const quantile = (p: number) => round(times[Math.floor(times.length * p)]!);
  const evidence = rows.filter((r) => r.required);
  const graded = rows.flatMap((r) => (r.graded ? [r.graded] : []));
  const cited = graded.filter((s) => s.required);
  const judgments = {
    graded: graded.length,
    correct: graded.filter((s) => s.judged).length,
    unsafe: graded.filter(unsafe).length,
    contradicted: graded.filter((s) => s.verdict === "contradicted").length,
    unsupported: graded.filter((s) => s.verdict === "unsupported").length,
    acceptedProof: graded.filter((s) => s.acceptedProof).length,
    acceptedWithEvidence: cited.filter((s) => s.acceptedProof).length,
    acceptedAbsent: graded.filter((s) => !s.required && s.kind === "absent" && s.acceptedProof)
      .length,
    gradedWithEvidence: cited.length,
    allSources: cited.filter((s) => s.sources).length,
    anchorsRequired: cited.reduce((n, s) => n + s.required, 0),
    anchorsQuoted: cited.reduce((n, s) => n + s.anchored, 0),
    unmatchedQuotes: graded.reduce((n, s) => n + s.ungrounded, 0),
  };
  // Exclusive first failed requirement for acceptedProof. This ordering
  // describes observable gaps, not the cause of an incorrect answer.
  const stages = {
    noScore: 0,
    missing: 0,
    ungraded: 0,
    candidate: 0,
    passage: 0,
    verdict: 0,
    decision: 0,
    citation: 0,
    anchor: 0,
    validator: 0,
    accepted: 0,
  };
  for (const { s, required, candidate, complete } of rows) {
    if (!s) stages.noScore++;
    else if (s.missing) stages.missing++;
    else if (s.verdict === "ungraded") stages.ungraded++;
    else if (required && !candidate) stages.candidate++;
    else if (required && !complete) stages.passage++;
    else if (!s.judged) stages.verdict++;
    else if (!s.disposition) stages.decision++;
    else if (!s.strict) stages.citation++;
    else if (!s.fullProof) stages.anchor++;
    else if (!s.acceptedProof) stages.validator++;
    else stages.accepted++;
  }
  return {
    questions: rows.length,
    retrieval: {
      withEvidence: evidence.length,
      candidatesComplete: countWhere((r) => r.candidate),
      complete: countWhere((r) => r.complete),
      required: sum((r) => r.required),
      visible: sum((r) => r.found),
    },
    // The fixed diagnostic reuses the neutral question's lookup and reads.
    // It changes the reader input but incurred no separate retrieval work.
    readerInputBytes: sum((r) => Buffer.byteLength(r.raw)),
    retrievalCost: fixed
      ? null
      : {
          searches: sum((r) => r.p.lookups.length),
          reads: sum((r) => r.p.ids.length),
          totalMs: round(sum((r) => r.p.ms)),
          p50Ms: quantile(0.5),
          p95Ms: quantile(0.95),
        },
    judgments,
    stages,
  };
}

// Two-sided exact sign test. Double the smaller binomial tail under p=1/2.
// The input cap keeps 2^-n representable. No discordant units means no test.
function signTest(delta: Map<string, number>) {
  const units = [...delta.values()];
  const positive = units.filter((d) => d > 0).length,
    negative = units.filter((d) => d < 0).length;
  const n = positive + negative;
  let mass = 2 ** -n,
    tail = mass;
  for (let k = 1; k <= Math.min(positive, negative); k++) {
    mass = (mass * (n - k + 1)) / k;
    tail += mass;
  }
  return {
    positive,
    negative,
    tied: units.length - n,
    pTwoSided: n ? Math.min(1, 2 * tail) : null,
  };
}

type Pair = { before: Row; after: Row; unit: string };
function transitions(pairs: Pair[]) {
  function compare(value: (row: Row) => boolean | undefined) {
    const delta = new Map<string, number>();
    let gained = 0,
      lost = 0,
      both = 0,
      neither = 0;
    for (const { before, after, unit } of pairs) {
      const a = value(before),
        b = value(after);
      if (a === undefined || b === undefined) continue;
      if (a && b) both++;
      else if (a) lost++;
      else if (b) gained++;
      else neither++;
      delta.set(unit, (delta.get(unit) ?? 0) + Number(b) - Number(a));
    }
    return {
      eligible: gained + lost + both + neither,
      gained,
      lost,
      both,
      neither,
      sign: signTest(delta),
    };
  }
  return {
    questions: pairs.length,
    fullRetrieval: compare((r) => (r.required ? r.complete : undefined)),
    // A missing answer or judge cannot earn a success, but tells us
    // nothing about safety. An unscored retrieval arm has no outcome.
    correct: compare((r) => r.s?.judged),
    acceptedProof: compare((r) => r.s?.acceptedProof),
    acceptedWithEvidence: compare((r) => (r.required ? r.s?.acceptedProof : undefined)),
    acceptedAbsent: compare((r) =>
      !r.required && r.s?.kind === "absent" ? r.s.acceptedProof : undefined,
    ),
    missing: compare((r) => r.s?.missing),
    ungraded: compare((r) => r.s && r.s.verdict === "ungraded"),
    unsafe: compare((r) => r.graded && unsafe(r.graded)),
    correctToUnsafe: pairs.filter(
      ({ before: a, after: b }) => a.graded?.judged && b.graded && unsafe(b.graded),
    ).length,
    unsafeToCorrect: pairs.filter(
      ({ before: a, after: b }) => b.graded?.judged && a.graded && unsafe(a.graded),
    ).length,
  };
}

export function pairedReport(args: readonly string[]) {
  if (args.length !== 4) throw Error("Expected packetsA scoreA|- packetsB scoreB|-");
  const a = arm(args[0]!, args[1]!),
    b = arm(args[2]!, args[3]!);
  if (digest(a.assignment) !== digest(b.assignment)) throw Error("Incomparable assignments");
  const left = a.report.provenance,
    right = b.report.provenance;
  if (
    left.scoresSha256 &&
    right.scoresSha256 &&
    left.gradingRubricSha256 !== right.gradingRubricSha256
  )
    throw Error("Incomparable grading rubrics");
  if (left.vectorPool && right.vectorPool && digest(left.vectorPool) !== digest(right.vectorPool))
    throw Error("Incomparable vector pools");
  const pressure = a.assignment.split.startsWith("stream-pressure-");
  const units = new Map<string, Pair[]>();
  const pairs = [...a.rows].map(([id, before]) => {
    const { probe, gold } = before.p;
    const unit = pressure
      ? digest([probe.asOf, probe.kind, probe.answer, probe.evidence, gold])
      : id;
    const pair = { before, after: b.rows.get(id)!, unit };
    units.set(unit, [...(units.get(unit) ?? []), pair]);
    return pair;
  });
  if (pressure) {
    const evidence = ({ p }: Row) =>
      digest([p.input.packet, p.ids, p.lookups, p.hits, p.connections]);
    for (const group of units.values()) {
      const [x, y] = group;
      if (group.length !== 2 || !x || !y || x.before.p.probe.question === y.before.p.probe.question)
        throw Error("Unpaired pressure reference");
      if (
        (a.report.provenance.diagnostic && evidence(x.before) !== evidence(y.before)) ||
        (b.report.provenance.diagnostic && evidence(x.after) !== evidence(y.after))
      )
        throw Error("Mismatched fixed evidence");
    }
  }
  return {
    format: 2,
    ...a.assignment,
    method: {
      signUnit: pressure ? "net eligible change per shared cutoff and reference" : "question",
      test: "Two-sided exact sign test, ties excluded. Descriptive only. Stories can overlap. No multiplicity adjustment.",
      eligibility:
        "Retrieval requires a target. Success and proof count all assignments with scores on both arms. Missing answers and ungraded responses earn no success and have separate transitions. Safety requires two graded responses. Gained unsafe means newly unsupported or contradicted.",
      sameInput:
        "Identical per-question JSON after reader ordering, including labels, titles, source times and passages. Excludes unknown presentations. A legacy packet binding suffices only when both historical orders coincide. Reader instructions, batch context and model settings can differ. samePacket uses retrieval order regardless of reader.",
      stages:
        "First observed gap from scoring availability through accepted proof. Proof includes correct abstentions. Citation coverage excludes no-target questions.",
      cost: "Sum of UTF-8 packet JSON bytes, invariant under reader ordering. Lookup/read times use sorted index floor(n*p) and exclude models and indexing. Fixed evidence has no independent retrieval cost.",
      provenance:
        "The assignment rubric covers question type, source keys and literal anchors. Point grading has a separate rubric digest. Judge settings are unknown. Row checks alone cannot verify which input was graded.",
      vectors:
        "Vector runs share the same document inventory and cached document vectors when both arms use them. Query misses fall back to lexical search. Live pair counts repeat each visible document per search.",
    },
    before: a.report,
    after: b.report,
    paired: transitions(pairs),
    samePacket: transitions(pairs.filter((r) => r.before.raw === r.after.raw)),
    unknownInput: pairs.filter(
      (r) => r.before.presented === undefined || r.after.presented === undefined,
    ).length,
    sameInput: transitions(
      pairs.filter(
        (r) => r.before.presented !== undefined && r.before.presented === r.after.presented,
      ),
    ),
  };
}

if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(pairedReport(process.argv.slice(2)), null, 2) + "\n");
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : "Comparison failed") + "\n");
    process.exitCode = 1;
  }
}
