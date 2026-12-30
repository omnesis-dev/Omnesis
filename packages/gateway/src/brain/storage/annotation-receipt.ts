// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { ANNOTATION_CONTEXT_VERIFIER } from "../annotation-verification.js";
import { annotationSourceVersions } from "../knowledge/storage-source-fence.js";
import { KnowledgeStorageError } from "../knowledge/types.js";
import type Database from "better-sqlite3";

type Kind = "doc" | "person";
interface Note {
  id: string;
  doc_id?: string;
  person_id?: string;
  claim_text: string;
  claim_type: string;
  claim_basis: string;
  evidence_doc_id: string;
  evidence_quote: string;
  verification_state: string | null;
  verification_receipt: string | null;
}
interface Atom {
  annotation_id: string;
  position: number;
  evidence_doc_id: string;
  evidence_quote: string;
}

/** Only fetch atoms of the already bounded, visible candidates. Preserve
 * multiplicity and order even if two quotes come from the same document. */
function witnesses(db: Database.Database, kind: Kind, ids: string[]) {
  const rows = db
    .prepare<[string], Atom>(
      `SELECT annotation_id,position,evidence_doc_id,evidence_quote FROM ${kind}_annotation_evidence
      WHERE annotation_id IN (SELECT value FROM json_each(?)) AND broken_at IS NULL
      ORDER BY annotation_id,position`,
    )
    .all(JSON.stringify(ids));
  const byNote = new Map<string, Atom[]>();
  for (const row of rows) {
    const atoms = byNote.get(row.annotation_id) ?? [];
    atoms.push(row);
    byNote.set(row.annotation_id, atoms);
  }
  return byNote;
}

function signature(
  kind: Kind,
  n: Note,
  atoms: readonly Atom[],
  sources: ReadonlyMap<string, string>,
) {
  const subject = kind === "doc" ? sources.get(n.doc_id!) : n.person_id;
  if (!subject || !sources.has(n.evidence_doc_id)) return null;
  const hash = createHash("sha256").update(
    JSON.stringify([
      ANNOTATION_CONTEXT_VERIFIER,
      kind,
      n.id,
      subject,
      n.claim_type,
      n.claim_basis,
      n.claim_text,
      sources.get(n.evidence_doc_id),
      n.evidence_quote,
    ]),
  );
  for (const atom of atoms) {
    const source = sources.get(atom.evidence_doc_id);
    if (!source) return null;
    hash.update(JSON.stringify([atom.position, source, atom.evidence_quote]));
  }
  return hash.digest("base64url");
}

/** A positive check binds the saved text and all of its live sources.
 * Reuse the source versions just compared inside this writer transaction.
 * No copies of personal text in the proof. A timestamp refresh alone
 * must never renew or replace it. */
export function saveAnnotationReceipt(
  db: Database.Database,
  kind: Kind,
  id: string,
  versions: ReadonlyMap<string, string>,
) {
  const row = db.prepare<[string], Note>(`SELECT * FROM ${kind}_annotations WHERE id=?`).get(id);
  if (!row)
    throw new KnowledgeStorageError("revision_conflict", "The checked annotation was withdrawn.");
  const evidence = witnesses(db, kind, [id]).get(id) ?? [];
  const receipt = signature(kind, row, evidence, versions);
  if (!receipt)
    throw new KnowledgeStorageError(
      "revision_conflict",
      "Read the current originals before verifying this annotation.",
    );
  db.prepare(`UPDATE ${kind}_annotations SET verification_receipt=? WHERE id=?`).run(receipt, id);
}

/** No revalidation writes on a read. Old approvals remain part of the
 * history. Only fresh approvals can serve as verified hints or avoid
 * verification of a repeated claim. Batch evidence and source lookups. */
export function currentAnnotationRows<T extends Note>(
  db: Database.Database,
  kind: Kind,
  rows: T[],
  prime = false,
): T[] {
  const checked = rows.filter(
    (row) => row.verification_state === "verified" && row.verification_receipt,
  );
  const trusted = new Set<string>();
  if (checked.length) {
    const evidence = witnesses(
      db,
      kind,
      checked.map((r) => r.id),
    );
    const ids = new Set<string>();
    for (const row of checked) {
      if (row.doc_id) ids.add(row.doc_id);
      ids.add(row.evidence_doc_id);
      for (const a of evidence.get(row.id) ?? []) ids.add(a.evidence_doc_id);
    }
    const versions = annotationSourceVersions(db, [...ids]);
    for (const row of checked) {
      if (signature(kind, row, evidence.get(row.id) ?? [], versions) === row.verification_receipt)
        trusted.add(row.id);
    }
  }
  return rows.filter((row) => {
    if (row.verification_state === "verified" && !trusted.has(row.id))
      row.verification_state = "unverified";
    return !prime || row.verification_state === null || row.verification_state === "verified";
  });
}

/** A change can be delivered after the new version has already been
 * verified. Check the actual originals, even if the clocks disagree.
 * Deletions never take this shortcut. */
export function recheckedAnnotations(
  db: Database.Database,
  kind: Kind,
  candidates: readonly { id: string; checked: number }[],
) {
  const ids = candidates.filter((row) => row.checked).map((r) => r.id);
  const keep = new Set<string>();
  if (!ids.length) return keep;
  const select = db.prepare<[string], Note>(
    `SELECT * FROM ${kind}_annotations WHERE id IN (SELECT value FROM json_each(?)) AND verification_state='verified' AND verification_receipt IS NOT NULL`,
  );
  for (let i = 0; i < ids.length; i += 64) {
    const rows = select.all(JSON.stringify(ids.slice(i, i + 64)));
    for (const approved of currentAnnotationRows(db, kind, rows, true)) keep.add(approved.id);
  }
  return keep;
}

/** A changed receipt or stale mirror can remove a row after SQL LIMIT.
 * Pay for a single bounded refill only when a full page lost candidates.
 * Re-read the whole window so ties and concurrent changes cannot duplicate
 * rows. A busy rewrite can still leave fewer than the requested count. */
export function fillAnnotationWindow<T>(
  limit: number,
  read: (take: number) => T[],
  current: (candidates: T[]) => T[],
) {
  const candidates = read(limit);
  const kept = current(candidates);
  return candidates.length === limit && kept.length < limit
    ? current(read(limit + 64)).slice(0, limit)
    : kept;
}
