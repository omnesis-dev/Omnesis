// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Documents as a gateway that does not store document items receives them.
 *
 * A gateway that does not advertise `documentItems` knows nothing of items or
 * of a document split into parts. It suppresses an owner's delete by exact
 * external id and sweeps absent documents by exact external id, so a later
 * part (`<id>#part-N`) sent to it is a document of its own that escapes both.
 * Such a gateway therefore receives each whole as its first part only, with
 * no `items` and no `continuation`: the same single document an earlier
 * build wrote for it. The later parts are withheld and named, so the
 * collector can write them once the gateway learns to store them.
 */

import { documentContinuationProblem, type DocumentInput } from "@omnesis/types";

/** What the gateway the last compatibility check reached can store. */
export interface GatewayPeerCapabilities {
  /** Document items and documents split into parts (`documentItems`). */
  documentItems: boolean;
}

/**
 * Where the later parts withheld from a gateway that cannot store them are
 * recorded, by source. Ids only.
 */
export interface WithheldDocumentParts {
  record(sourceId: string, externalIds: readonly string[]): void;
  /** The later parts withheld from this source so far. */
  ids(sourceId: string): ReadonlySet<string>;
}

/** {@link legacyDocuments}'s result. */
export interface LegacyDocuments<T extends DocumentInput> {
  documents: T[];
  /** The later parts left out, by source. */
  withheld: Map<string, string[]>;
}

/**
 * `documents` as a gateway without `documentItems` receives them: every later
 * part of a split whole left out, and `items` and `continuation` removed from
 * the rest. Which documents are later parts is read from each document's own
 * sound continuation, never from the shape of its id.
 */
export function legacyDocuments<T extends DocumentInput>(
  documents: readonly T[],
): LegacyDocuments<T> {
  const kept: T[] = [];
  const withheld = new Map<string, string[]>();
  for (const document of documents) {
    const continuation = document.continuation;
    if (
      continuation !== undefined &&
      documentContinuationProblem(document.externalId, continuation) === null &&
      continuation.part > 1
    ) {
      const ids = withheld.get(document.sourceId) ?? [];
      ids.push(document.externalId);
      withheld.set(document.sourceId, ids);
      continue;
    }
    if (document.items === undefined && document.continuation === undefined) {
      kept.push(document);
      continue;
    }
    const plain = { ...document };
    delete plain.items;
    delete plain.continuation;
    kept.push(plain);
  }
  return { documents: kept, withheld };
}

/**
 * `externalIds` without the later parts withheld from `sourceId`: a gateway
 * that never received them is told neither that they are present nor that
 * they are gone. `undefined` stays `undefined`.
 */
export function withoutWithheldParts(
  externalIds: string[] | undefined,
  withheld: ReadonlySet<string>,
): string[] | undefined {
  if (externalIds === undefined || withheld.size === 0) return externalIds;
  return externalIds.filter((id) => !withheld.has(id));
}
