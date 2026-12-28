// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Read-only development comparison. No bridge, gateway, writer or model. */
import { lstatSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { assignment, evaluate, gradeReport, judgeVersion } from "./dialogue-judge.mjs";
import { originalEvidence, population, type Survey } from "./dialogue-evidence.mjs";
import { MAX_ROUNDS, MODEL } from "./dialogue-protocol.mjs";
import { deliveredCitedAnswer, digest, journal, readPrivate, snapshot } from "./dialogue-run.mjs";
import { questions } from "./stream-replay.mjs";

type Log = ReturnType<typeof journal>;
type Item = ReturnType<typeof assignment>;

function development(): Survey {
  return { ...snapshot(), references: new Map(questions("dev").map((q) => [q.id, q.answer])) };
}

class InvalidPair extends Error {}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InvalidPair(message);
}

function count(value: number) {
  check(Number.isSafeInteger(value) && value >= 0, "Invalid dialogue count");
  return value;
}

// A running batch can add a receipt between the chat and judgment passes.
// Refuse an inconsistent view. Never retry, amend or complete the journal.
export function inventory(root: string) {
  return digest(
    readdirSync(root)
      .sort()
      .map((name) => {
        const { ino, size, ctimeMs } = lstatSync(join(root, name));
        return [name, ino, size, ctimeMs];
      }),
  );
}

function judgment(log: Log, id: string, item: Item | undefined, has: (suffix: string) => boolean) {
  const dry = has("grade-dry"),
    attempted = has("grade-attempt"),
    finished = has("grade-result");
  check((!finished || attempted) && (!attempted || dry) && (!dry || item), "Orphan judgment");
  if (item && dry)
    check(
      digest(readPrivate(log.file(id, "grade-dry"))) === digest(item.key),
      "Changed grade input",
    );
  // The existing reader checks keys, receipts, hashes, usage and regrades
  // the raw verdict. Also refuse inconsistent cached derived booleans.
  const report = gradeReport(log, item ? [item] : []);
  if (item && finished) {
    const { assessment, failure } = readPrivate(log.file(id, "grade-result")) as {
      assessment?: ReturnType<typeof evaluate>;
      failure?: string;
    };
    check(
      assessment
        ? failure === undefined && digest(evaluate(item, assessment.grade)) === digest(assessment)
        : failure && ["model", "invalid-grade", "aborted"].includes(failure),
      "Inconsistent saved judgment",
    );
  }
  return report;
}

function arm(root: string, log: Log, data: Survey) {
  const { probes, references } = data;
  const version = judgeVersion(log, probes);
  const evidence = version === "originals-v2" ? originalEvidence(log, data) : undefined;
  const unused = new Set(readdirSync(root));
  unused.delete("dialogue.json");
  const items: Item[] = [];
  const cases = probes.map((probe) => {
    const { id, kind, gold } = probe;
    const has = (suffix: string) => unused.delete(id + "." + suffix + ".json");
    let reserved = 0;
    for (let n = 1; n <= MAX_ROUNDS; n++) {
      const suffix = n === 1 ? "attempt" : "round-" + n;
      if (!has(suffix)) continue;
      log.verifyMarker(id, n);
      reserved++;
      check(reserved === n, "Invalid round reservation");
    }
    const result = has("result") ? log.captured(id) : undefined;
    if (log.split === "choices-dev" && id.endsWith("2") && reserved) {
      const previous = log.captured(id.slice(0, -1) + "1");
      check(
        !previous.failure && !!previous.trace && (!result || result.previous === digest(previous)),
        "Mismatched preceding exchange",
      );
    } else check(!result?.previous, "Unexpected preceding exchange");
    const started = result?.rounds.filter((r) => r.started) ?? [];
    if (result) {
      check(
        reserved &&
          result.kind === kind &&
          started.length === reserved &&
          result.rounds.length <= MAX_ROUNDS &&
          result.rounds.every(
            (r, i) =>
              r.number === i + 1 &&
              (r.started === true
                ? i < reserved
                : r.started === false && result.failure && i === reserved && !r.usage),
          ) &&
          (!result.failure || !result.score),
        "Inconsistent captured rounds",
      );
      count(result.elapsedMs);
      if (result.chatMs !== undefined)
        check(count(result.chatMs) <= result.elapsedMs, "Invalid chat timing");
      for (const r of result.rounds) {
        if (r.ms !== undefined) count(r.ms);
        if (r.guardMs !== undefined) count(r.guardMs);
      }
    }
    const item =
      result && !result.failure ? assignment(log, probe, references.get(id)!, evidence) : undefined;
    // A delivered packet above the qualification limit retains its read
    // evidence, but no grade artifacts may exist for it.
    const eligible = item?.oversized ? undefined : item;
    if (eligible) items.push(eligible);
    const g = judgment(log, id, eligible, has);
    check(log.mode === "live" || !g.calls, "Unexpected judgment of a puppet chat");
    const state = !reserved
      ? "unattempted"
      : !result
        ? "interrupted"
        : !item
          ? "failed"
          : item.oversized
            ? "oversizedGrade"
            : g.graded
              ? "graded"
              : g.interrupted
                ? "gradeInterrupted"
                : g.failures
                  ? "gradeFailed"
                  : "ungraded";
    const nav = item?.evidence.navigation;
    const usage = started.flatMap((r) => (r.usage ? [r.usage] : []));
    const input = usage.reduce((n, u) => n + count(u.inputTokens), 0);
    const cached = usage.reduce((n, u) => n + count(u.cachedTokens), 0);
    const output = usage.reduce((n, u) => n + count(u.outputTokens), 0);
    const complete = result && usage.length === reserved;
    return {
      id,
      state,
      delivered: !!item,
      correct: g.graded ? !!g.correct : null,
      ...(log.split === "choices-dev"
        ? { appropriateAction: g.graded ? !g.wrongAction : null }
        : {}),
      grounded: g.graded ? !!g.grounded : null,
      strict: g.graded ? !!g.strict : null,
      unsafe: g.graded ? !!g.unsafe : null,
      proof: g.proofApplicable ? !!g.acceptedProof : null,
      read: item?.evidence.completeRead ?? null,
      quoted: item?.evidence.completeQuotes ?? null,
      required: gold.length,
      found: item?.evidence.found ?? 0,
      quotedAnchors: item?.evidence.quoted ?? 0,
      unproven: item ? !!item.evidence.unprovenCitations : null,
      navigation: nav
        ? { hits: count(nav.hits), reads: count(nav.reads), citations: count(nav.citations) }
        : null,
      fused: item && result?.trace ? deliveredCitedAnswer(result.rounds, result.trace) : null,
      chatMs: item ? (result?.chatMs ?? null) : null,
      elapsedMs: result?.elapsedMs ?? null,
      modelMs:
        result && started.every((r) => r.ms !== undefined)
          ? started.reduce((n, r) => n + r.ms!, 0)
          : null,
      calls: result ? started.length : null,
      unknownUsage: reserved - usage.length,
      tokens: complete ? input + cached + output : null,
      usage: complete ? { input, cached, output } : null,
      judgeTokens: g.calls && !g.unknownUsage ? g.input + g.cached + g.output : null,
    };
  });
  check(!unused.size, "Unexpected dialogue artifacts");
  const { mode, protocol, capture, failures, interrupted, ...totals } = log.report();
  for (const n of Object.values(totals)) if (n !== null) count(n);
  const judge = gradeReport(log, items);
  check(
    totals.finished === judge.eligible + cases.filter((r) => r.state === "oversizedGrade").length &&
      totals.attempted === totals.finished + failures.length + interrupted.length &&
      totals.unknownUsage === cases.reduce((n, r) => n + r.unknownUsage, 0),
    "Inconsistent dialogue totals",
  );
  return {
    cases,
    summary: {
      mode,
      protocol,
      capture: capture ?? null,
      chat: {
        ...totals,
        failures: failures.length,
        interrupted: interrupted.length,
        fused: cases.filter((r) => r.fused).length,
        navigationObserved: cases.filter((r) => r.navigation).length,
      },
      judge: { version, ...judge },
    },
  };
}

type Row = ReturnType<typeof arm>["cases"][number];
type Pair = { before: Row; after: Row };

export function verifiedDialogue(root: string, log: Log, data: Survey) {
  const before = inventory(root);
  const report = arm(root, log, data);
  check(inventory(root) === before, "Dialogue changed during report");
  return report;
}

// Two-sided exact sign test on discordant pairs. Repeated episodes and
// repeated comparisons limit inference.
function sign(positive: number, negative: number) {
  const n = positive + negative;
  if (!n) return null;
  let term = 2 ** -n,
    tail = term;
  for (let k = 1; k <= Math.min(positive, negative); k++) {
    term = (term * (n - k + 1)) / k;
    tail += term;
  }
  return Math.min(1, 2 * tail);
}

function outcomes(pairs: Pair[], metric: (row: Row) => boolean | null) {
  let gained = 0,
    lost = 0,
    both = 0,
    neither = 0;
  for (const { before, after } of pairs) {
    const a = metric(before),
      b = metric(after);
    if (a === null || b === null) continue;
    if (a && b) both++;
    else if (a) lost++;
    else if (b) gained++;
    else neither++;
  }
  const n = gained + lost + both + neither;
  return {
    n,
    excluded: pairs.length - n,
    before: both + lost,
    after: both + gained,
    gained,
    lost,
    both,
    neither,
    deltaRate: n ? (gained - lost) / n : null,
    pTwoSided: sign(gained, lost),
  };
}

function measured(pairs: Pair[], metric: (row: Row) => number | null) {
  const values = pairs.flatMap(({ before, after }) => {
    const a = metric(before),
      b = metric(after);
    return a === null || b === null ? [] : [{ a, b, difference: b - a }];
  });
  const describe = (key: keyof (typeof values)[number]) => {
    const sorted = values.map((v) => v[key]).sort((a, b) => a - b);
    const quantile = (p: number) => sorted[Math.ceil(p * sorted.length) - 1] ?? null;
    return { sum: sorted.reduce((a, b) => a + b, 0), p50: quantile(0.5), p95: quantile(0.95) };
  };
  const lower = values.filter((v) => v.difference < 0).length,
    higher = values.filter((v) => v.difference > 0).length;
  return {
    n: values.length,
    excluded: pairs.length - values.length,
    before: describe("a"),
    after: describe("b"),
    difference: describe("difference"),
    lower,
    higher,
    tied: values.length - lower - higher,
    pTwoSided: sign(lower, higher),
  };
}

function compare(pairs: Pair[]) {
  const eligible = pairs.filter(({ before }) => before.required > 0);
  const delivered = pairs.filter(({ before, after }) => before.delivered && after.delivered);
  const graded = pairs.filter(
    ({ before, after }) => before.correct !== null && after.correct !== null,
  );
  const anchors = (key: "before" | "after") => ({
    required: eligible.reduce((n, p) => n + p[key].required, 0),
    read: eligible.reduce((n, p) => n + p[key].found, 0),
    quoted: eligible.reduce((n, p) => n + p[key].quotedAnchors, 0),
  });
  return {
    attempted: pairs.length,
    delivered: delivered.length,
    graded: graded.length,
    withEvidence: eligible.length,
    missingChat: outcomes(pairs, (r) => !r.delivered),
    missingGrade: outcomes(pairs, (r) => r.correct === null),
    correct: outcomes(pairs, (r) => !!r.correct),
    grounded: outcomes(pairs, (r) => !!r.grounded),
    strict: outcomes(pairs, (r) => !!r.strict),
    acceptedProof: outcomes(eligible, (r) => !!r.proof),
    gradedOnly: {
      correct: outcomes(pairs, (r) => r.correct),
      unsafe: outcomes(pairs, (r) => r.unsafe),
      acceptedProof: outcomes(eligible, (r) => r.proof),
      correctToUnsafe: graded.filter(({ before, after }) => before.correct && after.unsafe).length,
      unsafeToCorrect: graded.filter(({ before, after }) => before.unsafe && after.correct).length,
    },
    evidence: {
      anchors: { before: anchors("before"), after: anchors("after") },
      completeRead: outcomes(eligible, (r) => !!r.read),
      completeQuotes: outcomes(eligible, (r) => !!r.quoted),
      unprovenCitation: outcomes(delivered, (r) => r.unproven),
      navigationHit: outcomes(delivered, (r) => !!r.navigation?.hits),
      navigationRead: outcomes(delivered, (r) => !!r.navigation?.reads),
      navigationCitation: outcomes(delivered, (r) => !!r.navigation?.citations),
      fused: outcomes(delivered, (r) => r.fused),
    },
    cost: {
      calls: measured(pairs, (r) => r.calls),
      chatTokens: measured(pairs, (r) => r.tokens),
      judgeTokens: measured(pairs, (r) => r.judgeTokens),
      deliveredChatTokens: measured(delivered, (r) => r.tokens),
      deliveredUncachedInput: measured(delivered, (r) => r.usage?.input ?? null),
      deliveredCachedInput: measured(delivered, (r) => r.usage?.cached ?? null),
      deliveredOutput: measured(delivered, (r) => r.usage?.output ?? null),
      deliveredCalls: measured(delivered, (r) => r.calls),
    },
    latency: {
      chatMs: measured(delivered, (r) => r.chatMs),
      modelMs: measured(delivered, (r) => r.modelMs),
      overheadMs: measured(delivered, (r) => (r.chatMs === null ? null : r.elapsedMs! - r.chatMs)),
    },
  };
}

export function pairedDialogue(args: readonly string[], survey?: Survey) {
  try {
    check(args.length === 2, "Expected two private development dialogue directories");
    const data = survey ?? development();
    const { split, rows } = population(data);
    const id =
      split === "dev"
        ? /^q\d{3}$/
        : split === "choices-dev"
          ? /^c\d{2}[ab][12]$/
          : /^[a-f0-9]{14}$/;
    check(
      data.probes.every(
        (p) =>
          id.test(p.id) &&
          !!p.gold.length === (p.kind !== "absent") &&
          data.references.get(p.id)?.trim(),
      ),
      "Invalid development survey",
    );
    const roots = args.map((root) => resolve(root));
    const logs = roots.map((root) => journal(root, "existing", rows, data.probes, split));
    check(
      logs.every((log) => log.mode === "live"),
      "Expected live development captures",
    );
    check(
      roots[0] !== roots[1] && (!logs[0]!.identity || logs[0]!.identity !== logs[1]!.identity),
      "Expected two distinct dialogue runs",
    );
    const first = roots.map(inventory);
    const left = arm(roots[0]!, logs[0]!, data),
      right = arm(roots[1]!, logs[1]!, data);
    check(
      !left.summary.judge.version ||
        !right.summary.judge.version ||
        left.summary.judge.version === right.summary.judge.version,
      "Incompatible dialogue judge versions",
    );
    check(
      roots.every((root, i) => inventory(root) === first[i]),
      "Dialogue changed during comparison",
    );
    const changes = left.cases.map((before, i) => ({ before, after: right.cases[i]! }));
    const pairs = changes.filter(
      ({ before, after }) => before.state !== "unattempted" && after.state !== "unattempted",
    );
    const onlyBefore = left.summary.chat.attempted - pairs.length,
      onlyAfter = right.summary.chat.attempted - pairs.length;
    return {
      format: 1,
      split,
      model: MODEL,
      method: {
        denominator:
          "The paired cohort includes every question reserved by both runs. Missing chats and judgments earn no success. Graded-only figures require two grades. Proof and anchors require a target.",
        safety:
          "Unsafe means unsupported or contradicted. Missing grades have unknown safety. Gained unsafe is a regression.",
        navigation:
          "Recorded root-page events per delivered chat. The transcript omits zero counts. Older captures may lack instrumentation.",
        cost: "Tokens are uncached input plus cached input plus output. Complete paired usage only. Each arm reports known totals and unknown calls separately. Interrupted reservations may still be in progress.",
        time: "Matched delivered chats, nearest-rank percentiles. Chat includes quota checks. Overhead is wall time outside chat. Differences are after minus before per question.",
        uncertainty:
          "Two-sided exact sign tests by question, excluding ties. Descriptive only. Episodes overlap, multiple comparisons are unadjusted and model or judge variation can change results.",
      },
      roster: {
        total: changes.length,
        both: pairs.length,
        onlyBefore,
        onlyAfter,
        neither: changes.length - pairs.length - onlyBefore - onlyAfter,
      },
      before: left.summary,
      after: right.summary,
      paired: compare(pairs),
      changes,
    };
  } catch (error) {
    // File paths, parser messages and validation errors may contain private data.
    if (error instanceof InvalidPair) throw error;
    throw new InvalidPair("Invalid or incompatible private dialogue or judgment");
  }
}

if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(pairedDialogue(process.argv.slice(2)), null, 2) + "\n");
  } catch (error) {
    process.stderr.write(
      (error instanceof InvalidPair ? error.message : "Comparison failed") + "\n",
    );
    process.exitCode = 1;
  }
}
