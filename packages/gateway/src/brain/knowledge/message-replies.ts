// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sourceTypeOf } from "@omnesis/types";
import { getSourceDocumentProfile } from "../../data/repositories/SourceDocumentProfileRepository.js";
import { boundedOriginalHeaderSql, isCognitionAuthoredDocument } from "../cognition-authored.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
type Peer = { documentId: string; direction: "inbound" | "outbound"; edgeType: "replies-to" };
const MAX_MEMBERS = 32;
const RECHECK_MEMBERS = 8;
// Share this across the cohort, including seed and rendered-message probes.
const MAX_GATE_HEADERS = 72;
type SourceRead = Database.Statement<[string], { source_id: string }>;
const sourceReads = new WeakMap<Db, SourceRead>();
type Profile = ReturnType<typeof getSourceDocumentProfile>;
export interface MessageParent {
  id: string;
  /** An entire three-message thread with no other declared parent. */
  opening?: string;
}
type GateBudget = { remaining: number; profiles: Map<string, Profile> };
type Recheck = { candidate?: (ids: string[]) => boolean };

function messageSource(db: Db): SourceRead | undefined {
  const cached = sourceReads.get(db);
  if (cached) return cached;
  // Minimal replay databases may have only the evidence tables. An
  // unindexed fallback here would scan the corpus on every arrival.
  if (
    db
      .prepare(
        `SELECT COUNT(*) FROM sqlite_schema WHERE
         (type='index' AND name='idx_documents_thread_id') OR
         (type='table' AND name IN (
          'source_document_profiles','knowledge_source_revisions','document_continuations'
         ))`,
      )
      .pluck()
      .get() !== 4
  )
    return;
  const removals = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='removed_sources'").get();
  const source = db.prepare<[string], { source_id: string }>(`
    SELECT d.source_id FROM documents d
    LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
    WHERE d.id=? AND COALESCE(r.deleted,0)=0
    ${removals ? "AND NOT EXISTS(SELECT 1 FROM removed_sources x WHERE x.id=d.source_id)" : ""}`);
  sourceReads.set(db, source);
  return source;
}

function value(field: unknown, path: string): unknown {
  if (typeof path !== "string" || !path || path.length > 256) return;
  for (const key of path.split(".")) {
    if (!field || typeof field !== "object" || Array.isArray(field) || !Object.hasOwn(field, key))
      return;
    field = (field as Record<string, unknown>)[key];
  }
  return field;
}
function identifier(v: unknown) {
  return typeof v === "string" && v.length > 0 && v.length <= 512 && v.trim() === v ? v : undefined;
}

/** Local navigation only. Providers describe the opaque keys they already
 * stored. Do not resync a source or persist a second copy of its headers.
 * Thread membership narrows an indexed seek and never establishes a reply.
 * Call inside the caller's snapshot after authorizing the seed. */
export function messageReplies(
  db: Db,
  source: string,
  from: string,
  check?: () => void,
  recheck?: Recheck,
): Peer[] {
  check?.();
  if (!messageSource(db)) return [];
  const parents = threadParents(db, source, from, { check, recheck })?.parents;
  if (!parents) return [];
  const peers: Peer[] = [];
  const target = parents.get(from);
  for (const [documentId, parent] of parents) {
    const outbound = documentId === target;
    if (outbound || parent === from)
      peers.push({
        documentId,
        direction: outbound ? "outbound" : "inbound",
        edgeType: "replies-to",
      });
  }
  return peers;
}

/** A missing parent in a thread is not evidence of a standalone message.
 * Check only the seed's own declaration, even when the thread id or
 * referenced original is missing. Called on an authorized original. */
export function prepareStandaloneMessage(db: Db, excluded: readonly string[]) {
  return prepareMessageTest(db, excluded, "standalone");
}

/** A heading and field labels in an ordinary document are not a message.
 * Check its declared family and draft flag before matching a rendered body.
 * A direct reply can use this, too. Its parent is resolved separately. */
export function isDeclaredMessage(db: Db, id: string) {
  return prepareMessageTest(db, [], "declared")(id);
}

function prepareMessageTest(
  db: Db,
  excluded: readonly string[],
  mode: "standalone" | "declared",
  budget?: GateBudget,
) {
  const source = messageSource(db);
  if (!source) return () => false;
  const profiles = budget?.profiles ?? new Map<string, Profile>();
  const continued = db.prepare("SELECT 1 FROM document_continuations WHERE document_id=?");
  const read = db
    .prepare<[string], string>(
      `
 SELECT d.metadata FROM documents d WHERE d.id=? AND ${boundedOriginalHeaderSql}`,
    )
    .pluck();
  return (id: string, requireProfile = false) => {
    const row = source.get(id);
    if (!row || isBrainExcludedSource(excluded, row.source_id) || continued.get(id)) return false;
    const ordinary = mode === "standalone" && !requireProfile;
    const type = sourceTypeOf(row.source_id);
    if (!profiles.has(type)) profiles.set(type, getSourceDocumentProfile(db, type));
    const spec = profiles.get(type)?.messageReply;
    if (!spec) return ordinary;
    if (budget) {
      budget.remaining--;
      if (budget.remaining < 0) return false;
    }
    const raw = read.get(id);
    if (!raw || !spec.inReplyToPath || spec.inReplyToPath.length > 256) return false;
    const meta: unknown = JSON.parse(raw);
    if (value(meta, "documentType") !== spec.documentType) return ordinary;
    const draft = spec.draftPath ? value(meta, spec.draftPath) : undefined;
    return (
      (draft === undefined || draft === false) &&
      (mode === "declared" || value(meta, spec.inReplyToPath) === undefined)
    );
  };
}

function parentOf(
  thread: NonNullable<ReturnType<typeof threadParents>>,
  id: string,
): MessageParent | null {
  const parent = thread.parents.get(id);
  if (!parent) return null;
  const opening = thread.parents.get(parent);
  return opening && opening === thread.root ? { id: parent, opening } : { id: parent };
}

/** One authorized seed. Reuse the same bounded profile read for both hops. */
export function routingParent(db: Db, source: string, id: string) {
  if (!messageSource(db)) return null;
  const thread = threadParents(db, source, id, {});
  return thread ? parentOf(thread, id) : null;
}

/** One snapshot only. Share the resolved identifiers within a cohort and
 * cap the total number of headers on the writer, including seed probes.
 * Undefined means the caller must keep the sources eligible. */
export function prepareMessageParents(
  db: Db,
  excluded: readonly string[] = [],
  scope: "cohort" | "trio" = "cohort",
): (id: string, declared?: boolean) => MessageParent | null | undefined {
  const source = messageSource(db);
  if (!source) return (_id, declared) => (declared ? undefined : null);
  // Only a seed probe and three envelopes for a follow-up recheck.
  const budget: GateBudget = {
    remaining: scope === "trio" ? 4 : MAX_GATE_HEADERS,
    profiles: new Map(),
  };
  const resolved = new Map<string, MessageParent | null>();
  let declaration: ReturnType<typeof prepareMessageTest> | undefined;
  return (id, declared) => {
    // A declaration matters even without a thread. Charge its metadata
    // read against the same budget before reusing any cached parent.
    if (declared !== undefined) {
      declaration ??= prepareMessageTest(db, excluded, "declared", budget);
      if (declaration(id) !== declared || budget.remaining < 0) return undefined;
    }
    if (resolved.has(id)) return resolved.get(id);
    const row = source.get(id);
    if (!row || isBrainExcludedSource(excluded, row.source_id)) return null;
    const thread = threadParents(db, row.source_id, id, { budget });
    if (budget.remaining < 0) return undefined;
    if (thread) for (const key of thread.parents.keys()) resolved.set(key, parentOf(thread, key));
    return resolved.get(id) ?? null;
  };
}

function threadParents(
  db: Db,
  source: string,
  from: string,
  { check, recheck, budget }: { check?: () => void; recheck?: Recheck; budget?: GateBudget },
) {
  const limit = recheck ? RECHECK_MEMBERS : MAX_MEMBERS;
  const type = sourceTypeOf(source);
  let profile = budget?.profiles.get(type);
  if (profile === undefined) {
    profile = getSourceDocumentProfile(db, type);
    budget?.profiles.set(type, profile);
  }
  const spec = profile?.messageReply;
  if (
    !spec ||
    typeof spec.documentType !== "string" ||
    !spec.documentType ||
    spec.messageIdPath === spec.inReplyToPath ||
    isCognitionAuthoredDocument(source, spec.documentType)
  )
    return;
  check?.();
  if (budget) {
    budget.remaining--;
    if (budget.remaining < 0) return;
  }
  const seed = db
    .prepare<[string, string], { thread: unknown; provider: string; stream: string }>(
      `
    SELECT json_extract(d.metadata,'$.extra.threadId') thread,d.provider_id provider,d.stream_id stream
    FROM documents d WHERE d.id=? AND d.source_id=? AND ${boundedOriginalHeaderSql}`,
    )
    .get(from, source);
  const thread = identifier(seed?.thread);
  if (!seed || !thread) return;
  check?.();
  // Most cue publications have no gated message in this thread. Avoid
  // loading and parsing the entire set of envelopes to prove that absence.
  if (recheck?.candidate) {
    const ids = db
      .prepare<[string, string, number], { id: string }>(
        `SELECT d.id
      FROM documents d INDEXED BY idx_documents_thread_id
      WHERE d.source_id=? AND json_extract(d.metadata,'$.extra.threadId')=? LIMIT ?`,
      )
      .all(source, thread, limit + 1);
    const { candidate } = recheck;
    if (ids.length > limit || !candidate(ids.map((row) => row.id).filter((id) => id !== from)))
      return;
  }
  // A long thread has no admissible parent. Prove that from the expression
  // index alone before spending a shared writer budget on its envelopes.
  const available = Math.min(limit, budget?.remaining ?? limit);
  if (
    budget &&
    db
      .prepare<[string, string, number]>(
        `SELECT 1 FROM documents d INDEXED BY idx_documents_thread_id
       WHERE d.source_id=? AND json_extract(d.metadata,'$.extra.threadId')=? LIMIT 1 OFFSET ?`,
      )
      .get(source, thread, available)
  ) {
    if (available < limit) budget.remaining = -1;
    return;
  }
  const rows = db
    .prepare<
      [string, string, number],
      {
        id: string;
        metadata: string | null;
        provider: string;
        stream: string;
        part: number | null;
        deleted: number;
      }
    >(
      `
    SELECT d.id,d.provider_id provider,d.stream_id stream,c.part,
      CASE WHEN ${boundedOriginalHeaderSql} THEN d.metadata END metadata,
      COALESCE(r.deleted,0) deleted
    FROM documents d INDEXED BY idx_documents_thread_id
    LEFT JOIN document_continuations c ON c.document_id=d.id
    LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
    WHERE d.source_id=? AND json_extract(d.metadata,'$.extra.threadId')=? LIMIT ?`,
    )
    .all(source, thread, budget ? available : limit + 1);
  if (budget) budget.remaining -= rows.length;
  if (rows.length > limit) return;
  const messages = new Map<string, { key: string; parent?: string }>();
  let root: string | undefined;
  const owners = new Map<string, string | null>();
  for (const row of rows) {
    check?.();
    if (
      row.provider !== seed.provider ||
      row.stream !== seed.stream ||
      row.deleted ||
      (row.part !== null && row.part !== 1)
    )
      continue;
    // An oversized envelope could contain an indistinguishable duplicate.
    if (!row.metadata) return;
    const meta: unknown = JSON.parse(row.metadata);
    if (value(meta, "documentType") !== spec.documentType) continue;
    const draft = spec.draftPath ? value(meta, spec.draftPath) : undefined;
    if (draft !== undefined && draft !== false) continue;
    const key = identifier(value(meta, spec.messageIdPath));
    if (!key) continue;
    const declared = value(meta, spec.inReplyToPath);
    if (declared === undefined) root = row.id;
    messages.set(row.id, { key, parent: identifier(declared) });
    owners.set(key, owners.has(key) ? null : row.id);
  }
  const parents = new Map<string, string | null>();
  for (const [id, self] of messages) {
    const parent = self.parent && owners.get(self.parent);
    // Neither a duplicated key nor a reciprocal pair establishes direction.
    parents.set(
      id,
      parent && owners.get(self.key) === id && messages.get(parent)?.parent !== self.key
        ? parent
        : null,
    );
  }
  // Missing, repeated or unresolved keys may still expose a legitimate
  // direct reply. Never continue through them to an earlier message.
  return {
    parents,
    root:
      rows.length === 3 && messages.size === 3 && rows.every((row) => row.part === null)
        ? root
        : undefined,
  };
}
