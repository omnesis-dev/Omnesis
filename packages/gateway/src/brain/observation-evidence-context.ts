// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { uniqueQuotePassage } from "./quote-match.js";
import { selectedPassage } from "./verification-evidence.js";
import { isCognitionAuthoredDocument } from "./cognition-authored.js";
import { isKnowledgeEvidenceReadable } from "./knowledge/storage-source-fence.js";
import { KnowledgeStorageError } from "./knowledge/types.js";
import type Database from "better-sqlite3";

export interface RenderedObservation {
  summary: string;
  why?: string | null;
  windowStart?: number | null;
  relevantUntil?: number | null;
}

/**
 * Original sources and the observation's meaning, captured for the morning
 * recheck's entailment check before it ships.
 */
export function observationEvidenceContext(
  db: Database.Database,
  observation: RenderedObservation,
  sourceIds: readonly string[],
  now: number,
  quotes: readonly { evidenceDocId: string; evidenceQuote: string }[] = [],
  additionalEvidence: readonly { ref: string; text: string }[] = [],
): { claim: string; evidence: string; context: string } | null {
  const ids = [...new Set(sourceIds)];
  if (!ids.length && !additionalEvidence.length) return null;
  if (
    ids.length > 100 ||
    quotes.length > 98 ||
    additionalEvidence.length > 16 ||
    additionalEvidence.reduce((n, item) => n + item.ref.length + item.text.length, 0) > 24_000 ||
    JSON.stringify(observation).length > 24_000 ||
    quotes.reduce((n, q) => n + q.evidenceQuote.length, 0) > 24_000
  )
    throw new KnowledgeStorageError(
      "claim_invalid",
      "Observation verification exceeds the bounded context",
    );
  const columns = new Set(
    db
      .prepare<[], { name: string }>("PRAGMA table_info(documents)")
      .all()
      .map((row) => row.name),
  );
  const metadata = ["content_hash", "title", "source_created_at", "source_updated_at", "source_id"]
    .map((name) => (columns.has(name) ? name : `NULL AS ${name}`))
    .join(",");
  const documentType = columns.has("metadata")
    ? "json_extract(metadata, '$.documentType')"
    : "NULL";
  const harness = columns.has("metadata") ? "json_extract(metadata,'$.extra.harness')" : "NULL";
  if (quotes.some((q) => !ids.includes(q.evidenceDocId)))
    throw new KnowledgeStorageError(
      "reference_invalid",
      "Observation passage is not part of the cited evidence",
    );
  const sources = ids.flatMap((id) => {
    if (!isKnowledgeEvidenceReadable(db, id))
      throw new KnowledgeStorageError("reference_invalid", "Observation evidence is unavailable");
    const row = db
      .prepare<
        [string],
        {
          content: string;
          title: string | null;
          source_created_at: string | null;
          source_updated_at: string | null;
          source_id: string | null;
          content_hash: string | null;
          document_type: string | null;
          harness: string | null;
        }
      >(
        `SELECT content,${metadata},${documentType} AS document_type,${harness} AS harness FROM documents WHERE id=?`,
      )
      .get(id);
    if (!row || row.harness || isCognitionAuthoredDocument(row.source_id, row.document_type))
      throw new KnowledgeStorageError(
        "reference_invalid",
        "Observation verification requires original source documents",
      );
    const text = row.content ?? "";
    const heading = {
      id,
      title: row.title?.slice(0, 500) ?? null,
      titleTruncated: (row.title?.length ?? 0) > 500,
      sourceCreatedAt: row.source_created_at,
      sourceUpdatedAt: row.source_updated_at,
    };
    const selected = quotes.filter((q) => q.evidenceDocId === id);
    if (selected.length) {
      // Each saved quote gets an independent handle. The framing can
      // qualify its meaning without supplying a substitute witness.
      const used = new Set<string>();
      return selected.flatMap(({ evidenceQuote }) => {
        const chosen = uniqueQuotePassage(text, evidenceQuote, row.content_hash ?? undefined);
        if (!chosen)
          throw new KnowledgeStorageError(
            "reference_invalid",
            "Observation needs one unambiguous original passage",
          );
        const key = `${chosen.start}:${chosen.end}`;
        if (used.has(key)) return [];
        used.add(key);
        const frame = selectedPassage(chosen.quote, text, chosen.start);
        return {
          ...heading,
          authority: "selected_quote",
          text: frame.text,
          truncated: frame.truncated,
          selectedQuotes: [chosen.quote],
        };
      });
    }
    const limit = Math.floor(48_000 / ids.length);
    const truncated = text.length > limit;
    return [
      {
        ...heading,
        authority: truncated ? "selected_quote" : "whole_source",
        selectedQuotes: truncated
          ? [text.slice(0, Math.floor(limit / 2)), text.slice(-Math.floor(limit / 2))]
          : [],
        text: truncated
          ? "These are the source head and tail, in that order. The excerpts are not contiguous. Omitted passages cannot establish absence."
          : text,
        truncated,
      },
    ];
  });
  const frame = (references: typeof sources, verifiedReferences: typeof additionalEvidence) =>
    JSON.stringify({
      sources: references,
      verifiedReferences,
      limitation:
        "Source timestamps describe records, not automatically event times. Omitted passages cannot establish absence. For selected_quote, only selectedQuotes supply witnesses. Surrounding material constrains meaning. Distinct events require evidence of the relationship asserted between them.",
    });
  const parts = [
    ...sources.map((s) => frame([s], [])),
    ...additionalEvidence.map((e) => frame([], [e])),
  ];
  return {
    claim: JSON.stringify({
      observation: observation.summary,
      whyItMatters: observation.why ?? null,
    }),
    context: JSON.stringify({
      task: "Verify the factual meaning of this observation before it is shown to the user, including implied subject/event associations, current status and temporal anchors. The reason it matters may be a judgement; its factual premises still need support. Source-relative dates must remain tied to their source date. windowStart and relevantUntil are proposed context, not evidence. Historical attributed statements remain valid; do not require every statement to describe the present.",
      asOf: new Date(now).toISOString(),
      windowStart: observation.windowStart ?? null,
      relevantUntil: observation.relevantUntil ?? null,
    }),
    evidence: parts.length === 1 ? parts[0]! : JSON.stringify({ evidenceParts: parts }),
  };
}
