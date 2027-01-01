// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Keeping an erased observation out of the Morning brief conversation.
 *
 * Erasing an observation outright (with the loop it was attached to, say)
 * leaves no outcome record, but a brief already sent may have quoted it. Each
 * pass finds those briefs and replaces their text with a notice, then forgets
 * their items so the brief is redacted once. A source deletion never erases
 * an observation, so it never redacts a brief.
 */

import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  listTaintedMorningBriefs,
  taintedMorningDeliveries,
} from "../storage/morning-brief-items.js";
import type { Logger } from "@omnesis/core";
import type { WriteGate } from "../../write-gate.js";
import type { MorningDelivery } from "../storage/morning-delivery.js";
import type Database from "better-sqlite3";

export interface MorningBriefRedactionDeps {
  db: Database.Database;
  writeGate: Pick<WriteGate, "clearMorningBriefMessageItems" | "markMorningBriefSent">;
  /** The conversation side; null while the agent service is not running. */
  getConversations: () => {
    redactMorningBrief(conversationId: string, messageId: string): Promise<boolean>;
  } | null;
  log: Logger;
}

/** Redact every tainted brief; returns how many were handled. */
export async function redactTaintedMorningBriefs(deps: MorningBriefRedactionDeps): Promise<number> {
  const conversations = deps.getConversations();
  if (!conversations) return 0;
  let handled = 0;
  const redact = async (
    brief:
      | Pick<MorningDelivery, "conversationId" | "messageId">
      | (MorningDelivery & { preparedAt: number }),
  ) => {
    try {
      const found = await conversations.redactMorningBrief(brief.conversationId, brief.messageId);
      if ("preparedAt" in brief) {
        // The receipt alone cannot prove publication. A successful edit of
        // that exact message can, even if the Brain never runs another digest.
        if (!found) return;
        const { preparedAt, ...delivery } = brief;
        await deps.writeGate.markMorningBriefSent({ ...delivery, published: true }, preparedAt);
      }
      // A recorded send no longer in the thread has nothing left to redact.
      await deps.writeGate.clearMorningBriefMessageItems(brief.messageId);
      handled += 1;
    } catch (err) {
      // A busy conversation or a failed write leaves work for the next pass.
      deps.log.warn(
        `could not redact brief ${brief.messageId} yet: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };
  let afterDay = "";
  for (;;) {
    const { briefs, nextDay } = listTaintedMorningBriefs(deps.db, afterDay);
    for (const brief of briefs) await redact(brief);
    if (nextDay === null) break;
    afterDay = nextDay;
    await yieldToEventLoop();
  }
  for (const delivery of taintedMorningDeliveries(deps.db)) await redact(delivery);
  return handled;
}
