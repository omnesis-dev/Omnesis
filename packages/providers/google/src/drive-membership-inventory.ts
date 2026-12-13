// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import { mapGoogleApiError, googleApiStatus } from "./api-error.js";
import type { SyncOptions, SyncResult } from "@omnesis/source-sdk";
import type { GoogleMembershipBudget } from "./google-membership-budget.js";
import type { DriveSyncCursor } from "./drive.js";

const DAY = 86_400_000;
const MAX_TOKEN_LENGTH = 4096;
const MAX_PAGE_ITEMS = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only pagination checkpoints live here; raw membership is staged on the gateway. */
export interface DriveMembershipCursor {
  id: string;
  sequence: number;
  phase: "files" | "bridge";
  changesToken: string;
  pageToken?: string;
  /** A bounded recent-token guard, independent of account size. */
  tokenHashes?: string[];
}

export interface DriveMembershipApi {
  pinChanges(): Promise<string | null | undefined>;
  listFiles(pageToken?: string): Promise<{
    ids: unknown;
    nextPageToken?: string | null;
    incompleteSearch?: boolean | null;
  }>;
  listChanges(pageToken: string): Promise<{
    changes: { id: unknown; present: boolean }[];
    nextPageToken?: string | null;
    newStartPageToken?: string | null;
  }>;
}

class IncompleteInventory extends Error {}
function token(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_TOKEN_LENGTH;
}
function validCursor(value: unknown): value is DriveMembershipCursor {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c.id === "string" &&
    UUID.test(c.id) &&
    typeof c.sequence === "number" &&
    Number.isSafeInteger(c.sequence) &&
    c.sequence >= 0 &&
    (c.phase === "files" || c.phase === "bridge") &&
    token(c.changesToken) &&
    (c.pageToken === undefined || token(c.pageToken)) &&
    (c.tokenHashes === undefined ||
      (Array.isArray(c.tokenHashes) &&
        c.tokenHashes.length <= 16 &&
        c.tokenHashes.every((hash) => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash))))
  );
}
function continued(state: DriveMembershipCursor, nextToken: string | null | undefined) {
  if (nextToken === undefined || nextToken === null) {
    return { ...state, pageToken: undefined, tokenHashes: undefined };
  }
  if (!token(nextToken)) throw new IncompleteInventory("Malformed membership pagination token");
  const hash = createHash("sha256").update(nextToken).digest("hex");
  if (nextToken === state.pageToken || state.tokenHashes?.includes(hash)) {
    throw new IncompleteInventory("Membership pagination did not advance");
  }
  return {
    ...state,
    pageToken: nextToken,
    tokenHashes: [...(state.tokenHashes ?? []), hash].slice(-16),
  };
}

/**
 * List raw IDs without downloading content or consuming the content feed's token.
 * A fresh changes bridge closes each listing before it can earn one observation.
 */
export async function appendDriveMembership(
  previous: DriveSyncCursor,
  result: SyncResult,
  options: SyncOptions | undefined,
  api: DriveMembershipApi,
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
  const retryAt =
    typeof previous.membershipRetryAt === "number" && Number.isFinite(previous.membershipRetryAt)
      ? previous.membershipRetryAt
      : 0;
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
    membershipRetrySetAt:
      typeof previous.membershipRetrySetAt === "number" &&
      Number.isFinite(previous.membershipRetrySetAt)
        ? previous.membershipRetrySetAt
        : undefined,
    membershipFailures: previous.membershipFailures,
  };
  if (
    !context ||
    (retryAt > now &&
      (base.membershipRetrySetAt === undefined
        ? retryAt - now <= DAY
        : now >= base.membershipRetrySetAt))
  ) {
    return { ...result, hasMore: pause() ? false : result.hasMore, cursor: base };
  }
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
      const changesToken = await api.pinChanges();
      options?.signal?.throwIfAborted();
      if (!token(changesToken)) throw new IncompleteInventory("Missing membership changes anchor");
      state = { id: randomUUID(), sequence: 0, phase: "files", changesToken };
    }
    // Pinning may consume the last request window. Commit ordinary content
    // without starting another request when only the durable-write reserve remains.
    if (budget && remaining() <= budget.commitReserveMs)
      return { ...result, hasMore: false, cursor: base };
    let next = state;
    let additions: string[] = [];
    let removals: string[] = [];
    let seal = false;
    // The gateway retains exact input fingerprints for this stage, so a
    // pagination cycle longer than the bounded cursor guard cannot seal.
    // Hash the actual request input, never its returned continuation token.
    const inputToken =
      state.phase === "files" ? (state.pageToken ?? null) : (state.pageToken ?? state.changesToken);
    let checkpoint: string | undefined = createHash("sha256")
      .update(JSON.stringify(["drive-membership", state.phase, state.changesToken, inputToken]))
      .digest("hex");
    if (state.phase === "files") {
      const page = await api.listFiles(state.pageToken);
      options?.signal?.throwIfAborted();
      if (
        page.incompleteSearch === true ||
        (page.incompleteSearch !== undefined && typeof page.incompleteSearch !== "boolean") ||
        !Array.isArray(page.ids) ||
        page.ids.length > MAX_PAGE_ITEMS ||
        !page.ids.every(token)
      ) {
        throw new IncompleteInventory("Incomplete or oversized membership listing");
      }
      additions = [...new Set(page.ids)];
      next = continued(state, page.nextPageToken);
      if (!page.nextPageToken) next.phase = "bridge";
    } else {
      const page = await api.listChanges(state.pageToken ?? state.changesToken);
      options?.signal?.throwIfAborted();
      if (page.nextPageToken && page.newStartPageToken) {
        throw new IncompleteInventory("Ambiguous membership changes pagination");
      }
      if (!Array.isArray(page.changes) || page.changes.length > MAX_PAGE_ITEMS) {
        throw new IncompleteInventory("Incomplete or oversized membership bridge");
      }
      const latest = new Map<string, boolean>();
      for (const change of page.changes) {
        if (!change || !token(change.id) || typeof change.present !== "boolean") {
          throw new IncompleteInventory("Malformed membership change");
        }
        latest.set(change.id, change.present);
      }
      additions = [...latest].filter(([, present]) => present).map(([id]) => id);
      removals = [...latest].filter(([, present]) => !present).map(([id]) => id);
      next = continued(state, page.nextPageToken);
      if (!page.nextPageToken) {
        if (!token(page.newStartPageToken)) {
          throw new IncompleteInventory("Missing terminal membership changes token");
        }
        next.changesToken = page.newStartPageToken;
        seal = !result.hasMore;
        // While content backfill continues, polling the same quiet terminal
        // change token again is legitimate; it earns no sealed observation.
        if (!seal && additions.length === 0 && removals.length === 0) checkpoint = undefined;
      }
    }
    return {
      ...result,
      inventoryPage: {
        id: state.id,
        generation: context.generation,
        sequence: state.sequence,
        ...(checkpoint === undefined ? {} : { checkpoint }),
        additions,
        removals,
        ...(seal ? { seal: true as const } : {}),
      },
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
    const failures = Math.min(
      6,
      (Number.isSafeInteger(previous.membershipFailures) && previous.membershipFailures! >= 0
        ? previous.membershipFailures!
        : 0) + 1,
    );
    const mapped = mapGoogleApiError(error);
    const delay = Math.max(
      Math.min(3_600_000, 300_000 * 2 ** (failures - 1)),
      mapped.retryAfterMs ?? 0,
    );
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
        membershipRetryAt: now + delay,
        membershipRetrySetAt: now,
        membershipFailures: failures,
      },
      issues: [
        ...(result.issues ?? []),
        {
          code: "snapshot-withheld",
          scope: "partition",
          kind: mapped.kind,
          count: 1,
          subject: "Deletion detection",
          message:
            "Complete Drive membership could not be read. New and changed files continue syncing; deletion confirmation will retry separately.",
        },
      ],
    };
  }
}
