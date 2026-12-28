// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { originalVisibilityClause } from "./storage-source-fence.js";
import type { QualifiedKnowledgeSupport } from "./qualified-support.js";
import type Database from "better-sqlite3";

// Each view has its own read budget. A selected quote can require the full
// document to validate its attribution. Charge each actual read, including
// repeated reads for different selectors and proofs on different pages.
const MAX_ORIGINAL_BYTES = 128 * 1024;
const MAX_VIEW_BYTES = 512 * 1024;
const MAX_VIEW_READS = 64;

export function orientationSourceBudget(db: Database.Database, check: () => void) {
  // Older, minimal stores can lack metadata, titles and source dates. Use
  // only known columns. SQLite reads byte counts from the record header.
  const columns = new Set(
    db
      .prepare<[], { name: string }>("PRAGMA table_info(documents)")
      .all()
      .map((r) => r.name),
  );
  if (!columns.has("content")) return () => false;
  const size = [
    "content",
    "content_hash",
    "title",
    "metadata",
    "source_created_at",
    "source_updated_at",
  ]
    .filter((name) => columns.has(name))
    .map((name) => `coalesce(octet_length(${name}),0)`)
    .join("+");
  // The overview can reach an original through other pages, bypassing the
  // brief's direct source shortlist. Check before charging or reading it.
  const lookup = db.prepare<[string], { bytes: number }>(
    `SELECT ${size} AS bytes FROM documents d WHERE d.id=?${originalVisibilityClause(db)}`,
  );
  let remaining = MAX_VIEW_BYTES;
  let reads = MAX_VIEW_READS;
  return (id: string) => {
    check();
    if (remaining <= 0 || reads <= 0) return false;
    const bytes = lookup.get(id)?.bytes;
    if (bytes === undefined || bytes > MAX_ORIGINAL_BYTES || bytes > remaining) return false;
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
