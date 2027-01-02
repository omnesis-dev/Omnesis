// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { knowledgeDocumentColumns, knowledgeTablePresent } from "./read-lookups.js";
import { originalSizeSql, pendingRemovalClause } from "./storage-source-fence.js";
import type { QualifiedKnowledgeSupport } from "./qualified-support.js";
import type Database from "better-sqlite3";

// Each view has its own read budget. A selected quote can require the full
// document to validate its attribution. Charge each actual read, including
// repeated reads for different selectors and proofs on different pages.
const MAX_ORIGINAL_BYTES = 128 * 1024;
const MAX_VIEW_BYTES = 512 * 1024;
const MAX_VIEW_READS = 64;

export function orientationSourceBudget(
  db: Database.Database,
  check: () => void,
  excludedSources: readonly string[] = [],
) {
  const size = originalSizeSql(db);
  const scoped = excludedSources.length > 0;
  const columns = knowledgeDocumentColumns(db);
  if (
    !size ||
    (!columns.has("source_id") && (scoped || knowledgeTablePresent(db, "removed_sources"))) ||
    (knowledgeTablePresent(db, "removed_documents") &&
      ["provider_id", "source_id", "external_id", "stream_id"].some((name) => !columns.has(name)))
  )
    return () => false;
  // The overview can reach an original through other pages, bypassing the
  // brief's direct source shortlist. Pending removals and exclusions must
  // not spend the budget for the originals that can still be checked.
  const lookup = db.prepare<[string], { bytes: number; source?: string | null }>(
    `SELECT ${size} AS bytes${scoped ? ",d.source_id AS source" : ""} FROM documents d WHERE d.id=?${pendingRemovalClause(db)}`,
  );
  let remaining = MAX_VIEW_BYTES;
  let reads = MAX_VIEW_READS;
  return (id: string) => {
    check();
    if (remaining <= 0 || reads <= 0) return false;
    const row = lookup.get(id);
    if (!row || row.bytes > MAX_ORIGINAL_BYTES || row.bytes > remaining) return false;
    if (scoped && (!row.source || isBrainExcludedSource(excludedSources, row.source))) return false;
    const { bytes } = row;
    remaining -= bytes;
    reads--;
    return true;
  };
}

// Interpret only independent, asserted observations. Keep the page and
// section where the original verifier interpreted the statement. A change
// to the wire shape, a nested qualification or a multi-section assertion
// belongs in the full reader, never in an abbreviated line.
const observation = z.object({
  statement: z.string(),
  semantics: z.object({
    epistemicStatus: z.literal("asserted"),
    modality: z.literal("observation"),
    attribution: z.string().nullable(),
    validFrom: z.number().nullable(),
    validUntil: z.number().nullable(),
  }),
});
const scoped = z.object({
  claim: z.string().min(1),
  context: z.object({
    pageTitle: z.string(),
    sectionPaths: z.array(z.array(z.string())).max(1),
    enclosingClaims: z.array(z.string()).length(0),
    enclosingSemantics: z.array(z.unknown()).length(0),
    annotation: z.never().optional(),
    outcome: z.never().optional(),
  }),
});

export function orientationObservation(entry: QualifiedKnowledgeSupport) {
  try {
    const value = observation.safeParse(JSON.parse(entry.text)).data;
    if (!value) return;
    const placement = scoped.safeParse(JSON.parse(value.statement)).data;
    if (!placement) return;
    const { pageTitle, sectionPaths } = placement.context;
    const { attribution, validFrom, validUntil } = value.semantics;
    return {
      text: placement.claim,
      topic: [pageTitle, ...(sectionPaths[0] ?? [])].join(" / "),
      ...(attribution ? { attribution } : {}),
      ...(validFrom === null ? {} : { validFrom }),
      ...(validUntil === null ? {} : { validUntil }),
    };
  } catch {
    return;
  }
}
