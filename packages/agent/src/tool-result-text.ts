// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  MAX_UNOPENED_CHARACTERS,
  normalizeTimeZone,
  type DocRef,
  type ToolResult,
} from "@omnesis/core";

import { annotateLocalTimes } from "./local-times.js";

export interface ToolResultSerializationOptions {
  /**
   * IANA zone of the caller the turn belongs to. When set, every instant in
   * the result's string values gains its wall-clock time in that zone, so the
   * model reads the user's local time instead of converting it. Unset for
   * background work, which speaks to no one in particular and keeps the
   * instants exactly as stored.
   */
  timeZone?: string;
}

/** 2000-01-01 and 2100-01-01 in epoch milliseconds: the span a stored moment falls in. */
const EPOCH_MS_FLOOR = 946_684_800_000;
const EPOCH_MS_CEILING = 4_102_444_800_000;

/**
 * The names the wire protocol gives a moment carried as a number: a document's
 * `ts`, a ledger entry's `at`, a field named for when something happened
 * (`createdAt`, `firedAt`) or for the latest of something (`lastInteraction`).
 */
const MOMENT_KEY = /^(?:ts|at)$|[a-z]At$|^last[A-Z]/u;

/**
 * Whether a number in a result is a moment in epoch milliseconds. Read by name
 * and range together, so a count or a duration is never mistaken for one.
 */
function isEpochMillis(key: string, value: number): boolean {
  return (
    MOMENT_KEY.test(key) &&
    Number.isInteger(value) &&
    value >= EPOCH_MS_FLOOR &&
    value < EPOCH_MS_CEILING
  );
}

function formatInZone(zone: string) {
  return (key: string, value: unknown) => {
    if (typeof value === "string") return annotateLocalTimes(value, zone);
    if (typeof value === "number" && isEpochMillis(key, value)) {
      return annotateLocalTimes(new Date(value).toISOString(), zone);
    }
    return value;
  };
}

/** Retain canonical hit values that fit after adding local times. Apply at
 * delivery for the stored turn, and on replay if the reader's zone changes. */
export function visibleUnopenedHits(
  hits: readonly DocRef[],
  timeZone?: string,
  budget: number = MAX_UNOPENED_CHARACTERS,
): DocRef[] {
  const zone = resolvedZone(timeZone);
  const annotate = zone ? formatInZone(zone) : undefined;
  let remaining = Math.min(budget, MAX_UNOPENED_CHARACTERS) - 1;
  return hits.filter((hit) => {
    const cost = JSON.stringify(hit, annotate).length + 1;
    if (cost > remaining) return false;
    remaining -= cost;
    return true;
  });
}

/**
 * The text a model receives for one tool result. Graph evidence is presented
 * once and instants are annotated with the caller's local time; the canonical
 * result that clients, persistence and citation checks read is left intact.
 * A moment carried as epoch milliseconds is written as the instant it names
 * first, so it is annotated like every other: a model cannot read a clock
 * time off `1792344480000`, and converting it itself lands on UTC.
 */
export function serializeToolResultForModel(
  result: ToolResult,
  options: ToolResultSerializationOptions = {},
): string {
  // An editing snapshot is also the exact input to targeted replacements.
  // Inline time annotations would change match text, corrupt JSON parts and
  // consume space a paged response reserved for the continuation cursor.
  if (
    result.kind === "structured" &&
    result.data &&
    typeof result.data === "object" &&
    ((result.resultType === "knowledge_fetch" &&
      ("jsonPart" in result.data ||
        ("alreadyRead" in result.data && result.data.alreadyRead === true) ||
        ("markdown" in result.data && "readOnly" in result.data))) ||
      (result.resultType === "knowledge_reference" &&
        ("contentRange" in result.data || "jsonPart" in result.data)))
  )
    return JSON.stringify(result);
  const zone = resolvedZone(options.timeZone);
  if (!zone) return JSON.stringify(project(result));
  const annotate = formatInZone(zone);
  // The session's time zone can enlarge a compact result, including when
  // replaying a transcript. Omit whole alternatives before cutting any text.
  if (result.kind === "document.batch" && result.unopened?.length) {
    const unopened = visibleUnopenedHits(result.unopened, zone);
    return JSON.stringify(
      { ...result, unopened: unopened.length ? unopened : undefined },
      annotate,
    );
  }
  return JSON.stringify(project(result), annotate);
}

/** A focused wiki answer occupies one document in a one-item batch.
 * Only knowledgeContext changes between candidates. Serialize the
 * constant envelope (including the localized body) once. Its null slot
 * is replaced by a plain JSON object using the same per-value rules.
 * No receipt or authority depends on a partial serialization. */
export function fitKnowledgeContext(
  item: Extract<ToolResult, { kind: "document" }>,
  limit: number,
  timeZone?: string,
) {
  const fixed = serializeToolResultForModel(
    {
      kind: "document.batch",
      items: [{ ...item, document: { ...item.document, knowledgeContext: null } }],
    },
    { timeZone },
  );
  const remaining = limit - fixed.length + "null".length;
  if (remaining < 2) return;
  const zone = resolvedZone(timeZone);
  const annotate = zone ? formatInZone(zone) : undefined;
  return (context: object) => JSON.stringify(context, annotate).length <= remaining;
}

const resolvedZones = new Map<string, string | undefined>();

/** `normalizeTimeZone`, remembered: a whole history is re-serialized each model request. */
function resolvedZone(timeZone: string | undefined): string | undefined {
  if (timeZone === undefined) return undefined;
  if (!resolvedZones.has(timeZone)) {
    if (resolvedZones.size >= 64) resolvedZones.clear();
    resolvedZones.set(timeZone, normalizeTimeZone(timeZone));
  }
  return resolvedZones.get(timeZone);
}

function project(result: ToolResult): unknown {
  if (result.kind === "search.batch") {
    return { ...result, items: result.items.map(project) };
  }
  if (result.kind !== "search.results") return result;
  return {
    ...result,
    results: result.results.map((document) =>
      document.provenance?.modelContext
        ? { ...document, provenance: document.provenance.modelContext }
        : document,
    ),
  };
}
