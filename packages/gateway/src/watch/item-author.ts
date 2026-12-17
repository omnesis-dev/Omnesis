// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Who wrote an item, as a person of this install.
 *
 * A source names an author by its own handles. Which person they name is
 * decided by the resolver `GET /documents/:id` serves an item's author with
 * (`itemAuthorPersonResolver`); this adds what the runtime reads beside the
 * person: the name to show and whether the author is the owner or an agent.
 * One resolver answers each distinct author once, so a batch of items by the
 * same few people costs a few lookups.
 */

import { bindingTokens, type BindingToken } from "@omnesis/watch/journal";
import { itemAuthorPersonResolver } from "../domain/document-item-view.js";
import type { DocumentItemAuthor } from "@omnesis/types";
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
  /** The source's asserted handles, never aliases inferred from its contacts. */
  readonly bindings: (sourceId: string) => BindingToken[];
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
  const personOf = itemAuthorPersonResolver(db);
  const resolved = new Map<string, ResolvedItemAuthor | null>();
  const canonicalName = db.prepare<[string], { canonical_name: string }>(
    "SELECT canonical_name FROM people WHERE id = ?",
  );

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
        bindings: (sourceId) => bindingTokens(sourceId, [author], true),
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
