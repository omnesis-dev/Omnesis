// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { ConversationRecord, DailyBriefMessageRef } from "./conversation-store.js";
import type { AssistantPart, ChatMessage } from "@omnesis/agent";

export const archivedBriefSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  messageId: z.string().min(1).max(128),
  sentAt: z.string().max(64).optional(),
});
type BriefIdentity = Pick<DailyBriefMessageRef, "day" | "messageId" | "sentAt">;

// Once a brief leaves the client-visible origin, keep its identity only on
// its stored assistant message. AgentSession copies the message and its
// parts array on resume, but retains the individual text parts. Keying by
// that exact part keeps the marker out of model and client transcripts and
// prevents a replacement at the same index from inheriting the identity.
const archivedBriefs = new WeakMap<Extract<AssistantPart, { kind: "text" }>, BriefIdentity>();

function briefTextPart(message: ChatMessage | undefined) {
  if (message?.role !== "assistant" || message.parts?.length !== 1) return;
  const part = message.parts[0];
  return part?.kind === "text" ? part : undefined;
}

export function archiveDailyBrief(message: ChatMessage | undefined, identity: BriefIdentity): void {
  const part = briefTextPart(message);
  if (part)
    archivedBriefs.set(part, {
      day: identity.day,
      messageId: identity.messageId,
      ...(identity.sentAt ? { sentAt: identity.sentAt } : {}),
    });
}

function archivedIdentity(message: ChatMessage) {
  const part = briefTextPart(message);
  return part && archivedBriefs.get(part);
}

function storedBriefMessage(message: ChatMessage) {
  const archivedBrief = archivedIdentity(message);
  return archivedBrief ? { ...message, archivedBrief } : message;
}

/** Both normal writes and recovery use the same on-disk shape. */
export function serializedConversation(record: ConversationRecord): string {
  const stored =
    record.origin?.kind === "daily_brief"
      ? { ...record, messages: record.messages.map(storedBriefMessage) }
      : record;
  return JSON.stringify(stored, null, 2);
}

export function readBriefMessage(message: ChatMessage & { archivedBrief?: BriefIdentity }): void {
  const identity = message?.archivedBrief;
  if (identity === undefined) return;
  delete message.archivedBrief;
  const checked = archivedBriefSchema.safeParse(identity);
  if (checked.success) archiveDailyBrief(message, checked.data);
}

/** Replacing a withdrawn brief keeps its identity for retries and recovery. */
export function replaceDailyBrief(message: ChatMessage, text: string): ChatMessage {
  const replacement: ChatMessage = { role: "assistant", parts: [{ kind: "text", text }] };
  const identity = archivedIdentity(message);
  if (identity) archiveDailyBrief(replacement, identity);
  return replacement;
}

/** The origin alone cannot identify an older brief for recovery or withdrawal. */
export function allDailyBriefs(record: ConversationRecord): DailyBriefMessageRef[] {
  if (record.origin?.kind !== "daily_brief") return [];
  const refs: DailyBriefMessageRef[] = [];
  for (const [messageIndex, message] of record.messages.entries()) {
    const identity = archivedIdentity(message);
    if (identity) refs.push({ ...identity, messageIndex });
  }
  refs.push(...record.origin.briefs);
  return refs;
}
