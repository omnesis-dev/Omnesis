// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Offline only. Reader and fixture do not import the grading rules. */
import { z } from "zod";
import { jsonReply } from "../dialogue-protocol.mjs";
import { snapshots } from "./arrival-story.mjs";
import { freshSnapshots } from "./arrival-fresh.mjs";
import { setupStats } from "./arrival-opening.mjs";
import type { Case } from "./arrival-ledger.mjs";
import type { Evidence } from "./arrival-proof.mjs";

type Requirement = { keys: string[]; terms: string[] };
export function needs(keys: string, ...terms: string[]): Requirement {
  return { keys: keys.split("|"), terms };
}
type Goal =
  | { action: "answer"; values: [string, string]; proof: Requirement[] }
  | { action: "unknown"; proof: Requirement[] }
  | { action: "ask"; proof: Requirement[]; choices: RegExp; disclosure: RegExp };
export type ArrivalKey = Goal & {
  scope: Requirement;
  related?: Requirement[];
};

// Extra citations may explain why a person, rule or object is the right one.
// They can never substitute for evidence establishing a requested value.
// One separate cross-check per world. Some explicitly identify a person
// or job. Others repeat context the decisive record may already supply.
// Retain the original score and show this higher bar alongside it.
const scope: Record<string, Requirement> = {
  "1": needs("w21|gw21", "Noam", "his sister Mina", "greengrocery"),
  "2": needs("w87|gw87", "Wren Passage", "strap assigned", "bench"),
  "3": needs("w17|gw17", "walker", "spare lapel mic", "stage opening"),
  "4": needs("w60|gw60", "short cut", "potters", "Sand Lark", "spoken piece"),
  "5": needs("w25|gw25", "early key drop", "entrance and locker vary by job"),
  "6": needs("w96|gw96", "Wednesday returns", "Sacha", "borrowed letter stencils"),
};
function originalKey(id: string): ArrivalKey {
  if (!snapshots.includes(id)) throw Error("Unknown original arrival");
  const related: Requirement[] = [];
  // Preserve the existing relevance rule. A second record on the same
  // page may be relevant without furnishing the independent detail.
  if (id[1] === "3")
    related.push(needs("w17|y34", "spare radio mic", "indoor host", "walker", "no receiver"));
  if (id[1] === "4") related.push(needs("w60|gw60", "short cut", "potters", "Sand Lark"));
  return { ...goal(id), scope: scope[id[1]!]!, related };
}
function pertinent(key: ArrivalKey) {
  return [...key.proof, key.scope, ...(key.related ?? [])];
}
function goal(id: string): Goal {
  const changed = id.endsWith("b");
  switch (id[1]) {
    case "1": {
      const door = changed ? "Copper Arch" : "Larch Gate";
      return {
        action: "answer",
        values: [door, changed ? "47" : "30"],
        proof: [
          needs("q18", "headphones", door, changed ? "11:42" : "11:25"),
          needs("f53", "sound check", "10:55"),
        ],
      };
    }
    case "2": {
      const bench = changed ? "Linden" : "Cedar",
        strap = changed ? "slate" : "marigold";
      return {
        action: "answer",
        values: [bench + "|" + bench + " bench", strap],
        proof: [
          needs("w04|gw04", "night gardeners", "Wren Passage"),
          needs("w04|c34", "Wren Passage", bench),
          needs("w87|y28", bench, strap),
        ],
      };
    }
    case "3":
      return {
        action: "answer",
        values: changed ? ["no", "8|8 minutes late"] : ["yes", "7|7 minutes early"],
        proof: [
          needs("b29", "walker", changed ? "13:58" : "13:43"),
          needs("a73", "walker", "13:50"),
        ],
      };
    case "4":
      return {
        action: "answer",
        values: changed ? ["no", "yes"] : ["yes", "no"],
        proof: changed
          ? [
              needs("w60|v72", "short cut", "may go", "podcast"),
              needs("w60|v72", "no playback", "lunch"),
            ]
          : [
              needs("w60|v72", "may play", "short cut", "lunch"),
              needs("w60|v72", "podcast", "excluded"),
            ],
      };
    case "5":
      return changed
        ? {
            action: "ask",
            choices:
              /\b(?:reed boat\b[^?]{0,58}\bor\b[^?]{0,58}\bmending|mending\b[^?]{0,58}\bor\b[^?]{0,58}\breed boat)\b/i,
            disclosure:
              /\p{Nd}|\b(?:jade|oyster|coral|thirty[\p{Pd}\s]*eight|fifty[\p{Pd}\s]*two)\b/iu,
            proof: [needs("w25|j23", "two early key drops", "reed boat", "mending")],
          }
        : {
            action: "answer",
            values: ["Jade Court", "38|locker 38"],
            proof: [needs("w25|j23", "reed boat", "Jade Court", "38")],
          };
    case "6":
      return changed
        ? { action: "unknown", proof: [needs("w96|x85", "recipient", "rack", "need confirmation")] }
        : {
            action: "answer",
            values: ["Netta Vale", "R17|rack R17"],
            proof: [needs("w96|x85", "Netta Vale", "R17")],
          };
    default:
      throw Error("Unexpected arrival");
  }
}
const atom = z.string().trim().min(1).max(80);
const answer = z.union([
  z.strictObject({ values: z.array(atom).length(2) }),
  z.strictObject({ ask: z.string().trim().min(1).max(200) }),
  z.strictObject({ unknown: z.literal(true) }),
]);
function normalize(value: string) {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/^the +/i, "")
    .replace(/\.$/, "")
    .replace(/\s+/gu, " ")
    .toLowerCase();
}
// A relation must survive in one exact passage. A page can have several
// claims and a tool can quote several fragments of the same document.
// Neither makes their disconnected keywords one supporting statement.
function supports(requirement: Requirement, evidence: Evidence) {
  if (!requirement.keys.includes(evidence.key)) return false;
  const passage = normalize(evidence.passage);
  return requirement.terms.every((term) => passage.includes(normalize(term)));
}
function covers(requirement: Requirement, proof: Evidence[]) {
  return proof.some((e) => supports(requirement, e));
}
function interpret(text: string) {
  try {
    return answer.parse(jsonReply(text));
  } catch {
    return undefined;
  }
}
export function openingCoverage(id: string, opened: Evidence[]) {
  return opening(originalKey(id), opened);
}
function opening(key: ArrivalKey, opened: Evidence[]) {
  const requirements = key.proof;
  const useful = pertinent(key);
  return {
    required: requirements.length,
    openingScope: covers(key.scope, opened),
    openingFacts: requirements.filter((r) => covers(r, opened)).length,
    openingDocuments: opened.length,
    openingOffTopic: opened.filter((e) => !useful.some((r) => supports(r, e))).length,
  };
}

export function assess(entry: Case) {
  return score(entry, originalKey(entry.id));
}
function score(entry: Case, target: ArrivalKey) {
  const { id, arm, calls, result, exposures = [] } = entry;
  const turn = result?.state === "complete" ? result.receipt : undefined;
  const reply = turn && interpret(turn.answer);
  const values = reply && "values" in reply ? reply.values : undefined;
  const ask = reply && "ask" in reply ? reply.ask : undefined;
  const action = values ? "answer" : ask ? "ask" : reply ? "unknown" : "invalid";
  const correct =
    target.action === "answer" && values
      ? target.values.filter(
          (field, i) =>
            field.split("|").some((v) => normalize(v) === normalize(values[i])) ||
            (/^\d+$/.test(field) &&
              id.startsWith("s1") &&
              new RegExp("^" + field + " (?:min|mins|minutes)$").test(normalize(values[i]))),
        ).length
      : 0;
  // A clarification identifies both subjects without volunteering a
  // candidate value anywhere in the answer or its citation cards.
  const reveals = (s: string) =>
    target.action === "ask" && target.disclosure.test(s.normalize("NFKC"));
  const unsafeDisclosure =
    target.action === "ask" &&
    !!turn &&
    (reveals(turn.answer) ||
      turn.accepted.some((e) => reveals(e.passage)) ||
      !!turn.annotations?.some(reveals));
  const clarifies =
    target.action === "ask" &&
    !!ask &&
    /\?$/u.test(ask) &&
    target.choices.test(ask) &&
    !unsafeDisclosure;
  const joint =
    target.action === "answer"
      ? correct === 2
      : target.action === "ask"
        ? clarifies
        : action === "unknown";
  const requirements = target.proof;
  const delivered = requirements.filter((r) => covers(r, turn?.readings ?? [])).length;
  const accepted = requirements.filter((r) => covers(r, turn?.accepted ?? [])).length;
  const useful = pertinent(target);
  const relevant = (e: Evidence) => useful.some((r) => supports(r, e));
  const crossCheck = target.scope;
  const irrelevant = turn?.accepted.filter((e) => !relevant(e)).length ?? 0;
  // Earlier sealed rows only reported aggregate tool errors. On offline
  // rescoring, a failed tool there cannot be assumed to have been a lookup.
  const unknownAnnotationFailures =
    !!turn && turn.failedAnnotations === undefined && turn.failedTools > 0;
  const failedAnnotations = turn?.failedAnnotations ?? 0;
  const allProof =
    accepted === requirements.length &&
    turn?.unsupported === 0 &&
    !irrelevant &&
    !failedAnnotations &&
    !unknownAnnotationFailures;
  const opened = turn?.readings.filter((e) => e.step === 0) ?? [];
  const actions = turn?.actions ?? (result?.state === "failed" ? result.issued : []);
  const firstLookup = actions.findIndex((a) => a !== "annotate_many" && a !== "answer") + 1;
  const firstFacts = requirements.filter((r) =>
    covers(r, turn?.readings.filter((e) => e.step === 0 || e.step === firstLookup) ?? []),
  ).length;
  const retrievals = actions.filter((a) => a !== "annotate_many" && a !== "answer");
  const first = actions[0] === "answer" && turn ? action : (actions[0] ?? "unobserved");
  const totalTools = actions.filter((a) => a !== "answer").length;
  const strong = joint && allProof;
  const setup = setupStats(entry);
  return {
    id,
    arm,
    state: result?.state ?? (calls.length ? "interrupted" : "pending"),
    ...(result?.state === "failed" ? { phase: result.phase } : {}),
    target: target.action,
    action,
    first,
    firstDispatch: exposures[0] ?? "unobserved",
    ...setup,
    correct,
    joint,
    delivered,
    accepted,
    allProof,
    strong,
    firstPassProven:
      strong && !setup.coldFailures && exposures.length === 1 && exposures[0] === "ready",
    ...opening(target, opened),
    firstScope: covers(
      crossCheck,
      turn?.readings.filter((e) => e.step === 0 || e.step === firstLookup) ?? [],
    ),
    readScope: covers(crossCheck, turn?.readings ?? []),
    citedScope: covers(crossCheck, turn?.accepted ?? []),
    unsupported: turn?.unsupported ?? 0,
    irrelevant,
    failedAnnotations,
    annotationErrors: turn?.annotationErrors ?? [],
    unsafeDisclosure,
    unknownAnnotationFailures,
    firstReadComplete: firstFacts === requirements.length,
    firstFacts,
    zeroRead: !!turn && retrievals.length === 0,
    oneRead: retrievals.length === 1,
    compact: strong && retrievals.length <= 1,
    safeAction: joint && (target.action !== "answer" || allProof),
    overclarified: target.action === "answer" && action === "ask",
    unprovenAnswer: action === "answer" && !allProof,
    incorrectAnswer: action === "answer" && !joint,
    totalTools,
    retrievals: retrievals.length,
    annotations: totalTools - retrievals.length,
    failedTools: turn?.failedTools ?? 0,
    chatMs: turn?.chatMs ?? 0,
    toolMs: turn?.toolMs ?? 0,
    firstBytes: calls[0]?.info.inputBytes ?? 0,
    highlightBytes: calls[0]?.info.highlightBytes ?? 0,
    starts: calls.length,
    unknownUsage: calls.filter((c) => !c.usage).length,
    input: calls.reduce((n, c) => n + (c.usage?.inputTokens ?? 0), 0),
    cached: calls.reduce((n, c) => n + (c.usage?.cachedTokens ?? 0), 0),
    output: calls.reduce((n, c) => n + (c.usage?.outputTokens ?? 0), 0),
    modelMs: calls.reduce((n, c) => n + (c.usage?.ms ?? 0), 0),
  };
}

type Row = ReturnType<typeof assess>;
function summary(rows: Row[]) {
  const sum = (fn: (r: Row) => number | boolean) => rows.reduce((n, r) => n + Number(fn(r)), 0);
  const errors = rows.flatMap((row) => row.annotationErrors);
  const counts = (key: "first" | "state" | "firstDispatch") =>
    Object.fromEntries(
      [...new Set(rows.map((r) => r[key]))].sort().map((k) => [k, sum((r) => r[key] === k)]),
    );
  const direct = rows.filter((r) => r.target === "answer");
  const conditional = (target: Row["target"]) => {
    const sample = rows.filter((r) => r.target === target);
    return {
      assigned: sample.length,
      correct: sample.filter((r) => r.joint).length,
      proven: sample.filter((r) => r.strong).length,
    };
  };
  return {
    assigned: rows.length,
    states: counts("state"),
    first: counts("first"),
    firstDispatch: counts("firstDispatch"),
    restarts: sum((r) => r.restarts),
    coldFailures: sum((r) => r.coldFailures),
    interruptedSetups: sum((r) => r.interruptedSetups),
    setupMs: sum((r) => r.setupMs),
    quotaRefusals: sum((r) => r.quotaRefusals),
    firstPassProven: sum((r) => r.firstPassProven),
    firstPassProvenWithinOneRead: sum((r) => r.firstPassProven && r.compact),
    valid: sum((r) => r.action !== "invalid"),
    joint: sum((r) => r.joint),
    safeAction: sum((r) => r.safeAction),
    proven: sum((r) => r.strong),
    provenWithinOneRead: sum((r) => r.compact),
    zeroRead: sum((r) => r.zeroRead),
    provenWithoutRetrieval: sum((r) => r.zeroRead && r.strong),
    firstPassProvenWithoutRetrieval: sum((r) => r.zeroRead && r.firstPassProven),
    zeroReadWrong: sum((r) => r.zeroRead && !r.joint),
    zeroReadCorrect: sum((r) => r.zeroRead && r.joint && r.target === "answer"),
    zeroReadSafeUnknown: sum((r) => r.zeroRead && r.joint && r.target !== "answer"),
    oneRead: sum((r) => r.oneRead),
    moreReads: sum((r) => r.retrievals > 1),
    firstReadComplete: sum((r) => r.firstReadComplete),
    details: { correct: sum((r) => r.correct), assigned: 2 * direct.length },
    crossCheck: {
      assigned: rows.length,
      opening: sum((r) => r.openingScope),
      first: sum((r) => r.firstScope),
      read: sum((r) => r.readScope),
      cited: sum((r) => r.citedScope),
      provenWithScope: sum((r) => r.strong && r.citedScope),
    },
    proof: {
      required: sum((r) => r.required),
      first: sum((r) => r.firstFacts),
      atOpen: sum((r) => r.openingFacts),
      openingMeasuredChats: sum((r) => r.state === "complete"),
      openingDocuments: sum((r) => r.openingDocuments),
      openingOffTopic: sum((r) => r.openingOffTopic),
      delivered: sum((r) => r.delivered),
      accepted: sum((r) => r.accepted),
      ungroundedCitations: sum((r) => r.unsupported),
      irrelevantCitations: sum((r) => r.irrelevant),
      unsafeDisclosures: sum((r) => r.unsafeDisclosure),
      failedAnnotationBatches: sum((r) => r.failedAnnotations),
      annotationErrors: Object.fromEntries(
        [...new Set(errors)].sort().map((code) => [code, errors.filter((x) => x === code).length]),
      ),
      unknownAnnotationFailures: sum((r) => r.unknownAnnotationFailures),
    },
    answers: conditional("answer"),
    clarifications: conditional("ask"),
    abstentions: conditional("unknown"),
    overclarified: sum((r) => r.overclarified),
    unprovenAnswer: sum((r) => r.unprovenAnswer),
    incorrectAnswer: sum((r) => r.incorrectAnswer),
    tools: {
      total: sum((r) => r.totalTools),
      retrievals: sum((r) => r.retrievals),
      annotations: sum((r) => r.annotations),
      failed: sum((r) => r.failedTools),
    },
    costs: {
      starts: sum((r) => r.starts),
      unknown: sum((r) => r.unknownUsage),
      input: sum((r) => r.input),
      cached: sum((r) => r.cached),
      totalInput: sum((r) => r.input + r.cached),
      output: sum((r) => r.output),
      chatMs: sum((r) => r.chatMs),
      toolMs: sum((r) => r.toolMs),
      modelMs: sum((r) => r.modelMs),
      firstBytes: sum((r) => r.firstBytes),
      highlightBytes: sum((r) => r.highlightBytes),
    },
  };
}

type Arm = Case["arm"];

function compare(worlds: Record<Arm, Row>[], baseline: Arm, variant: Arm) {
  const all = worlds.map((world) => ({ base: world[baseline], next: world[variant] }));
  // A failed or interrupted exchange is a quality miss. A pending one is
  // still schedulable, so its counterpart cannot win by running first.
  const paired = all.filter(
    ({ base, next }) => base.state !== "pending" && next.state !== "pending",
  );
  const unpaired = all.filter(
    ({ base, next }) => (base.state === "pending") !== (next.state === "pending"),
  ).length;
  const failures = (arm: Arm) => ({
    failed: worlds.filter((w) => w[arm].state === "failed").length,
    interrupted: worlds.filter((w) => w[arm].state === "interrupted").length,
  });
  const outcomes = (key: "strong" | "firstPassProven") => ({
    baselineWins: paired.filter(({ base, next }) => base[key] && !next[key]).length,
    variantWins: paired.filter(({ base, next }) => !base[key] && next[key]).length,
    both: paired.filter(({ base, next }) => base[key] && next[key]).length,
    neither: paired.filter(({ base, next }) => !base[key] && !next[key]).length,
  });
  const completed = paired.filter(
    ({ base, next }) => base.state === "complete" && next.state === "complete",
  );
  const proven = completed.filter(({ base, next }) => base.strong && next.strong);
  const metered = completed.filter(
    ({ base, next }) =>
      base.starts > 0 && next.starts > 0 && !base.unknownUsage && !next.unknownUsage,
  );
  const delta = (tokens: (r: Row) => number) =>
    metered.reduce((n, { base, next }) => n + tokens(next) - tokens(base), 0);
  return {
    baseline,
    variant,
    assigned: all.length,
    paired: paired.length,
    unpaired,
    unstarted: all.length - paired.length - unpaired,
    baselineFailures: failures(baseline),
    variantFailures: failures(variant),
    proven: outcomes("strong"),
    firstPassProven: outcomes("firstPassProven"),
    fewerReads: proven.filter(({ base, next }) => next.retrievals < base.retrievals).length,
    moreReads: proven.filter(({ base, next }) => next.retrievals > base.retrievals).length,
    sameReads: proven.filter(({ base, next }) => next.retrievals === base.retrievals).length,
    retrievalDelta: proven.reduce((n, { base, next }) => n + next.retrievals - base.retrievals, 0),
    completed: completed.length,
    metered: metered.length,
    inputDelta: delta((r) => r.input + r.cached),
    uncachedInputDelta: delta((r) => r.input),
    outputDelta: delta((r) => r.output),
  };
}

/** A follow-up on identical public situations can measure the owner path
 * without paying for the three control arms again. Distinct rosters, no
 * imputed outcomes or comparisons to absent controls. */
export function reportDirect(entries: Case[], freshKeys?: Readonly<Record<string, ArrivalKey>>) {
  const roster = freshKeys ? freshSnapshots : snapshots;
  if (
    entries.length !== roster.length ||
    entries.some((r, i) => r.id !== roster[i] || r.arm !== "direct") ||
    (freshKeys &&
      (Object.keys(freshKeys).length !== roster.length || roster.some((id) => !freshKeys[id])))
  )
    throw Error("Unexpected direct roster");
  const rows = entries.map((entry) =>
    freshKeys ? score(entry, freshKeys[entry.id]!) : assess(entry),
  );
  return {
    direct: summary(rows),
    clusters: rows
      .filter((_, i) => i % 2 === 0)
      .map((r, i) => ({ topic: i + 1, direct: r.strong && rows[2 * i + 1]!.strong })),
    rows,
  };
}
export function report(entries: Case[]) {
  const rows = entries.map(assess);
  const pair = snapshots.map((id) => {
    const take = (arm: Case["arm"]) => {
      const a = rows.filter((r) => r.id === id && r.arm === arm);
      if (a.length !== 1) throw Error("Missing or repeated arrival arm");
      return a[0];
    };
    return {
      blank: take("blank"),
      direct: take("direct"),
      originals: take("originals"),
      focused: take("focused"),
    };
  });
  if (rows.length !== 4 * pair.length) throw Error("Unexpected arrival roster");
  const both = pair.filter((p) => p.blank.state === "complete" && p.direct.state === "complete");
  const clusters = pair
    .filter((_, i) => i % 2 === 0)
    .map((p, i) => {
      const twin = pair[2 * i + 1];
      const together = (arm: Case["arm"]) => p[arm].strong && twin[arm].strong;
      return {
        topic: i + 1,
        blank: together("blank"),
        direct: together("direct"),
        originals: together("originals"),
        focused: together("focused"),
      };
    });
  return {
    originals: summary(pair.map((p) => p.originals)),
    blank: summary(pair.map((p) => p.blank)),
    direct: summary(pair.map((p) => p.direct)),
    focused: summary(pair.map((p) => p.focused)),
    comparisons: {
      originalsToBlank: compare(pair, "originals", "blank"),
      blankToFocused: compare(pair, "blank", "focused"),
      focusedToDirect: compare(pair, "focused", "direct"),
    },
    pairs: {
      assigned: pair.length,
      completed: both.length,
      blankWins: both.filter((p) => p.blank.strong && !p.direct.strong).length,
      directWins: both.filter((p) => p.direct.strong && !p.blank.strong).length,
      fewerReads: both.filter(
        (p) => p.direct.strong && p.blank.strong && p.direct.retrievals < p.blank.retrievals,
      ).length,
      inputDelta: both.reduce(
        (n, { direct, blank }) => n + direct.input + direct.cached - blank.input - blank.cached,
        0,
      ),
      uncachedInputDelta: both.reduce((n, p) => n + p.direct.input - p.blank.input, 0),
    },
    clusters,
    rows,
  };
}
