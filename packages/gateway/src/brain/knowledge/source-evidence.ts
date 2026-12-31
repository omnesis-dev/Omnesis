// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  sourceEvidenceForStoredRow,
  attributedSourceStatements,
} from "../../sources/evidence-authority.js";
import { selectedPassage } from "../verification-evidence.js";
import { knowledgeLookup, knowledgeDocumentColumns } from "./read-lookups.js";
import type { KnowledgeEvidence } from "./storage-evidence.js";
import type Database from "better-sqlite3";

export interface KnowledgeSourceMetadata {
  title: string | null;
  titleTruncated: boolean;
  sourceCreatedAt: string | null;
  sourceUpdatedAt: string | null;
}

/** The caller must have checked that the original is readable. This
 * projection alone never establishes who can testify or which words qualify. */
export function readSourceWithMetadata(db: Database.Database, id: string) {
  return sourceRow(db, id)?.evidence ?? null;
}

function sourceRow(db: Database.Database, id: string) {
  const columns = knowledgeDocumentColumns(db);
  const optional = [
    "title",
    "source_created_at",
    "source_updated_at",
    "provider_id",
    "source_id",
  ].map((name) => (columns.has(name) ? name : `NULL AS ${name}`));
  const row = knowledgeLookup<
    [string],
    {
      content: string;
      content_hash: string;
      provider_id: string | null;
      source_id: string | null;
      title: string | null;
      source_created_at: string | null;
      source_updated_at: string | null;
    }
  >(db, `SELECT content,content_hash,${optional.join(",")} FROM documents WHERE id=?`).get(id);
  if (!row) return null;
  const sourceMetadata: KnowledgeSourceMetadata = {
    title: row.title?.slice(0, 500) ?? null,
    titleTruncated: (row.title?.length ?? 0) > 500,
    sourceCreatedAt: row.source_created_at,
    sourceUpdatedAt: row.source_updated_at,
  };
  return {
    evidence: { content: row.content, contentHash: row.content_hash, sourceMetadata },
    identity: { provider_id: row.provider_id, source_id: row.source_id },
  };
}

/** Caller has already established reference readability in the same read snapshot. */
export function readKnowledgeSourceEvidence(
  db: Database.Database,
  id: string,
  chosen?: Pick<KnowledgeEvidence, "quote" | "start" | "end">,
) {
  const stored = sourceRow(db, id);
  if (!stored) return null;
  const row = stored.evidence;
  const { sourceMetadata } = row;
  if (
    chosen &&
    (!chosen.quote ||
      !Number.isSafeInteger(chosen.start) ||
      chosen.start < 0 ||
      chosen.end !== chosen.start + chosen.quote.length ||
      row.content.slice(chosen.start, chosen.end) !== chosen.quote)
  )
    return null;
  const quote = chosen?.quote;
  const authority = sourceEvidenceForStoredRow(db, id, row.content, stored.identity);
  if (authority) {
    const observed = chosen
      ? [{ offset: chosen.start, length: chosen.quote.length }]
      : [{ offset: 0, length: row.content.length }];
    const statements = attributedSourceStatements(authority, row.content, observed);
    return {
      content: row.content,
      contentHash: row.contentHash,
      sourceMetadata,
      authorityAvailable: statements.length > 0,
      authorityScope: "attributed_utterances" as const,
      verifierEvidence: JSON.stringify({
        sources: [],
        verifiedReferences: statements,
        limitation:
          "This source supplies only authenticated attributed utterances, not independent world-fact confirmation. Assistant statements are historical speech; user questions are not affirmative user testimony. Missing or partial utterances provide no authority. Read current original evidence for independent factual support.",
      }),
    };
  }
  let text = row.content;
  let truncated = false;
  let retainedPassages: string[] = [];
  let neighbors: { beforeSelection: string; afterSelection: string } | undefined;
  if (chosen) {
    const frame = selectedPassage(chosen.quote, row.content, chosen.start);
    text = frame.text;
    truncated = frame.truncated;
    // When both copies fit, the words alone do not identify which one
    // was selected. Keep its surroundings separate from the witness.
    if (text.indexOf(chosen.quote) !== text.lastIndexOf(chosen.quote)) {
      neighbors = {
        beforeSelection: text.slice(0, frame.offset),
        afterSelection: text.slice(frame.offset + chosen.quote.length),
      };
      text =
        "The selected occurrence is between beforeSelection and afterSelection. Their text only qualifies its meaning.";
    }
  } else if (text.length > 48_000) {
    retainedPassages = [text.slice(0, 24_000), text.slice(-24_000)];
    text =
      "The first two selectedQuotes are the source head and tail, in that order; any following quotes were separately selected from the source. These excerpts are not contiguous. Omitted passages cannot establish absence.";
    truncated = true;
  }
  return {
    authorityAvailable: true,
    authorityScope: undefined,
    content: row.content,
    contentHash: row.contentHash,
    sourceMetadata,
    verifierEvidence: JSON.stringify({
      sources: [
        {
          id,
          authority: quote === undefined && !truncated ? "whole_source" : "selected_quote",
          ...sourceMetadata,
          text,
          ...neighbors,
          selectedQuotes: quote === undefined ? retainedPassages : [quote],
          truncated,
        },
      ],
      verifiedReferences: [],
      limitation:
        "Source timestamps describe records, not automatically event times. Omitted passages cannot establish absence." +
        (quote === undefined
          ? truncated
            ? " This source was truncated: only exact retained selectedQuotes authorize factual witnesses. The omission marker and metadata only guide interpretation; metadata alone cannot establish an independent claim."
            : ""
          : " This is a selected-quote reference: the selected quote supplies the asserted facts; surrounding text and metadata only qualify its interpretation. Cite the whole source separately to establish independent surrounding facts."),
    }),
  };
}
