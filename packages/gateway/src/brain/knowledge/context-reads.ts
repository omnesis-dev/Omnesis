// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { resolveSelfMemory } from "../self-memory.js";
import { PreemptBuffer, PreemptToken } from "../../scheduler/preempt.js";
import { captureOwnerOrientation } from "./owner-orientation.js";
import { ownerLifeOverview } from "./orientation-root.js";
import { namedPagesNote, renderKnowledgePageDirectory } from "./page-directory.js";
import { relatedOriginals, type LinkedOriginal, type RecallFocus } from "./related-originals.js";
import { renderKnowledgeRootContext } from "./root-context.js";
import type { OwnerOrientationSnapshot, OwnerOrientationRequest } from "./orientation-types.js";
import type { ReadPort } from "../../scheduler/read-port.js";
import type { ProfileContext } from "../profile-selection.js";
import type Database from "better-sqlite3";

type ProfileBudget = Required<ProfileContext>["budget"];
type LiveProfile = string | { text: string; validFrom?: number; validUntil?: number };

class ReadCanceled extends Error {}

// A signal may arrive in the queue, inside a transaction or after the
// worker has posted the result. Unwind the whole optional read on cancel.
function whileActive<T>(
  cancellation: SharedArrayBuffer,
  empty: T,
  read: (check: () => void) => T,
): T {
  const canceled = new PreemptToken(cancellation);
  if (canceled.requested()) return empty;
  try {
    const result = read(() => {
      if (canceled.requested()) throw new ReadCanceled();
    });
    return canceled.requested() ? empty : result;
  } catch (error) {
    if (error instanceof ReadCanceled) return empty;
    throw error;
  }
}

/**
 * Prompt and retrieval reads that need source or evidence checks. Run the
 * eligibility queries and ranking on the gateway's read worker.
 */
export const KNOWLEDGE_CONTEXT_READS = {
  knowledgeRootContext(
    db: Database.Database,
    maxChars = 8000,
    ownerNow?: number,
    excludedSources: readonly string[] = [],
  ) {
    return ownerNow === undefined
      ? renderKnowledgeRootContext(db, maxChars)
      : db.transaction(
          () =>
            ownerLifeOverview(db, ownerNow, maxChars, () => {}, undefined, "", { excludedSources })
              .text,
        )();
  },
  knowledgePageDirectory: renderKnowledgePageDirectory,
  knowledgePageNote(
    db: Database.Database,
    message: string,
    suggest: boolean,
    cancellation: SharedArrayBuffer,
  ) {
    return whileActive(cancellation, "", (check) => namedPagesNote(db, message, suggest, check));
  },
  knowledgeRelatedOriginals(
    db: Database.Database,
    ids: string[],
    focus: RecallFocus | undefined,
    cancellation: SharedArrayBuffer,
  ) {
    return whileActive<LinkedOriginal[]>(cancellation, [], (check) =>
      relatedOriginals(db, ids, focus, check),
    );
  },
  knowledgeOwnerOrientation(
    db: Database.Database,
    request: OwnerOrientationRequest,
    cancellation: SharedArrayBuffer,
  ) {
    return whileActive<string | OwnerOrientationSnapshot>(cancellation, "", (check) => {
      const { text, directoryRefs, excerpts } = captureOwnerOrientation(db, request, check);
      return { content: excerpts ?? text, directoryRefs };
    });
  },
  knowledgeOwnerProfile(
    db: Database.Database,
    query: string,
    budget: ProfileBudget,
    cancellation: SharedArrayBuffer,
    now?: number,
  ) {
    return whileActive<LiveProfile>(cancellation, "", () =>
      db.transaction(() => {
        const { selfMemory, annotationIds } = resolveSelfMemory(db, true, undefined, {
          query,
          budget,
          now,
        });
        if (!selfMemory || !annotationIds.length) return "";
        // Validity follows the selected annotations. A sibling which did
        // not fit the budget cannot expire an otherwise usable profile.
        const bounds = db
          .prepare<[string], { start: number | null; end: number | null }>(
            `
        SELECT max(c.valid_from) start, min(c.valid_until) end
        FROM json_each(?) a CROSS JOIN knowledge_claims c WHERE c.node_id=a.value
      `,
          )
          .get(JSON.stringify(annotationIds));
        if (!bounds || (bounds.start === null && bounds.end === null)) return selfMemory;
        return {
          text: selfMemory,
          ...(bounds.start === null ? {} : { validFrom: bounds.start }),
          ...(bounds.end === null ? {} : { validUntil: bounds.end }),
        };
      })(),
    );
  },
};
export type KnowledgeContextReads = ReadPort<typeof KNOWLEDGE_CONTEXT_READS>;

// One flag per request. Never reset or reuse it: a queued invocation
// can start after a later turn has already requested fresh context.
async function optionalRead<T>(
  signal: AbortSignal,
  empty: T,
  read: (cancellation: SharedArrayBuffer) => Promise<T>,
): Promise<T> {
  if (signal.aborted) return empty;
  const cancellation = new PreemptBuffer();
  const cancel = () => cancellation.requestYield();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const value = await read(cancellation.share());
    return signal.aborted ? empty : value;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

/** Never use this unscoped reader for a grant or a background agent. */
export function readOwnerProfile(
  reads: KnowledgeContextReads,
  query: string,
  budget: ProfileBudget,
  signal: AbortSignal,
  now?: number,
): Promise<LiveProfile> {
  return optionalRead<LiveProfile>(signal, "", (flag) =>
    reads.knowledgeOwnerProfile(query, budget, flag, now),
  );
}

/** Owner-only dynamic tail, never part of shared prompts or history. */
export function readOwnerOrientation(
  reads: KnowledgeContextReads,
  request: OwnerOrientationRequest,
  signal: AbortSignal,
): Promise<string | OwnerOrientationSnapshot> {
  return optionalRead(signal, "", (flag) => reads.knowledgeOwnerOrientation(request, flag));
}

export function readPageNote(
  reads: KnowledgeContextReads,
  message: string,
  suggest: boolean,
  signal: AbortSignal,
): Promise<string> {
  return optionalRead(signal, "", (flag) => reads.knowledgePageNote(message, suggest, flag));
}

export function readRelatedOriginals(
  reads: KnowledgeContextReads,
  ids: string[],
  focus: RecallFocus | undefined,
  signal: AbortSignal,
): Promise<LinkedOriginal[]> {
  return optionalRead(signal, [], (flag) => reads.knowledgeRelatedOriginals(ids, focus, flag));
}
