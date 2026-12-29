// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, type Logger } from "@omnesis/core";
import { privacyExternalAgentIdentities } from "../privacy/presentation.js";
import { getSubscriptionCompiledPlan, subscriptionOwnerIdForGrant } from "./store-queries.js";
import { isWatchV2Plan, watchV2FiringSeq } from "./watch-v2-plan.js";
import type { FiringFollowUp, FiringFollowUpReason } from "./store-firing-delivery.js";
import type { NotificationPublisher } from "../push/broadcast.js";
import type { Db } from "../data/types.js";

/**
 * Tells the owner about watch firings no agent handled: one that had no
 * route, one Omnesis gave up delivering, one that waited 10 minutes on a
 * push stream whose app was away, and one sent to an agent that did not ask
 * about it within half an hour. A firing an app collects by polling is never
 * among them, and an app that stopped polling is told about once, by name,
 * instead of at each of its firings. Each firing is taken off the worklist before its
 * notification is sent, so the owner hears about it at most once, and is
 * recorded as told only once the notification went out.
 *
 * The banner says only that a watch needs a look, or which connection stopped
 * checking, never what a watch saw: a notification can show on a locked
 * screen. A tap opens the firing.
 */

export interface FiringFollowUpDeps {
  db: Db;
  writer: {
    claimFiringFollowUps(input: {
      now: number;
      limit: number;
      streamClosedMs?: number;
    }): Promise<FiringFollowUp[]>;
    recordFiringOwnerTold(input: {
      firingId: string;
      reason: FiringFollowUpReason;
      now: number;
    }): Promise<void>;
  };
  publisher: NotificationPublisher;
  isEnabled(): boolean;
  /**
   * How long a firing waits on a closed push stream before the owner is
   * told; the store's default unless a test names less.
   */
  streamClosedMs?: number;
  log?: Logger;
  now?(): number;
}

const BATCH = 20;

const COPY: Record<
  Exclude<FiringFollowUpReason, "polling_stopped">,
  { title: string; body: string }
> = {
  no_route: {
    title: "A watch fired with nowhere to go",
    body: "No agent receives this watch. Open it to see what happened.",
  },
  gave_up: {
    title: "A watch firing was not delivered",
    body: "Omnesis could not reach the agent that keeps this watch. Open it to see what happened.",
  },
  unhandled: {
    title: "No agent handled a watch firing",
    body: "Its agent has not asked about it in 30 minutes. Open it to see what happened.",
  },
  session_closed: {
    title: "A watch fired while its app was away",
    body: "The app that receives this watch has not been open for 10 minutes. Open it to see what happened.",
  },
};

/** The notification for a follow-up; one about an app that stopped polling names its connection. */
function copyFor(db: Db, followUp: FiringFollowUp): { title: string; body: string } {
  if (followUp.reason !== "polling_stopped") return COPY[followUp.reason];
  const owner = followUp.grantId ? subscriptionOwnerIdForGrant(followUp.grantId) : null;
  const identity = owner ? privacyExternalAgentIdentities(db, [owner]).get(owner) : undefined;
  const name = identity?.displayName ?? "An app";
  return {
    title: `${name} stopped checking its watches`,
    body: "One of its watches fired, and it has not checked for more than a day. Omnesis will not notify you again unless it resumes and stops again.",
  };
}

/**
 * Tell the owner that a watch an agent just created has nowhere to deliver its
 * firings. Content-free like the follow-ups; a tap opens the watch, where its
 * route and a test send are shown.
 */
export async function notifyWatchWithoutRoute(
  publisher: NotificationPublisher,
  watchId: string,
): Promise<void> {
  await publisher.publish(
    {
      kind: "watch",
      title: "A new watch has nowhere to go",
      body: "An agent created a watch that no agent receives yet. Open it to see its route.",
      data: { watchId },
      collapseId: `watch-route:${watchId}`,
    },
    undefined,
    { idempotencyKey: `watch-route:${watchId}` },
  );
}

/**
 * Tells the owner an agent asked to change what one of its watches does when
 * it fires. Names the watch only; the change is read and decided on the
 * watch's page, and the approved instructions keep serving until then. A
 * newer change of the same watch replaces the notice.
 */
export async function notifyWatchInstructionsChange(
  publisher: NotificationPublisher,
  change: { watchId: string; changeId: string },
): Promise<void> {
  const { watchId } = change;
  await publisher.publish(
    {
      kind: "watch",
      title: "An agent asks to change a watch's instructions",
      body: "It wants to change what it does when the watch fires. Open the watch to approve the change or keep the current instructions.",
      data: { watchId },
      collapseId: `watch-instructions:${watchId}`,
    },
    undefined,
    { idempotencyKey: `watch-instructions:${change.changeId}` },
  );
}

/**
 * Tells the owner a watch's own hook has failed for a whole day and is no
 * longer tried. Names the watch only; the firings wait for the owner to fix
 * the hook or remove it.
 */
export async function notifyWatchHookSuspended(
  publisher: NotificationPublisher,
  suspension: { watchId: string; hookId: string; at: number },
): Promise<void> {
  const { watchId } = suspension;
  await publisher.publish(
    {
      kind: "watch",
      title: "A watch's hook stopped answering",
      body: "Its address has failed for a day, so Omnesis stopped trying it. Open the watch to fix or remove the hook.",
      data: { watchId },
      collapseId: `watch-hook:${watchId}`,
    },
    undefined,
    { idempotencyKey: `watch-hook-suspended:${suspension.hookId}:${suspension.at}` },
  );
}

export class FiringFollowUpService {
  private readonly log: Logger;
  private readonly now: () => number;

  constructor(private readonly deps: FiringFollowUpDeps) {
    this.log = deps.log ?? createLogger("gateway").child("watch-follow-up");
    this.now = deps.now ?? Date.now;
  }

  /** One pass; returns how many owners' notifications it sent. */
  async runOnce(): Promise<{ claimed: number; notified: number }> {
    if (!this.deps.isEnabled()) return { claimed: 0, notified: 0 };
    const followUps = await this.deps.writer.claimFiringFollowUps({
      now: this.now(),
      limit: BATCH,
      ...(this.deps.streamClosedMs === undefined
        ? {}
        : { streamClosedMs: this.deps.streamClosedMs }),
    });
    let notified = 0;
    for (const followUp of followUps) {
      const plan = getSubscriptionCompiledPlan(
        this.deps.db,
        followUp.subscriptionId,
        followUp.revision,
      );
      if (!plan || !isWatchV2Plan(plan)) continue;
      const watchId = plan.predicate.watchId;
      const seq = watchV2FiringSeq(followUp.indexEventKey, watchId);
      if (seq === null) continue;
      const firingKey = `${watchId}:${seq}`;
      try {
        const copy = copyFor(this.deps.db, followUp);
        await this.deps.publisher.publish(
          {
            kind: "watch",
            title: copy.title,
            body: copy.body,
            data: { watchId, firingKey, firingId: followUp.indexEventKey },
            collapseId: `watch-follow-up:${followUp.firingId}`,
          },
          undefined,
          { idempotencyKey: `watch-follow-up:${followUp.firingId}` },
        );
        notified += 1;
        await this.deps.writer.recordFiringOwnerTold({
          firingId: followUp.firingId,
          reason: followUp.reason,
          now: this.now(),
        });
      } catch (error) {
        this.log.warn(
          `Could not tell the owner about firing ${followUp.firingId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (notified > 0) this.log.info(`Told the owner about ${notified} unhandled watch firing(s)`);
    return { claimed: followUps.length, notified };
  }
}
