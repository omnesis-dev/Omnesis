// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  getWatchHook,
  isAskConnection,
  watchHookApprovalDestination,
  watchHookConnectionName,
  watchesWithTaskAwaitingOwner,
} from "../mcp/events/watch-hook.js";
import { latestWatchLabel } from "../mcp/events/lifecycle.js";
import {
  ApprovalHookError,
  type ApprovalHookAdapter,
  type ApprovalHookPending,
} from "./approval-hook.js";
import { approvalHookReview } from "./approval-hook-review.js";
import { declinedTaskReason } from "./approval-authority.js";
import type { Db } from "../data/types.js";
import type { WriteGate } from "../write-gate.js";

interface WatchTaskGuard {
  watchId: string;
  hookId: string;
  askGrantId: string;
}

/**
 * A Claude task an agent supplied with its watch, waiting for the owner as it
 * does on the watch's page: approving confirms it with the connection the
 * agent named as the one allowed to ask, declining removes it.
 */
export function createWatchTaskApprovalHookAdapter(deps: {
  db: Db;
  writeGate: Pick<WriteGate, "confirmWatchHook" | "removeWatchHook">;
  isWatchesEnabled: () => boolean;
  now?: () => number;
}): ApprovalHookAdapter {
  const now = deps.now ?? Date.now;
  const read = (watchId: string): ApprovalHookPending | null =>
    deps.db.transaction((): ApprovalHookPending | null => {
      const at = now();
      const hook = getWatchHook(deps.db, watchId, at);
      const destination = watchHookApprovalDestination(deps.db, watchId, at);
      if (!hook?.awaitingOwner || !destination?.askGrantId) return null;
      const guard: WatchTaskGuard = {
        watchId,
        hookId: hook.id,
        askGrantId: destination.askGrantId,
      };
      const requester = watchHookConnectionName(deps.db, watchId, at) ?? "An agent connection";
      const watch = latestWatchLabel(deps.db, watchId) ?? "(unnamed watch)";
      const asker = destination.askConnectionName ?? "a connection that is no longer connected";
      const disclosure = {
        watchId,
        watch,
        requester,
        task: { kind: "claude_task", triggerId: destination.triggerId },
        askConnection: { grantId: destination.askGrantId, name: destination.askConnectionName },
      };
      return {
        kind: "watch-task",
        id: hook.id,
        status: "pending",
        expiresAt: null,
        disclosure,
        guard,
        review: approvalHookReview(
          "Confirm Claude task",
          [
            `Requester: ${requester}`,
            `Watch: ${watch}`,
            `The agent supplied a Claude task (trigger ${destination.triggerId}) to deliver this watch's firings to.`,
            `Decision: approve confirms the task, so the watch's firings are delivered to it and ${asker} may ask about them; deny removes the task, and the watch keeps running without it.`,
          ].join("\n\n"),
          disclosure,
        ),
      };
    })();
  return {
    kind: "watch-task",
    forWatch(watchId) {
      return deps.isWatchesEnabled() ? read(watchId) : null;
    },
    async list() {
      if (!deps.isWatchesEnabled()) return [];
      const result: ApprovalHookPending[] = [];
      let scanned = 0;
      for (const watchId of watchesWithTaskAwaitingOwner(deps.db)) {
        const pending = read(watchId);
        if (pending) result.push(pending);
        if (++scanned % 32 === 0) await yieldToEventLoop();
      }
      return result;
    },
    get(id) {
      if (!deps.isWatchesEnabled()) return null;
      const watchId = deps.db
        .prepare<[string], { watch_id: string | null }>(
          "SELECT watch_id FROM mcp_event_subscriptions WHERE id = ? AND terminated_at IS NULL",
        )
        .get(id)?.watch_id;
      if (!watchId) return null;
      const pending = read(watchId);
      return pending?.id === id ? pending : null;
    },
    async resolve(id, decision, pending, authority) {
      if (!deps.isWatchesEnabled()) throw new ApprovalHookError(410, "Watches are disabled.");
      const guard = pending.guard as WatchTaskGuard | undefined;
      if (!guard || guard.hookId !== id)
        throw new ApprovalHookError(410, "Approval is unavailable.");
      if (decision === "approve") {
        if (!isAskConnection(deps.db, guard.askGrantId, now()))
          throw new ApprovalHookError(410, "The connection allowed to ask is no longer connected.");
        const confirmed = await deps.writeGate.confirmWatchHook({
          watchId: guard.watchId,
          askGrantId: guard.askGrantId,
          hookId: guard.hookId,
          actorTokenId: null,
          authority,
          now: now(),
        });
        if (!confirmed) throw new ApprovalHookError(410, "The Claude task is no longer waiting.");
        return;
      }
      const removed = await deps.writeGate.removeWatchHook({
        watchId: guard.watchId,
        reason: declinedTaskReason(authority),
        awaitingHookId: guard.hookId,
        actorTokenId: null,
        authority,
        now: now(),
      });
      if (!removed) throw new ApprovalHookError(410, "The Claude task is no longer waiting.");
    },
  };
}
