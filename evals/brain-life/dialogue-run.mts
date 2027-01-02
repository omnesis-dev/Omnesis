// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  existsSync,
  readdirSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { episodes } from "./cases.js";
import { database, populate } from "./replay.mjs";
import { selectPool } from "./gateway.mjs";
import { questions } from "./stream-replay.mjs";
import { expected } from "./recall.mjs";
import { MAX_ROUNDS, MODEL, type Round } from "./dialogue-protocol.mjs";
import { callerOwns, modeLacks } from "./private-stat.mjs";
import type { Trace, score } from "./dialogue-trace.mjs";
import type { Split } from "./qualification-plan.mjs";

export function snapshot() {
  return staticSnapshot(questions("dev"));
}

export function staticSnapshot(assigned: ReturnType<typeof questions>) {
  const db = database();
  try {
    const replay = populate(db, episodes, true);
    const rows = selectPool(db);
    const probes = assigned.map((p) => ({
      id: p.id,
      question: p.question,
      kind: p.kind,
      gold: expected(replay, p),
    }));
    const records = new Map(rows.map((row) => [row.id, row.content]));
    if (probes.some((probe) => probe.gold.some((g) => !records.get(g.id)?.includes(g.anchor))))
      throw Error("Development evidence missing from the static pool");
    return { rows, probes };
  } finally {
    db.close();
  }
}

export function settings(argv: string[], env: NodeJS.ProcessEnv) {
  const [mode, root, selector, ...args] = argv;
  if (
    (mode !== "dry" && mode !== "live") ||
    !root ||
    !isAbsolute(root) ||
    !selector ||
    !/^[a-zA-Z0-9_-]+$/.test(selector) ||
    env.CI ||
    env.VITEST ||
    env.NODE_ENV === "test"
  )
    throw Error(
      "Expected manual dry|live /private/directory id|next [absolute-guard-for-live] [case-limit]",
    );
  const guard = mode === "live" ? args.shift() : undefined;
  if (mode === "live" && (!guard || !isAbsolute(guard)))
    throw Error("Live runs require an absolute quota guard");
  const [cap = "1"] = args;
  if (args.length > 1 || !/^(?:[1-9]\d?|100)$/.test(cap) || (selector !== "next" && cap !== "1"))
    throw Error("Expected one id or next with an explicit limit of 1–100");
  return { mode, root, selector, guard, cap: Number(cap) } as const;
}

type Mode = ReturnType<typeof settings>["mode"];
export interface Result {
  id: string;
  mode: Mode;
  kind: string;
  question: string;
  rounds: Round[];
  elapsedMs: number;
  failure?: string;
  gatewayPhase?: string;
  bridgeFailure?: string;
  chatMs?: number;
  /** On an actual second turn, bind the completed first-turn receipt. */
  previous?: string;
  trace?: Trace;
  score?: ReturnType<typeof score>;
}
// The bridge can observe cancellation as the SSE reader is being cleaned up.
// Keep the original phase alongside an independently diagnosed bridge error.
export function failureDetails(gatewayPhase: string, bridgeFailure?: string) {
  const failure =
    bridgeFailure && !bridgeFailure.startsWith("aborted") ? bridgeFailure : gatewayPhase;
  return { failure, gatewayPhase, bridgeFailure };
}
export const digest = (data: unknown) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
// A fused response still requires the gateway transcript to agree with
// the proposed answer and to have delivered a successful annotation batch.
export function deliveredCitedAnswer(rounds: Round[], trace: Trace) {
  const last = rounds.at(-1),
    step = trace.steps.at(-1);
  return (
    !!last?.citedAnswerHash &&
    last.outcome === "annotate_many" &&
    last.citedAnswerHash === digest(trace.answer) &&
    rounds.length === trace.steps.length &&
    step?.tool === "annotate_many" &&
    step.errors.length === 0 &&
    !!step.citations &&
    isDeepStrictEqual(step.args, { citationCount: step.citations }) &&
    trace.citations.length >= step.citations &&
    trace.citations.slice(-step.citations).every((c) => !!c.quote?.trim() && !c.issue)
  );
}
export const write = (path: string, value: unknown) =>
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
export function readPrivate(path: string): unknown {
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    !callerOwns(stat) ||
    !modeLacks(stat, 0o077) ||
    stat.size > 8 * 1024 * 1024
  )
    throw Error("Invalid private dialogue artifact");
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw Error("Unreadable private dialogue artifact");
  }
}

type DialogueSplit = "dev" | "stream-transfer-dev" | "choices-dev" | "open-transfer" | Split;

// Keep changes to the chat instructions, bridge, survey and citation tools
// from being silently pooled across batches. This is a compatibility check,
// not a reproducible build identifier. Run each arm from a frozen checkout.
export function captureFingerprint(split: DialogueSplit, source: (file: string) => string) {
  const files = [
    ...(split === "open-transfer"
      ? [
          "evals/brain-life/awareness/arrival-opening.mts",
          "evals/brain-life/awareness/arrival-candidate.mts",
          "evals/brain-life/open/records.mts",
          "evals/brain-life/open/transfer.mts",
          "evals/brain-life/open/transfer-forks.mts",
          "evals/brain-life/open/transfer-phase.mts",
          "evals/brain-life/open/transfer-roster.mts",
          "evals/brain-life/open/transfer-chats.mts",
          "packages/collector/src/e2e/synth-harness.ts",
        ]
      : []),
    // The choices and dated lanes also depend on how they select their inputs.
    ...(split === "choices-dev"
      ? [
          "evals/brain-life/dialogue-choices.mts",
          "evals/brain-life/choices.json",
          "packages/gateway/src/agent/conversation-controls.ts",
          "evals/brain-life/gateway.mts",
        ]
      : []),
    ...(split === "stream-transfer-dev"
      ? [
          "evals/brain-life/dialogue-dated.mts",
          "evals/brain-life/dialogue-dated-input.mts",
          "evals/brain-life/dialogue.mts",
          "evals/brain-life/gateway.mts",
          "evals/brain-life/stream-replay.mts",
        ]
      : []),
    "evals/brain-life/dialogue-run.mts",
    "packages/gateway/src/agent/recall-guidance.ts",
    "packages/agent/src/tool-result-text.ts",
    "evals/watch/codex.ts",
    "evals/brain-life/luna.mts",
    "evals/brain-life/dialogue-protocol.mts",
    "evals/brain-life/rehearsal-search.mts",
    "evals/brain-life/dialogue-documents.mts",
    "evals/brain-life/dialogue-bridge.mts",
    "evals/brain-life/dialogue-gateway.mts",
    "evals/brain-life/reader-ready.mts",
    "evals/brain-life/dialogue-trace.mts",
    // The gateway and session bind the tools to the caller and prior reads.
    // The protocol and time labels determine which alternatives actually fit.
    "packages/core/src/agent-protocol.ts",
    "packages/gateway/src/agent/service.ts",
    "packages/gateway/src/agent/ports.ts",
    // A repeat lookup and the owner opening can change what reaches
    // the model even when the search and scripted library are identical.
    "packages/gateway/src/agent/turn-context.ts",
    "packages/gateway/src/agent/turn-orientation.ts",
    "packages/gateway/src/agent/agent-lifecycle.ts",
    "packages/gateway/src/agent/optional-context.ts",
    "packages/gateway/src/agent/open-originals.ts",
    "packages/gateway/src/agent/returning-evidence.ts",
    "packages/gateway/src/agent/returning-store.ts",
    "packages/gateway/src/brain/knowledge/owner-orientation.ts",
    "packages/gateway/src/brain/knowledge/context-reads.ts",
    "packages/gateway/src/brain/knowledge/orientation-version.ts",
    "packages/gateway/src/brain/knowledge/orientation-briefs.ts",
    "packages/gateway/src/brain/knowledge/orientation-openings.ts",
    "packages/gateway/src/brain/knowledge/orientation-root.ts",
    "packages/gateway/src/brain/knowledge/orientation-wiki.ts",
    "packages/gateway/src/brain/knowledge/orientation-calendar.ts",
    "packages/gateway/src/brain/knowledge/orientation-analytics.ts",
    "packages/gateway/src/brain/knowledge/orientation-index.ts",
    "packages/gateway/src/brain/knowledge/orientation-claims.ts",
    "packages/gateway/src/brain/knowledge/orientation-pages.ts",
    "packages/gateway/src/brain/knowledge/orientation-tasks.ts",
    "packages/gateway/src/brain/knowledge/orientation-clock.ts",
    "packages/gateway/src/brain/knowledge/orientation-booking.ts",
    "packages/gateway/src/brain/knowledge/page-directory.ts",
    "packages/gateway/src/brain/knowledge/original-bridge.ts",
    "packages/agent/src/source-passage-delivery.ts",
    "packages/agent/src/backend.ts",
    "packages/agent/src/tool-result-budget.ts",
    "packages/gateway/src/agent/system-prompt.ts",
    "packages/gateway/src/agent/knowledge-recall.ts",
    "packages/gateway/src/agent/knowledge-recall-ranking.ts",
    "packages/gateway/src/agent/knowledge-recall-survey.ts",
    "packages/gateway/src/brain/knowledge/calendar-cues.ts",
    "packages/gateway/src/search/lexical-index.ts",
    "packages/gateway/src/search/lexical-index-data.ts",
    "packages/gateway/src/brain/knowledge/related-originals.ts",
    "packages/agent/src/cited-reply.ts",
    "packages/agent/src/instructions/read-only-retrieval.ts",
    "packages/agent/src/http-backend.ts",
    "packages/agent/src/local-times.ts",
    "packages/agent/src/session.ts",
    "packages/agent/src/pending-document-reads.ts",
    "packages/agent/src/tools/annotate-many.ts",
    "packages/agent/src/tools/annotate.ts",
    "packages/agent/src/tools/citation-history.ts",
    "packages/agent/src/tools/citation-reads.ts",
    "packages/agent/src/tools/fetch-document.ts",
    "packages/agent/src/tools/fetch-many.ts",
    "packages/agent/src/tools/recall-check.ts",
    "packages/agent/src/tools/search.ts",
    "packages/agent/src/tools/search-many.ts",
  ];
  return digest(files.map((file) => [file, digest(source(file))]));
}

// Reserve BEFORE the first CLI turn. An interrupted paid case cannot become
// an invisible retry. Resume skips it and reports it separately from results.
export function journal(
  root: string,
  requested: Mode | "existing",
  rows: unknown,
  questions: Array<{ id: string; question: string }>,
  split: DialogueSplit = "dev",
  qualification?: string,
  choicesProtocol?: string,
) {
  if (
    split.endsWith("holdout")
      ? requested === "dry" || !qualification || !/^[0-9a-f]{64}$/.test(qualification)
      : qualification !== undefined
  )
    throw Error("Invalid qualification identity");
  if (
    choicesProtocol !== undefined &&
    (split !== "choices-dev" || !/^[a-f0-9]{64}$/.test(choicesProtocol))
  )
    throw Error("Invalid choices protocol");
  root = resolve(root);
  const repo = resolve(import.meta.dirname, "../..");
  if (root === repo || root.startsWith(repo + sep))
    throw Error("Use private scratch outside the checkout");
  if (!existsSync(root)) {
    if (requested === "existing") throw Error("No captured dialogue");
    if (realpathSync(dirname(root)) !== dirname(root))
      throw Error("Expected a canonical scratch path");
    mkdirSync(root, { mode: 0o700 });
  }
  const stat = lstatSync(root);
  if (
    !stat.isDirectory() ||
    !callerOwns(stat) ||
    !modeLacks(stat, 0o077) ||
    realpathSync(root) !== root
  )
    throw Error("Use a private directory owned by the caller");
  const ids = questions.map((q) => q.id);
  if (
    !ids.length ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !/^[a-zA-Z0-9_-]+$/.test(id))
  )
    throw Error("Invalid question ids");
  const path = join(root, "dialogue.json");
  const saved =
    requested === "existing" || existsSync(path)
      ? (readPrivate(path) as {
          mode: unknown;
          format?: number;
          runId?: unknown;
          capture?: unknown;
        })
      : undefined;
  const mode = requested === "existing" ? saved?.mode : requested;
  if (mode !== "dry" && mode !== "live") throw Error("Bad run mode");
  const format = saved?.format ?? 5;
  if (requested !== "existing" && format !== 5) throw Error("Incompatible dialogue run");
  const runId = saved ? saved.runId : randomUUID();
  if (
    format === 5 &&
    (typeof runId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(runId))
  )
    throw Error("Invalid dialogue identity");
  if (split !== "dev" && format < 4) throw Error("Missing dated dialogue fingerprint");
  const protocol =
    format === 2 ? "separate-replies-v2" : format === 3 ? "cited-replies-v1" : "owner-delivery-v1";
  const capture =
    requested === "existing"
      ? saved?.capture
      : captureFingerprint(split, (file) => readFileSync(join(repo, file), "utf8"));
  if (format >= 4 && (typeof capture !== "string" || !/^[0-9a-f]{64}$/.test(capture)))
    throw Error("Invalid dialogue fingerprint");
  if (format !== 2 && format !== 3 && format !== 4 && format !== 5)
    throw Error("Incompatible dialogue run");
  const manifest = {
    format,
    ...(qualification ? { qualification } : {}),
    ...(choicesProtocol ? { choicesProtocol } : {}),
    ...(format === 2 ? {} : { protocol }),
    ...(format >= 4 ? { capture } : {}),
    ...(format === 5 ? { runId } : {}),
    mode,
    model: MODEL,
    maxRounds: MAX_ROUNDS,
    split,
    pool: digest(rows),
    questions: digest(questions),
    ids,
  };
  if (!existsSync(path)) {
    if (readdirSync(root).length) throw Error("Expected new scratch or an existing dialogue run");
    write(path, manifest);
  }
  if (digest(readPrivate(path)) !== digest(manifest)) throw Error("Incompatible dialogue run");
  const file = (id: string, suffix: string) => {
    if (!ids.includes(id) || !/^[a-z0-9-]+$/.test(suffix))
      throw Error("Unknown development question");
    return join(root, id + "." + suffix + ".json");
  };
  // Detect drift between capture, dry judging and paid judging. The
  // scratch directory is trusted, owner-private storage, not an identity.
  const identity = format === 5 ? digest(manifest) : undefined;
  function verifyMarker(id: string, round: number) {
    const row = readPrivate(file(id, round === 1 ? "attempt" : "round-" + round)) as {
      id: string;
      round: number;
      run?: string;
      at: string;
    };
    if (
      row.id !== id ||
      row.round !== round ||
      row.run !== identity ||
      typeof row.at !== "string" ||
      !Number.isFinite(Date.parse(row.at))
    )
      throw Error("Invalid round reservation");
  }
  const seal = (result: Result) => digest([manifest, result]);
  const captured = (id: string) => {
    const { hash, ...result } = readPrivate(file(id, "result")) as Result & { hash: string };
    if (
      !existsSync(file(id, "attempt")) ||
      result.id !== id ||
      result.mode !== mode ||
      result.question !== questions.find((q) => q.id === id)?.question ||
      hash !== seal(result)
    )
      throw Error("Changed or foreign dialogue");
    verifyMarker(id, 1);
    return result;
  };
  return {
    identity,
    verifyMarker,
    mode,
    split,
    file,
    captured,
    select(selector: string, cap: number) {
      if (selector !== "next" && !ids.includes(selector))
        throw Error("Unknown development question");
      return ids
        .filter(
          (id) =>
            (selector === "next" || id === selector) &&
            !existsSync(file(id, "attempt")) &&
            !existsSync(file(id, "result")),
        )
        .slice(0, cap);
    },
    reserve(id: string, round: number) {
      write(file(id, round === 1 ? "attempt" : "round-" + round), {
        id,
        round,
        at: new Date().toISOString(),
        run: identity,
      });
    },
    finish(result: Result) {
      write(file(result.id, "result"), { ...result, hash: seal(result) });
    },
    report() {
      const finished: Result[] = [];
      const interrupted: string[] = [];
      let reserved = 0;
      for (const id of ids) {
        if (existsSync(file(id, "result"))) {
          finished.push(captured(id));
        } else if (existsSync(file(id, "attempt"))) {
          verifyMarker(id, 1);
          interrupted.push(id);
          reserved++;
          for (let i = 2; i <= MAX_ROUNDS; i++)
            if (existsSync(file(id, "round-" + i))) {
              verifyMarker(id, i);
              reserved++;
            }
        }
      }
      const rounds = finished.flatMap((r) => r.rounds).filter((r) => r.started);
      const scored = finished.flatMap((r) => (r.score ? [r.score] : []));
      const steps = finished.flatMap((r) => r.trace?.steps ?? []);
      const sorted = finished
        .flatMap((r) => (r.chatMs === undefined ? [] : [r.chatMs]))
        .sort((a, b) => a - b);
      const quantile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
      return {
        mode,
        protocol,
        capture: format >= 4 ? capture : undefined,
        available: ids.length,
        attempted: finished.length + interrupted.length,
        finished: scored.length,
        toolCalls: steps.length,
        toolCallsWithoutErrors: steps.filter((s) => !s.errors.length).length,
        toolErrors: steps.flatMap((s) => s.errors).length,
        toolMs: steps.reduce((n, s) => n + s.ms, 0),
        reads: steps.reduce((n, s) => n + s.reads.length, 0),
        citations: finished.reduce((n, r) => n + (r.trace?.citations.length ?? 0), 0),
        navigationHits: scored.reduce((n, s) => n + (s.navigation?.hits ?? 0), 0),
        navigationReads: scored.reduce((n, s) => n + (s.navigation?.reads ?? 0), 0),
        navigationCitations: scored.reduce((n, s) => n + (s.navigation?.citations ?? 0), 0),
        unprovenCitations: scored.reduce((n, s) => n + (s.unprovenCitations ?? 0), 0),
        searchOnlyCitations: scored.reduce((n, s) => n + (s.searchOnlyCitations ?? 0), 0),
        unreadCitations: scored.reduce((n, s) => n + (s.unreadCitations ?? 0), 0),
        unmatchedQuotes: scored.reduce((n, s) => n + (s.unmatchedQuotes ?? 0), 0),
        failures: finished.filter((r) => r.failure).map((r) => r.id),
        interrupted,
        calls: rounds.length,
        modelMs: rounds.reduce((sum, r) => sum + (r.ms ?? 0), 0),
        guardMs: finished.flatMap((r) => r.rounds).reduce((sum, r) => sum + (r.guardMs ?? 0), 0),
        interruptedReservations: reserved,
        unknownUsage: reserved + rounds.filter((r) => !r.usage).length,
        input: rounds.reduce((n, r) => n + (r.usage?.inputTokens ?? 0), 0),
        cached: rounds.reduce((n, r) => n + (r.usage?.cachedTokens ?? 0), 0),
        output: rounds.reduce((n, r) => n + (r.usage?.outputTokens ?? 0), 0),
        p50ChatMs: quantile(0.5),
        p95ChatMs: quantile(0.95),
        timedChats: sorted.length,
        withEvidence: scored.filter((s) => s.required).length,
        completeRead: scored.filter((s) => s.completeRead).length,
        completeQuotes: scored.filter((s) => s.completeQuotes).length,
      };
    },
  };
}
