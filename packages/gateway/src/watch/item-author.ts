// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Who wrote an item, as a person of this install.
 *
 * A source names an author by its own handles. This reads them the way the
 * people resolver links a mention and the way `GET /documents/:id` serves an
 * item's author, without writing anything: the owner's own items go to the
 * self person, an agent to nobody, and identifiers through the alias table and
 * its merges. One resolver answers each distinct author once, so a batch of
 * items by the same few people costs a few lookups.
 */

import { PERSON_IDENTIFIER_KINDS, type DocumentItemAuthor } from "@omnesis/types";
import {
  AliasLookupCache,
  findAliasOwnerCached,
  loadNonIdentifyingEmails,
} from "../data/repositories/PersonRepository.js";
import { storedIdentifierValue } from "../domain/PeopleResolutionService.js";
import type { Db } from "../data/types.js";

/** An author as stored on an item row, resolved. */
export interface ResolvedItemAuthor {
  /** The canonical person after merges, or null when the handles name nobody. */
  readonly personId: string | null;
  readonly isSelf: boolean;
  /** The name the source shows for the author, when it gave one. */
  readonly shownName: string | null;
  /** The shown name, else the resolved person's canonical name. */
  readonly name: string | null;
  readonly kind: "person" | "agent";
}

/** A resolver over stored author JSON, memoised for as long as it is held. */
export type ItemAuthorResolver = (storedAuthor: string | null) => ResolvedItemAuthor | null;

function parseAuthor(raw: string): DocumentItemAuthor | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" ? (parsed as DocumentItemAuthor) : null;
  } catch {
    return null;
  }
}

/**
 * Build a resolver over `db`. `null` in, `null` out: an item nobody wrote.
 *
 * The memo is keyed on the stored JSON, which is canonical per author, and
 * lives as long as the resolver — so hold one for a batch, not for a process,
 * or a person merged afterwards keeps their old id.
 */
export function itemAuthorResolver(db: Db): ItemAuthorResolver {
  const aliases = new AliasLookupCache();
  const resolved = new Map<string, ResolvedItemAuthor | null>();
  let self: string | null | undefined;
  let nonIdentifying: Set<string> | undefined;
  const firstSeen = db.prepare<[string], { first_seen: string }>(
    "SELECT first_seen FROM people WHERE id = ?",
  );
  const canonicalName = db.prepare<[string], { canonical_name: string }>(
    "SELECT canonical_name FROM people WHERE id = ?",
  );

  const personOf = (author: DocumentItemAuthor): string | null => {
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
        const stored = storedIdentifierValue(db, kind, identifier.value, aliases);
        if (kind === "email") {
          nonIdentifying ??= loadNonIdentifyingEmails(db);
          // A shared address names no one, whoever happens to own its alias.
          if (nonIdentifying.has(stored)) continue;
        }
        const match = findAliasOwnerCached(db, aliases, kind, stored);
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

  return (storedAuthor) => {
    if (storedAuthor === null) return null;
    const cached = resolved.get(storedAuthor);
    if (cached !== undefined) return cached;
    const author = parseAuthor(storedAuthor);
    let answer: ResolvedItemAuthor | null = null;
    if (author) {
      const personId = personOf(author);
      const shown = typeof author.name === "string" && author.name.length > 0 ? author.name : null;
      answer = {
        personId,
        isSelf: author.isSelf === true,
        shownName: shown,
        name:
          shown ??
          (personId === null ? null : (canonicalName.get(personId)?.canonical_name ?? null)),
        kind: author.kind === "agent" ? "agent" : "person",
      };
    }
    resolved.set(storedAuthor, answer);
    return answer;
  };
}
