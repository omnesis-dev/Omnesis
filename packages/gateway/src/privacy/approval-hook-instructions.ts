// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  readWatchInstructionsHookSnapshot,
  type WatchInstructionsHookSnapshot,
} from "../subscriptions/watch-instructions.js";
import {
  ApprovalHookError,
  type ApprovalHookAdapter,
  type ApprovalHookPending,
} from "./approval-hook.js";
import { approvalHookReview } from "./approval-hook-review.js";
import type { Db } from "../data/types.js";
import type { WriteGate } from "../write-gate.js";

/** Existing Watch instruction proposals share the app's canonical change id and resolver. */
export function createWatchInstructionsApprovalHookAdapter(deps: {
  db: Db;
  writeGate: Pick<WriteGate, "decideWatchInstructionsChange">;
  isWatchesEnabled: () => boolean;
  now?: () => number;
}): ApprovalHookAdapter {
  const now = deps.now ?? Date.now;
  const present = (snapshot: WatchInstructionsHookSnapshot): ApprovalHookPending => {
    const expiries = [snapshot.record.expiresAt, snapshot.requester.grantExpiresAt].filter(
      (value): value is number => value !== null,
    );
    const { compiledPlanJson, ...record } = snapshot.record;
    const disclosure = {
      ...snapshot,
      record: {
        ...record,
        compiledPlanDigest: createHash("sha256").update(compiledPlanJson, "utf8").digest("hex"),
      },
    };
    return {
      kind: "watch-instructions",
      id: snapshot.proposed.id,
      status: "pending",
      expiresAt: expiries.length ? Math.min(...expiries) : null,
      disclosure,
      guard: snapshot,
      review: approvalHookReview(
        "Review proposed instructions",
        `${snapshot.requester.principalName} (${snapshot.requester.grantName}) asks to change what its Watch tells the agent to do when it fires.\nPurpose: ${snapshot.record.workflowPurpose}\nWatch condition: ${snapshot.record.conditionJson}\nCurrent instructions: ${snapshot.current.instructions ?? "(none)"}\nCurrent conversation preference: ${snapshot.current.prefer ?? "(none)"}\nProposed instructions: ${snapshot.proposed.instructions ?? "(none)"}\nProposed conversation preference: ${snapshot.proposed.prefer ?? "(none)"}\nApprove replaces the current instructions and conversation preference with the proposed values. Deny keeps the current values. The complete current version, proposal, condition, requester and scope follow.`,
        disclosure,
      ),
    };
  };
  // The change id has no independent index. Read fixed primary-key ranges so
  // retained instructions for spent watches cannot hold the event loop.
  async function* rows() {
    let after = "";
    while (deps.isWatchesEnabled()) {
      const chunk = deps.db
        .prepare<[string, number], { watch_id: string; change_id: string | null }>(
          "SELECT watch_id, change_id FROM watch_instructions WHERE watch_id > ? ORDER BY watch_id LIMIT ?",
        )
        .all(after, 64);
      if (!chunk.length) return;
      for (const row of chunk) yield row;
      after = chunk.at(-1)!.watch_id;
      if (chunk.length < 64) return;
      await yieldToEventLoop();
    }
  }
  const read = (watchId: string): ApprovalHookPending | null =>
    deps.db.transaction(() => {
      const snapshot = readWatchInstructionsHookSnapshot(deps.db, watchId, now());
      return snapshot ? present(snapshot) : null;
    })();
  return {
    kind: "watch-instructions",
    forWatch(watchId) {
      return deps.isWatchesEnabled() ? read(watchId) : null;
    },
    async list() {
      const result: ApprovalHookPending[] = [];
      for await (const row of rows()) {
        if (!deps.isWatchesEnabled()) return [];
        if (!row.change_id) continue;
        const pending = read(row.watch_id);
        if (pending) result.push(pending);
      }
      return result;
    },
    async get(id) {
      for await (const row of rows()) {
        if (!deps.isWatchesEnabled()) return null;
        if (row.change_id !== id) continue;
        const pending = read(row.watch_id);
        return pending?.id === id ? pending : null;
      }
      return null;
    },
    async resolve(id, decision, pending, authority) {
      if (!deps.isWatchesEnabled()) throw new ApprovalHookError(410, "Watches are disabled.");
      const snapshot = pending.guard as WatchInstructionsHookSnapshot | undefined;
      if (!snapshot || snapshot.proposed.id !== id)
        throw new ApprovalHookError(410, "Approval is unavailable.");
      const result = await deps.writeGate.decideWatchInstructionsChange({
        watchId: snapshot.watchId,
        changeId: id,
        decision: decision === "approve" ? "approve" : "keep",
        actorTokenId: null,
        hookSnapshot: snapshot,
        authority,
        now: now(),
      });
      if (result.outcome === "none") {
        throw new ApprovalHookError(410, "The instructions change is unavailable or has changed.");
      }
    },
  };
}
