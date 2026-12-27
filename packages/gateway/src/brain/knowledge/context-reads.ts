// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { resolveSelfMemory } from "../self-memory.js";
import { PreemptBuffer, PreemptToken } from "../../scheduler/preempt.js";
import { namedPagesNote, renderKnowledgePageDirectory } from "./page-directory.js";
import { relatedOriginals } from "./related-originals.js";
import { renderKnowledgeRootContext } from "./root-context.js";
import type { ReadPort } from "../../scheduler/read-port.js";
import type { ProfileContext } from "../profile-selection.js";
import type Database from "better-sqlite3";

type ProfileBudget = Required<ProfileContext>["budget"];

function ownerProfile(
  db: Database.Database,
  query: string,
  budget: ProfileBudget,
  cancellation: SharedArrayBuffer,
): string {
  // A queued read may already have lost its turn. An in-flight SQLite
  // statement can finish, but its result must not outlive the request.
  const canceled = new PreemptToken(cancellation);
  if (canceled.requested()) return "";
  const { selfMemory } = resolveSelfMemory(db, true, undefined, { query, budget });
  return canceled.requested() ? "" : selfMemory;
}

/**
 * Prompt and retrieval reads that need source or evidence checks. Run the
 * eligibility queries and ranking on the gateway's read worker.
 */
export const KNOWLEDGE_CONTEXT_READS = {
  knowledgeRootContext: renderKnowledgeRootContext,
  knowledgePageDirectory: renderKnowledgePageDirectory,
  knowledgePageNote: namedPagesNote,
  knowledgeRelatedOriginals: relatedOriginals,
  knowledgeOwnerProfile: ownerProfile,
};
export type KnowledgeContextReads = ReadPort<typeof KNOWLEDGE_CONTEXT_READS>;

/** Never use this unscoped reader for a grant or a background agent. */
export async function readOwnerProfile(
  reads: KnowledgeContextReads,
  query: string,
  budget: ProfileBudget,
  signal: AbortSignal,
): Promise<string> {
  if (signal.aborted) return "";
  const cancellation = new PreemptBuffer();
  const cancel = () => cancellation.requestYield();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const profile = await reads.knowledgeOwnerProfile(query, budget, cancellation.share());
    return signal.aborted ? "" : profile;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
