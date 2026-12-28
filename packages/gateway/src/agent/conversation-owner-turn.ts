// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import type { ConversationRecord } from "./conversation-store.js";
import type { ChatMessage } from "@omnesis/agent";

// An optional retrieval hint must not require serializing a long history a
// second time. Hash the persisted messages individually and abandon the hint
// for oversized conversations. Never issue a receipt for a partial transcript.
const MAX_MESSAGES = 1024;
const MAX_CHARACTERS = 2 * 1024 * 1024;

export interface OwnerTurnReceipt {
  at: number;
  digest: string;
}

/** Issued only at the terminal event of a known owner. Bind the exact
 * persisted history, including tools and roles, to its conversation. Device,
 * queue and pin changes are independent of who completed this exchange. */
export function ownerTurnReceipt(
  id: string,
  createdAt: string,
  messages: readonly ChatMessage[],
  at: number,
): OwnerTurnReceipt | undefined {
  if (messages.length > MAX_MESSAGES || messages.at(-1)?.role !== "assistant") return;
  // A blank final request cannot transfer ownership to an earlier question.
  const request = messages.findLastIndex(
    (m) => m.role === "user" && m.parts.some((p) => p.kind === "text"),
  );
  const user = messages[request];
  if (
    user?.role !== "user" ||
    !user.parts.some((p) => p.kind === "text" && !!p.text.trim()) ||
    !messages
      .slice(request + 1)
      .some((m) => m.role === "user" && m.parts.some((p) => p.kind === "tool_result"))
  )
    return;
  const hash = createHash("sha256").update(JSON.stringify([id, createdAt, at, messages.length]));
  let remaining = MAX_CHARACTERS;
  for (const message of messages) {
    const json = JSON.stringify(message);
    remaining -= json.length;
    if (remaining < 0) return;
    hash.update(json);
  }
  return { at, digest: hash.digest("hex") };
}

export function completedOwnerTurnAt(record: ConversationRecord): number | undefined {
  const receipt = record.lastOwnerTurn;
  if (!receipt || typeof receipt.digest !== "string") return;
  const { at, digest } = receipt;
  if (
    !Number.isSafeInteger(at) ||
    !(Date.parse(record.createdAt) <= at && at <= Date.parse(record.updatedAt))
  )
    return;
  return ownerTurnReceipt(record.id, record.createdAt, record.messages, at)?.digest === digest
    ? at
    : undefined;
}
