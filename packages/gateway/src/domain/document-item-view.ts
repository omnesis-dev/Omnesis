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
   * may read: the part of the named whole that stores the item, or the
   * document carrying the whole's id when no part does. Absent for a parent
   * in the same document, and for one whose document is missing or
   * unreadable.
   */
  documentId?: string;
  title?: string;
  /** When the parent was written, where its item is stored and readable. */
  at?: string;
  /** Who wrote the parent, as its source names them, under the same condition. */
  authorName?: string;
}

/** One item as `GET /documents/:id` serves it. Offsets point into the served `content`. */
export interface DocumentItemView {
  id: string;
  at: string;
  start: number;
  end: number;
  textStart?: number;
  textEnd?: number;
  /** The words are the transcript of a recording, such as a voice note. */
  transcribed?: true;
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
 *
 * The one reading of an item's author: the document read and the watch
 * runtime both ask this, so a message is by the same person wherever it is
 * shown or matched. Its lookups are remembered for as long as the resolver is
 * held, so hold one for a request or a batch and never for a process, or a
 * person merged afterwards keeps their old id.
 */
export function itemAuthorPersonResolver(db: Db): (author: DocumentItemAuthor) => string | null {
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

/** One readable document of a whole a parent is looked for in. */
interface ParentHolder {
  id: string;
  title: string;
  part: number;
  /** The document that carries the whole's own id. */
  isBase: boolean;
}

/**
 * The readable documents that make up each whole named by `baseExternalIds`
 * in the subject's source and stream, first part first. A document that is
 * not split is a whole of one. A source that replies across documents names
 * the other whole, not the part that holds the item, so every part is a
 * candidate.
 */
function wholeDocuments(
  db: Db,
  subject: DocumentItemSubject,
  baseExternalIds: readonly string[],
): Map<string, ParentHolder[]> {
  const out = new Map<string, ParentHolder[]>();
  if (baseExternalIds.length === 0) return out;
  const wanted = JSON.stringify(baseExternalIds);
  const rows = db
    .prepare<unknown[], { base: string; id: string; title: string; part: number; is_base: number }>(
      `SELECT wanted.value AS base, d.id, d.title, COALESCE(c.part, 1) AS part, 1 AS is_base
         FROM json_each(?) AS wanted
         JOIN documents AS d
           ON d.provider_id = ? AND d.source_id = ? AND d.external_id = wanted.value
          AND d.stream_id = ?
         LEFT JOIN document_continuations AS c ON c.document_id = d.id
       UNION
       SELECT wanted.value AS base, d.id, d.title, c.part, d.external_id = wanted.value AS is_base
         FROM json_each(?) AS wanted
         JOIN document_continuations AS c
           ON c.source_id = ? AND c.stream_id = ? AND c.base_external_id = wanted.value
         JOIN documents AS d ON d.id = c.document_id
        ORDER BY part`,
    )
    .all(
      wanted,
      subject.providerId,
      subject.sourceId,
      subject.streamId,
      wanted,
      subject.sourceId,
      subject.streamId,
    );
  const readable = knowledgeDocumentsReadable(
    db,
    rows.map((row) => ({ documentId: row.id, sourceId: subject.sourceId })),
  );
  rows.forEach((row, index) => {
    if (!readable[index]) return;
    const holders = out.get(row.base) ?? [];
    if (holders.some((holder) => holder.id === row.id)) return;
    holders.push({ id: row.id, title: row.title, part: row.part, isBase: row.is_base === 1 });
    out.set(row.base, holders);
  });
  return out;
}

/** What is stored about a parent item. */
interface ParentItem {
  atMs: number;
  authorName?: string;
}

function storedAuthorName(raw: string | null): string | undefined {
  if (raw === null) return undefined;
  try {
    const name = (JSON.parse(raw) as { name?: unknown }).name;
    return typeof name === "string" && name.length > 0 ? name : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The stored items named by `itemIds` in any of `documentIds`, keyed by the
 * JSON of `[documentId, itemId]`. Looked up by item id, so the cost follows
 * the parents asked for and not the size of the candidate documents.
 */
function parentItems(
  db: Db,
  documentIds: readonly string[],
  itemIds: readonly string[],
): Map<string, ParentItem> {
  if (documentIds.length === 0 || itemIds.length === 0) return new Map();
  return new Map(
    db
      .prepare<
        [string, string],
        { document_id: string; item_id: string; at_ms: number; author: string | null }
      >(
        `SELECT i.document_id, i.item_id, i.at_ms, i.author FROM json_each(?) AS wanted
           JOIN document_items AS i ON i.item_id = wanted.value
          WHERE i.document_id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(itemIds), JSON.stringify(documentIds))
      .map((row) => {
        const authorName = storedAuthorName(row.author);
        return [
          JSON.stringify([row.document_id, row.item_id]),
          { atMs: row.at_ms, ...(authorName === undefined ? {} : { authorName }) },
        ];
      }),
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

  const resolve = itemAuthorPersonResolver(db);
  const people = new Map<DocumentItemAuthor, string | null>();
  for (const item of stored) {
    if (item.author && !people.has(item.author)) people.set(item.author, resolve(item.author));
  }
  const names = canonicalNames(db, [
    ...new Set([...people.values()].filter((id): id is string => id !== null)),
  ]);
  const authors = new Map<DocumentItemAuthor, DocumentItemAuthorView | undefined>();
  for (const [author, personId] of people) authors.set(author, authorView(author, personId, names));

  // A parent is looked for in this document first, then in the whole the
  // item names: every part of it, or the other parts of this document's own
  // whole when it names none.
  const own = new Map(stored.map((item) => [item.id, item]));
  const replies = stored.filter((item) => item.parent !== null);
  const ownWhole =
    replies.length === 0
      ? undefined
      : db
          .prepare<[string], { base_external_id: string }>(
            "SELECT base_external_id FROM document_continuations WHERE document_id = ?",
          )
          .get(subject.id);
  const ownBase = ownWhole?.base_external_id ?? subject.externalId;
  const parentBase = (item: StoredDocumentItem): string | null => {
    if (!item.parent) return null;
    const named = item.parent.externalId;
    const sameWhole = named == null || named === subject.externalId || named === ownBase;
    if (sameWhole && own.has(item.parent.id)) return null;
    // Only a split document has other parts to look in.
    if (sameWhole) return ownWhole ? ownBase : null;
    return named;
  };
  const wholes = wholeDocuments(db, subject, [
    ...new Set(stored.map(parentBase).filter((base): base is string => base !== null)),
  ]);
  const wantedItems = new Set<string>();
  const candidateDocuments = new Set<string>();
  for (const item of stored) {
    const base = parentBase(item);
    const holders = base === null ? undefined : wholes.get(base);
    if (!holders || !item.parent) continue;
    wantedItems.add(item.parent.id);
    for (const holder of holders) if (holder.id !== subject.id) candidateDocuments.add(holder.id);
  }
  const found = parentItems(db, [...candidateDocuments], [...wantedItems]);
  const authorName = (author: DocumentItemAuthor | null): string | undefined => {
    const view = author ? authors.get(author) : undefined;
    return view?.name ?? view?.personName;
  };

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
    if (item.transcribed) view.transcribed = true;
    const author = item.author ? authors.get(item.author) : undefined;
    if (author) view.author = author;
    if (item.parent) {
      const parent: DocumentItemParentView = { id: item.parent.id };
      const base = parentBase(item);
      if (base === null) {
        const sibling = own.get(item.parent.id);
        if (sibling) {
          parent.at = new Date(sibling.atMs).toISOString();
          const name = authorName(sibling.author);
          if (name !== undefined) parent.authorName = name;
        }
      } else {
        const holders = (wholes.get(base) ?? []).filter((holder) => holder.id !== subject.id);
        const holder = holders.find((candidate) =>
          found.has(JSON.stringify([candidate.id, item.parent!.id])),
        );
        // A whole that stores no such item is still named as the document
        // answered, by the document that carries its id.
        const document = holder ?? (base === ownBase ? undefined : holders.find((h) => h.isBase));
        if (document) {
          parent.documentId = document.id;
          parent.title = document.title;
        }
        const answered = holder
          ? found.get(JSON.stringify([holder.id, item.parent.id]))
          : undefined;
        if (answered) {
          parent.at = new Date(answered.atMs).toISOString();
          if (answered.authorName !== undefined) parent.authorName = answered.authorName;
        }
      }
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
