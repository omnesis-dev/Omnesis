// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A document's items and its place in a split whole, as a reader is served
 * them: the stored facts with each author resolved to a person and each
 * parent in another document resolved to that document.
 *
 * Every lookup is made once per distinct author, identifier or parent
 * document and never once per item, so a day of two thousand messages costs
 * what a day of twenty does.
 */

import { PERSON_IDENTIFIER_KINDS } from "@omnesis/types";
import { knowledgeDocumentsReadable } from "../brain/knowledge/retrieval-fence.js";
import {
  readDocumentItems,
  readDocumentParts,
  type StoredDocumentItem,
} from "../data/document-items.js";
import {
  AliasLookupCache,
  findAliasOwnerCached,
  loadNonIdentifyingEmails,
} from "../data/repositories/PersonRepository.js";
import { storedIdentifierValue } from "./PeopleResolutionService.js";
import type { DocumentItemAuthor, DocumentItemFlag } from "@omnesis/types";
import type Database from "better-sqlite3";

type Db = Database.Database;

/** Who wrote an item, with the person the source's handle resolves to. */
export interface DocumentItemAuthorView {
  name?: string;
  /** The canonical person, after merges. Absent when the handle resolves to nobody. */
  personId?: string;
  personName?: string;
  isSelf?: true;
  kind?: "agent";
}

/** What an item answers. */
export interface DocumentItemParentView {
  id: string;
  /**
   * The document that holds the parent, when it is another one the caller
   * may read. Absent for a parent in the same document, and for one whose
   * document is missing or unreadable.
   */
  documentId?: string;
  title?: string;
  /** When the parent was written, where its item is stored and readable. */
  at?: string;
}

/** One item as `GET /documents/:id` serves it. Offsets point into the served `content`. */
export interface DocumentItemView {
  id: string;
  at: string;
  start: number;
  end: number;
  textStart?: number;
  textEnd?: number;
  flags: DocumentItemFlag[];
  author?: DocumentItemAuthorView;
  parent?: DocumentItemParentView;
}

/** A document's place among the parts of a split whole. */
export interface DocumentContinuationView {
  part: number;
  parts: number;
  /** Every stored part the caller may read, in order, this one included. */
  documents: { id: string; part: number }[];
}

/** The document whose items are read. */
export interface DocumentItemSubject {
  id: string;
  providerId: string;
  sourceId: string;
  streamId: string;
  externalId: string;
  contentHash: string;
}

/**
 * Resolves authors to people the way the people resolver links a mention,
 * without writing anything: the owner's own items go to the self person, an
 * agent to nobody, and identifiers through the alias table and its merges.
 */
function authorResolver(db: Db): (author: DocumentItemAuthor) => string | null {
  const cache = new AliasLookupCache();
  let self: string | null | undefined;
  let nonIdentifying: Set<string> | undefined;
  const firstSeen = db.prepare<[string], { first_seen: string }>(
    "SELECT first_seen FROM people WHERE id = ?",
  );
  return (author) => {
    if (author.kind === "agent") return null;
    if (author.isSelf === true) {
      if (self === undefined) {
        self =
          db
            .prepare<[], { id: string }>(
              "SELECT id FROM people WHERE is_self = 1 AND merged_into IS NULL LIMIT 1",
            )
            .get()?.id ?? null;
      }
      return self;
    }
    const matched = new Set<string>();
    // Kinds in their declared order, as the resolver reads a mention.
    for (const kind of PERSON_IDENTIFIER_KINDS) {
      for (const identifier of author.identifiers ?? []) {
        if (identifier.kind !== kind) continue;
        const stored = storedIdentifierValue(db, kind, identifier.value, cache);
        if (kind === "email") {
          nonIdentifying ??= loadNonIdentifyingEmails(db);
          // A shared address names no one, whoever happens to own its alias.
          if (nonIdentifying.has(stored)) continue;
        }
        const match = findAliasOwnerCached(db, cache, kind, stored);
        if (match) matched.add(match.canonicalId);
      }
    }
    if (matched.size <= 1) return matched.values().next().value ?? null;
    // Identifiers that name several people link to the earliest-seen one,
    // which is the person the resolver attaches such a mention to.
    return [...matched]
      .map((id) => ({ id, firstSeen: firstSeen.get(id)?.first_seen ?? "" }))
      .sort((a, b) => a.firstSeen.localeCompare(b.firstSeen) || a.id.localeCompare(b.id))[0]!.id;
  };
}

function canonicalNames(db: Db, personIds: readonly string[]): Map<string, string> {
  if (personIds.length === 0) return new Map();
  return new Map(
    db
      .prepare<[string], { id: string; canonical_name: string }>(
        `SELECT p.id, p.canonical_name FROM json_each(?) AS wanted
           JOIN people AS p ON p.id = wanted.value`,
      )
      .all(JSON.stringify(personIds))
      .map((row) => [row.id, row.canonical_name]),
  );
}

interface ParentDocument {
  id: string;
  title: string;
}

/**
 * The readable documents of the subject's source and stream that carry one of
 * `externalIds`, by external id.
 */
function parentDocuments(
  db: Db,
  subject: DocumentItemSubject,
  externalIds: readonly string[],
): Map<string, ParentDocument> {
  if (externalIds.length === 0) return new Map();
  const rows = db
    .prepare<[string, string, string, string], { id: string; external_id: string; title: string }>(
      `SELECT d.id, d.external_id, d.title FROM json_each(?) AS wanted
         JOIN documents AS d
           ON d.provider_id = ? AND d.source_id = ? AND d.external_id = wanted.value
          AND d.stream_id = ?`,
    )
    .all(JSON.stringify(externalIds), subject.providerId, subject.sourceId, subject.streamId);
  const readable = knowledgeDocumentsReadable(
    db,
    rows.map((row) => ({ documentId: row.id, sourceId: subject.sourceId })),
  );
  return new Map(
    rows.flatMap((row, index) =>
      readable[index] ? [[row.external_id, { id: row.id, title: row.title }] as const] : [],
    ),
  );
}

/** When each `[documentId, itemId]` pair was written, keyed by the pair's JSON. */
function parentItemTimes(
  db: Db,
  pairs: readonly (readonly [string, string])[],
): Map<string, number> {
  if (pairs.length === 0) return new Map();
  return new Map(
    db
      .prepare<[string], { document_id: string; item_id: string; at_ms: number }>(
        `SELECT i.document_id, i.item_id, i.at_ms FROM json_each(?) AS wanted
           JOIN document_items AS i
             ON i.document_id = json_extract(wanted.value, '$[0]')
            AND i.item_id = json_extract(wanted.value, '$[1]')`,
      )
      .all(JSON.stringify(pairs))
      .map((row) => [JSON.stringify([row.document_id, row.item_id]), row.at_ms]),
  );
}

function authorView(
  author: DocumentItemAuthor,
  personId: string | null,
  names: ReadonlyMap<string, string>,
): DocumentItemAuthorView | undefined {
  const view: DocumentItemAuthorView = {};
  if (author.name !== undefined) view.name = author.name;
  if (personId !== null) {
    view.personId = personId;
    const personName = names.get(personId);
    if (personName !== undefined) view.personName = personName;
  }
  if (author.isSelf === true) view.isSelf = true;
  if (author.kind === "agent") view.kind = "agent";
  return Object.keys(view).length > 0 ? view : undefined;
}

/**
 * The items of `subject` in body order, or `undefined` when it has none that
 * describe the body `subject.contentHash` names.
 */
export function documentItemViews(
  db: Db,
  subject: DocumentItemSubject,
): DocumentItemView[] | undefined {
  const stored = readDocumentItems(db, subject.id, subject.contentHash);
  if (!stored) return undefined;

  const resolve = authorResolver(db);
  const people = new Map<DocumentItemAuthor, string | null>();
  for (const item of stored) {
    if (item.author && !people.has(item.author)) people.set(item.author, resolve(item.author));
  }
  const names = canonicalNames(db, [
    ...new Set([...people.values()].filter((id): id is string => id !== null)),
  ]);
  const authors = new Map<DocumentItemAuthor, DocumentItemAuthorView | undefined>();
  for (const [author, personId] of people) authors.set(author, authorView(author, personId, names));

  const elsewhere = (item: StoredDocumentItem): string | null =>
    item.parent?.externalId != null && item.parent.externalId !== subject.externalId
      ? item.parent.externalId
      : null;
  const documents = parentDocuments(db, subject, [
    ...new Set(stored.map(elsewhere).filter((id): id is string => id !== null)),
  ]);
  const pairs = new Map<string, readonly [string, string]>();
  for (const item of stored) {
    const externalId = elsewhere(item);
    const document = externalId === null ? undefined : documents.get(externalId);
    if (!document || !item.parent) continue;
    const pair = [document.id, item.parent.id] as const;
    pairs.set(JSON.stringify(pair), pair);
  }
  const times = parentItemTimes(db, [...pairs.values()]);
  const own = new Map(stored.map((item) => [item.id, item.atMs]));

  return stored.map((item) => {
    const view: DocumentItemView = {
      id: item.id,
      at: new Date(item.atMs).toISOString(),
      start: item.start,
      end: item.end,
      flags: item.flags,
    };
    if (item.textStart !== null && item.textEnd !== null) {
      view.textStart = item.textStart;
      view.textEnd = item.textEnd;
    }
    const author = item.author ? authors.get(item.author) : undefined;
    if (author) view.author = author;
    if (item.parent) {
      const parent: DocumentItemParentView = { id: item.parent.id };
      const externalId = elsewhere(item);
      let atMs: number | undefined;
      if (externalId === null) {
        atMs = own.get(item.parent.id);
      } else {
        const document = documents.get(externalId);
        if (document) {
          parent.documentId = document.id;
          parent.title = document.title;
          atMs = times.get(JSON.stringify([document.id, item.parent.id]));
        }
      }
      if (atMs !== undefined) parent.at = new Date(atMs).toISOString();
      view.parent = parent;
    }
    return view;
  });
}

/**
 * Where `documentId` sits among the parts of a split whole, or `undefined`
 * when it is a whole on its own. Parts the caller may not read are left out
 * of `documents`; `parts` still says how many there are.
 */
export function documentContinuationView(
  db: Db,
  documentId: string,
  sourceId: string,
): DocumentContinuationView | undefined {
  const parts = readDocumentParts(db, documentId);
  const own = parts.find((part) => part.documentId === documentId);
  if (!own) return undefined;
  const readable = knowledgeDocumentsReadable(
    db,
    parts.map((part) => ({ documentId: part.documentId, sourceId })),
  );
  return {
    part: own.part,
    parts: own.parts,
    documents: parts
      .filter((_, index) => readable[index])
      .map((part) => ({ id: part.documentId, part: part.part })),
  };
}
