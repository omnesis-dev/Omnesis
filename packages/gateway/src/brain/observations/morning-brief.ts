// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Sending the morning brief: the one message a day the Brain writes to the
 * user, appended to the standing "Morning brief" conversation.
 *
 * The morning run composes the text and calls `morning_brief_send`. The tool
 * appends the message through the conversation port, then records the send
 * and ships that morning's ranked observations in one writer transaction. A
 * day can be sent at most once.
 */

import { z } from "zod";
import { isKnowledgeEvidenceReadable } from "../knowledge/storage-source-fence.js";
import {
  pendingMorningDeliveries,
  morningRanking,
  type prepareMorningDelivery,
  type MorningDelivery,
} from "../storage/morning-delivery.js";
import { morningBriefSent, morningSelectionCurrent } from "../storage/morning-brief-items.js";
import type { ToolHandle } from "@omnesis/agent";
import type { Logger, ToolResult } from "@omnesis/core";
import type {
  markMorningBriefSent,
  MarkMorningBriefSentResult,
} from "../storage/morning-brief-items.js";
import type Database from "better-sqlite3";

export interface MorningBriefAppendInput {
  day: string;
  runId: string;
  text: string;
  /** Read at notification time so a queued message respects a push opt-out. */
  readonly notify: boolean;
  /** Called only for a fresh message, while holding the conversation gate. */
  prepare?: (ids: Pick<MorningDelivery, "conversationId" | "messageId">) => Promise<void>;
  /** Re-read calendar projections after staging and before an enabled push. */
  checkCalendar?: () => Promise<void>;
  /** Recheck after waiting for the conversation lock and loading its history. */
  assertCurrent?: () => void;
}

/** Appends the brief to the standing conversation; implemented by the agent service. */
export interface MorningBriefConversationPort {
  /** Assistant messages actually present in the transcript, keyed by day. */
  publishedMorningBriefs(conversationId: string): Promise<ReadonlyMap<string, string>>;
  appendMorningBrief(
    input: MorningBriefAppendInput,
  ): Promise<{ conversationId: string; messageId: string }>;
}

export interface MorningBriefSenderDeps {
  db: Database.Database;
  getPort: () => MorningBriefConversationPort | null;
  prepare: (input: Parameters<typeof prepareMorningDelivery>[1], now: number) => Promise<boolean>;
  markSent: (
    input: Parameters<typeof markMorningBriefSent>[1],
    now: number,
  ) => Promise<MarkMorningBriefSentResult>;
  /** Whether sending the brief also notifies the user's devices. */
  getPushEnabled: () => boolean;
  rankedObservationIds?: readonly string[];
  taskLinesCurrent?: () => boolean;
  /** Repeat the bounded horizon read before committing a composed message. */
  horizonCurrent?: () => Promise<boolean>;
  /** A reference must have been supplied to, or successfully read by, this run. */
  referencesCurrent?: (ids: readonly string[]) => boolean;
  /** The horizon and its scope must survive both conversation waits. */
  horizonOriginalsCurrent?: () => boolean;
  clock: () => number;
  log: Logger;
}

export type SendMorningBriefResult =
  | { sent: true; conversationId: string; messageId: string; shipped: string[] }
  | {
      sent: false;
      reason:
        | "already_sent"
        | "conversation_unavailable"
        | "invalid_references"
        | "stale_horizon"
        | "stale_brief";
    };

/** A crash after publication can leave no other morning inputs. Reconcile
 * the original message before re-ranking anything or spending a model turn. */
export async function recoverMorningDeliveries(
  db: Database.Database,
  port: MorningBriefConversationPort,
  mark: MorningBriefSenderDeps["markSent"],
) {
  const published = new Map<string, ReadonlyMap<string, string>>();
  for (const { preparedAt, ...delivery } of pendingMorningDeliveries(db)) {
    const { conversationId } = delivery;
    let messages = published.get(conversationId);
    if (!messages) {
      messages = await port.publishedMorningBriefs(conversationId);
      published.set(conversationId, messages);
    }
    if (messages.get(delivery.day) === delivery.messageId) {
      await mark({ ...delivery, published: true }, preparedAt);
    }
  }
}

export async function sendMorningBrief(
  deps: MorningBriefSenderDeps,
  input: {
    day: string;
    runId: string;
    text: string;
    omittedObservationIds?: readonly string[];
    referenceDocumentIds?: readonly string[];
  },
): Promise<SendMorningBriefResult> {
  if (morningBriefSent(deps.db, input.day)) return { sent: false, reason: "already_sent" };
  const port = deps.getPort();
  if (!port) return { sent: false, reason: "conversation_unavailable" };
  const pushEnabled = deps.getPushEnabled();
  if (deps.horizonCurrent && !(await deps.horizonCurrent()))
    return { sent: false, reason: "stale_horizon" };
  const rankedObservationIds = deps.rankedObservationIds ?? morningRanking(deps.db, input.day);
  const referenceDocumentIds = [...new Set(input.referenceDocumentIds ?? [])];
  const referencesCurrent = () =>
    deps.referencesCurrent?.(referenceDocumentIds) ??
    referenceDocumentIds.every((id) => isKnowledgeEvidenceReadable(deps.db, id));
  if (!referencesCurrent()) return { sent: false, reason: "invalid_references" };
  const stale = new Error("Morning brief inputs changed");
  const staleHorizon = new Error("Morning brief calendar changed");
  const assertCurrent = deps.db.transaction(() => {
    if (
      !morningSelectionCurrent(deps.db, input.day, rankedObservationIds, deps.clock()) ||
      deps.taskLinesCurrent?.() === false ||
      deps.horizonOriginalsCurrent?.() === false ||
      !referencesCurrent()
    )
      throw stale;
  });
  let appended;
  try {
    assertCurrent();
    appended = await port.appendMorningBrief({
      day: input.day,
      runId: input.runId,
      text: input.text,
      get notify() {
        return pushEnabled && deps.getPushEnabled();
      },
      async prepare(ids) {
        assertCurrent();
        if (
          !(await deps.prepare(
            {
              ...ids,
              rankedObservationIds,
              day: input.day,
              runId: input.runId,
              referenceDocumentIds,
              ...(input.omittedObservationIds?.length
                ? { omittedObservationIds: input.omittedObservationIds }
                : {}),
            },
            deps.clock(),
          ))
        )
          throw stale;
      },
      // A projection can change without a document revision while queued,
      // in the writer or during the asynchronous transcript write.
      ...(deps.horizonCurrent
        ? {
            async checkCalendar() {
              if (!(await deps.horizonCurrent!())) throw staleHorizon;
            },
          }
        : {}),
      assertCurrent,
    });
  } catch (error) {
    if (error === staleHorizon) return { sent: false, reason: "stale_horizon" };
    if (error === stale) return { sent: false, reason: "stale_brief" };
    throw error;
  }
  const { conversationId, messageId } = appended;
  const marked = await deps.markSent(
    {
      day: input.day,
      runId: input.runId,
      conversationId,
      messageId,
      published: true,
    },
    deps.clock(),
  );
  if (!marked.ok) {
    deps.log.warn(`morning brief for ${input.day} was already recorded as sent`);
    return { sent: false, reason: "already_sent" };
  }
  deps.log.info(
    `Morning brief for ${input.day} sent as ${messageId} (${marked.shippedObservationIds.length} observation(s))`,
  );
  return { sent: true, conversationId, messageId, shipped: marked.shippedObservationIds };
}

/** Longest morning brief the tool accepts; a brief that needs more is too long. */
export const MORNING_BRIEF_MAX_CHARS = 6000;

const schema = z
  .object({
    text: z
      .string()
      .trim()
      .min(1)
      .max(MORNING_BRIEF_MAX_CHARS)
      .describe("The complete morning brief message, in Markdown."),
    referenceDocumentIds: z
      .array(z.string().trim().min(1).max(512))
      .max(100)
      .optional()
      .describe(
        "Original documents actually used in the brief, including calendar events, emails, messages and files used outside ranked observations. Use document IDs from source-owned horizon lines or fetch_many reads. Do not list unused context. Observation citations are already attached automatically.",
      ),
    omittedObservationIds: z
      .array(z.string().min(1))
      .max(100)
      .optional()
      .describe(
        "Ranked observations deliberately left out because the user's profile states a preference against them.",
      ),
  })
  .strict();

/** The morning run's one write: send today's brief. */
export function buildMorningBriefSendTool(
  deps: MorningBriefSenderDeps,
  run: { day: string; runId: string },
): ToolHandle {
  return {
    name: "morning_brief_send",
    description:
      "Send today's morning brief to the user. Call exactly once, with the complete message. " +
      "It is appended to the user's Morning brief conversation and the listed observations " +
      "are marked as shown. Include referenceDocumentIds for every other document used in the message; these appear as sources without reaction controls.",
    schema,
    mutates: true,
    async invoke(rawArgs): Promise<ToolResult> {
      const parsed = schema.safeParse(rawArgs);
      if (!parsed.success)
        return {
          kind: "error",
          code: "invalid_args",
          message: parsed.error.issues[0]?.message ?? "invalid arguments",
        };
      const result = await sendMorningBrief(deps, {
        ...run,
        text: parsed.data.text,
        ...(parsed.data.referenceDocumentIds
          ? { referenceDocumentIds: parsed.data.referenceDocumentIds }
          : {}),
        ...(parsed.data.omittedObservationIds
          ? { omittedObservationIds: parsed.data.omittedObservationIds }
          : {}),
      });
      if (!result.sent)
        return {
          kind: "error",
          code: result.reason,
          message:
            result.reason === "stale_brief"
              ? "The items for this brief changed. Finish without sending so the run can retry with current information."
              : result.reason === "stale_horizon"
                ? "The calendar changed or could not be checked. Finish without sending, so the run can retry from a fresh selection."
                : result.reason === "invalid_references"
                  ? "A reference is unavailable or was not read by this run. Use original documents from the supplied source-owned horizon or successful fetch_many reads, and retry."
                  : result.reason === "already_sent"
                    ? "Today's morning brief has already been sent. Do not send another."
                    : "The conversation is unavailable right now; the run will retry.",
        };
      return {
        kind: "structured",
        resultType: "morning_brief.sent",
        data: { conversationId: result.conversationId, shippedObservations: result.shipped.length },
      };
    },
  };
}
