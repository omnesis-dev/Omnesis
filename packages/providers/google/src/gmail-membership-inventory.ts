// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import type { SyncOptions, SyncResult } from "@omnesis/source-sdk";
import { googleApiStatus, mapGoogleApiError } from "./api-error.js";
import { GoogleMembershipPaused, type GoogleMembershipBudget } from "./google-membership-budget.js";
import type { GmailSyncCursor } from "./gmail-sync-state.js";

const DAY = 86_400_000;
const MAX_TOKEN_LENGTH = 4096;
const MAX_BRIDGE_ITEMS = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface GmailMembershipCursor {
  id: string;
  sequence: number;
  phase: "messages" | "drafts" | "bridge";
  historyId: string;
  pageToken?: string;
  draftRefresh?: true;
  /** Distinguishes deliberate fresh draft passes inside one bridged inventory. */
  draftPass?: number;
  /** Bounded recent pagination fingerprints; never accumulated membership. */
  tokenHashes?: string[];
}

interface Listing {
  ids: string[];
  nextPageToken?: string;
}
export interface GmailMembershipApi {
  /** Stable draft anchors survive a disappearing or relabelled raw message revision. */
  isActiveDraftIdentity?(id: string): boolean;
  pinHistory(): Promise<string>;
  listMessages(pageToken?: string): Promise<Listing>;
  listDrafts(pageToken?: string): Promise<Listing>;
  listHistory(
    historyId: string,
    pageToken?: string,
  ): Promise<{
    changedIds: string[];
    historyId: string;
    nextPageToken?: string;
  }>;
  /** Minimal metadata only; null is a fresh upstream 404. */
  messageLabels(id: string): Promise<string[] | null>;
}

export class GmailDraftAdmissionIncomplete extends Error {}
class IncompleteInventory extends Error {}
function token(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_TOKEN_LENGTH;
}
function validCursor(value: unknown): value is GmailMembershipCursor {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c.id === "string" &&
    UUID.test(c.id) &&
    typeof c.sequence === "number" &&
    Number.isSafeInteger(c.sequence) &&
    c.sequence >= 0 &&
    (c.phase === "messages" || c.phase === "drafts" || c.phase === "bridge") &&
    token(c.historyId) &&
    (c.pageToken === undefined || token(c.pageToken)) &&
    (c.draftRefresh === undefined || c.draftRefresh === true) &&
    (c.draftPass === undefined ||
      (typeof c.draftPass === "number" && Number.isSafeInteger(c.draftPass) && c.draftPass >= 0)) &&
    (c.tokenHashes === undefined ||
      (Array.isArray(c.tokenHashes) &&
        c.tokenHashes.length <= 16 &&
        c.tokenHashes.every((hash) => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash))))
  );
}
function validateListing(page: Listing) {
  if (!Array.isArray(page.ids) || page.ids.length > 500 || page.ids.some((id) => !token(id))) {
    throw new IncompleteInventory("Malformed or oversized membership page");
  }
  if (page.nextPageToken !== undefined && !token(page.nextPageToken)) {
    throw new IncompleteInventory("Malformed membership pagination token");
  }
}
function continued(state: GmailMembershipCursor, nextPageToken: string | undefined) {
  if (!nextPageToken) return { ...state, pageToken: undefined, tokenHashes: undefined };
  const hash = createHash("sha256").update(nextPageToken).digest("hex");
  if (nextPageToken === state.pageToken || state.tokenHashes?.includes(hash)) {
    throw new IncompleteInventory("Membership pagination did not advance");
  }
  return {
    ...state,
    pageToken: nextPageToken,
    tokenHashes: [...(state.tokenHashes ?? []), hash].slice(-16),
  };
}

/**
 * Metadata enumeration has its own bounded checkpoint beside content backfill.
 * Draft IDs are enumerated separately: a draft's message ID changes on edit,
 * while the source retains each draft's established external identity.
 */
export async function appendGmailMembership(
  previous: GmailSyncCursor,
  result: SyncResult,
  options: SyncOptions | undefined,
  api: GmailMembershipApi,
  now: number,
  budget?: GoogleMembershipBudget,
): Promise<SyncResult> {
  const remaining = () => (budget ? budget.deadline - budget.now() : Infinity);
  const pause = () => budget !== undefined && remaining() <= budget.pauseReserveMs;
  const context = options?.membershipInventory;
  const held = validCursor(previous.membership) ? previous.membership : undefined;
  const checkedAt =
    typeof previous.membershipCheckedAt === "string"
      ? Date.parse(previous.membershipCheckedAt)
      : NaN;
  const retryAt = typeof previous.membershipRetryAt === "number" ? previous.membershipRetryAt : 0;
  const base = {
    ...result.cursor,
    membership: held,
    membershipCompletedId:
      typeof previous.membershipCompletedId === "string" &&
      UUID.test(previous.membershipCompletedId)
        ? previous.membershipCompletedId
        : undefined,
    membershipCheckedAt: Number.isFinite(checkedAt) ? previous.membershipCheckedAt : undefined,
    membershipRetryAt: retryAt || undefined,
    membershipRetrySetAt: previous.membershipRetrySetAt,
    membershipFailures: previous.membershipFailures,
  };
  const retrySetAt =
    typeof previous.membershipRetrySetAt === "number" ? previous.membershipRetrySetAt : undefined;
  if (!context || (retryAt > now && retrySetAt !== undefined && now >= retrySetAt))
    return { ...result, hasMore: pause() ? false : result.hasMore, cursor: base };
  if (
    !held &&
    context.current?.sealed &&
    context.current.id === base.membershipCompletedId &&
    Number.isFinite(checkedAt) &&
    now >= checkedAt &&
    now - checkedAt < DAY
  ) {
    return { ...result, hasMore: pause() ? false : result.hasMore, cursor: base };
  }
  options?.signal?.throwIfAborted();
  if (budget && remaining() <= budget.commitReserveMs)
    return { ...result, hasMore: false, cursor: base };
  let state =
    held &&
    context.current?.id === held.id &&
    context.current.nextSequence === held.sequence &&
    !context.current.sealed
      ? { ...held }
      : undefined;
  try {
    if (!state) {
      const historyId = await api.pinHistory();
      if (!token(historyId)) throw new IncompleteInventory("Missing membership history anchor");
      state = { id: randomUUID(), sequence: 0, phase: "messages", historyId };
    }
    options?.signal?.throwIfAborted();
    if (budget && remaining() <= budget.commitReserveMs)
      return { ...result, hasMore: false, cursor: base };
    const additions: string[] = [];
    const removals: string[] = [];
    let next = state;
    let seal = false;
    let paginatedBridge = false;
    if (state.phase === "messages" || state.phase === "drafts") {
      const page =
        state.phase === "messages"
          ? await api.listMessages(state.pageToken)
          : await api.listDrafts(state.pageToken);
      validateListing(page);
      additions.push(...page.ids);
      next = continued(state, page.nextPageToken);
      if (!page.nextPageToken) {
        next.phase = state.phase === "messages" ? "drafts" : "bridge";
      }
    } else {
      const page = await api.listHistory(state.historyId, state.pageToken);
      paginatedBridge = page.nextPageToken !== undefined;
      if (
        !token(page.historyId) ||
        !Array.isArray(page.changedIds) ||
        page.changedIds.length > MAX_BRIDGE_ITEMS ||
        page.changedIds.some((id) => !token(id))
      )
        throw new IncompleteInventory("Incomplete membership change bridge");
      if (page.nextPageToken !== undefined && !token(page.nextPageToken))
        throw new IncompleteInventory("Malformed membership history pagination");
      next = continued(state, page.nextPageToken);
      for (const id of new Set(page.changedIds)) {
        options?.signal?.throwIfAborted();
        const labels = await api.messageLabels(id);
        const keepAnchor = api.isActiveDraftIdentity?.(id) === true;
        if (labels === null) {
          if (keepAnchor) additions.push(id);
          else removals.push(id);
          // A deleted message may have been a draft replacement. Re-read the
          // raw draft listing before asserting complete canonical membership.
          next.draftRefresh = true;
        } else if (labels.includes("SPAM") || labels.includes("TRASH")) {
          if (keepAnchor) additions.push(id);
          else removals.push(id);
        } else if (labels.includes("DRAFT")) {
          if (keepAnchor) additions.push(id);
          else removals.push(id);
          next.draftRefresh = true;
        } else {
          additions.push(id);
        }
      }
      if (!page.nextPageToken) {
        next.historyId = page.historyId;
        if (next.draftRefresh) {
          // Unioning a fresh draft pass retains uncertain positives safely;
          // a subsequent fresh inventory settles discarded draft containers.
          next = {
            ...next,
            phase: "drafts",
            draftRefresh: undefined,
            draftPass: (state.draftPass ?? 0) + 1,
          };
        } else if (!result.hasMore) {
          seal = true;
        }
      }
    }
    options?.signal?.throwIfAborted();
    const inventoryPage = {
      id: state.id,
      generation: context.generation,
      sequence: state.sequence,
      checkpoint:
        state.phase !== "bridge" || paginatedBridge || seal
          ? createHash("sha256")
              .update(
                JSON.stringify([
                  "gmail-membership",
                  state.phase,
                  state.historyId,
                  state.pageToken ?? null,
                  state.draftPass ?? 0,
                ]),
              )
              .digest("hex")
          : undefined,
      additions,
      removals,
      ...(seal ? { seal: true as const } : {}),
    };
    return {
      ...result,
      inventoryPage,
      hasMore: !pause() && (result.hasMore || !seal),
      ...(seal ? { issues: result.issues ?? [] } : {}),
      cursor: {
        ...base,
        membership: seal ? undefined : { ...next, sequence: state.sequence + 1 },
        membershipCheckedAt: seal ? new Date(now).toISOString() : base.membershipCheckedAt,
        membershipCompletedId: seal ? state.id : base.membershipCompletedId,
        membershipRetryAt: undefined,
        membershipRetrySetAt: undefined,
        membershipFailures: undefined,
      },
    };
  } catch (error) {
    options?.signal?.throwIfAborted();
    if (
      error instanceof GoogleMembershipPaused ||
      (budget && remaining() <= budget.commitReserveMs)
    )
      return { ...result, hasMore: false, cursor: base };
    const priorFailures =
      Number.isSafeInteger(previous.membershipFailures) && previous.membershipFailures! >= 0
        ? previous.membershipFailures!
        : 0;
    const failures = Math.min(6, priorFailures + 1);
    const invalidated =
      error instanceof IncompleteInventory ||
      googleApiStatus(error) === 400 ||
      googleApiStatus(error) === 404;
    return {
      ...result,
      hasMore: pause() ? false : result.hasMore,
      cursor: {
        ...base,
        membership: invalidated ? undefined : held,
        membershipRetryAt:
          now +
          Math.max(
            Math.min(3_600_000, 300_000 * 2 ** (failures - 1)),
            mapGoogleApiError(error).retryAfterMs ?? 0,
          ),
        membershipRetrySetAt: now,
        membershipFailures: failures,
      },
      issues: [
        ...(result.issues ?? []),
        {
          code: "snapshot-withheld",
          scope: "partition",
          kind: "unknown",
          count: 1,
          subject: "Deletion detection",
          message:
            error instanceof GmailDraftAdmissionIncomplete
              ? "Draft representation is not confirmed. Existing copies are retained; deletion confirmation waits for known stable identities and admitted replacement versions."
              : "Complete Gmail membership could not be read. New and changed mail continues syncing; deletion confirmation will retry separately.",
        },
      ],
    };
  }
}
