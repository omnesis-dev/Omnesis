// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, type Hash } from "node:crypto";
import type { ConversationRecord } from "./conversation-store.js";
import type { ChatMessage } from "@omnesis/agent";

// An optional retrieval hint must not require serializing a long history a
// second time. Hash the persisted messages individually and abandon the hint
// for oversized conversations. Never issue a receipt for a partial transcript.
const MAX_MESSAGES = 1024;
const MAX_CHARACTERS = 2 * 1024 * 1024;
export const MAX_PRIOR_OWNER_TURNS = 3;

export interface OwnerTurnReceipt {
  at: number;
  digest: string;
  /** Exclusive message ends of preceding, uninterrupted owner turns. */
  prior?: Array<{ at: number; end: number }>;
}

function validReceipt(
  receipt: OwnerTurnReceipt | undefined,
  createdAt: string,
  through: number,
  length: number,
): receipt is OwnerTurnReceipt {
  if (!receipt || typeof receipt.digest !== "string") return false;
  const { at, prior = [] } = receipt;
  let time = Math.max(0, Date.parse(createdAt));
  let position = 0;
  if (!Array.isArray(prior) || prior.length > MAX_PRIOR_OWNER_TURNS) return false;
  for (const turn of prior) {
    if (
      !Number.isSafeInteger(turn?.end) ||
      turn.end <= position ||
      turn.end >= length ||
      !Number.isSafeInteger(turn.at) ||
      !(time <= turn.at)
    )
      return false;
    time = turn.at;
    position = turn.end;
  }
  return Number.isSafeInteger(at) && time <= at && at <= through;
}

function digest(hash: Hash, prior: OwnerTurnReceipt["prior"]) {
  // Keep single-turn receipts readable. Later receipts also bind every
  // retained boundary and time, including those of turns without tools.
  if (prior?.length) hash.update(JSON.stringify(prior.map(({ at, end }) => [at, end])));
  return hash.digest("hex");
}

function historyHash(
  id: string,
  createdAt: string,
  messages: readonly ChatMessage[],
  at: number,
  extend?: { receipt: OwnerTurnReceipt; end: number },
) {
  const start = (time: number, end: number) =>
    createHash("sha256").update(JSON.stringify([id, createdAt, time, end]));
  const hash = start(at, messages.length);
  const prefix = extend && start(extend.receipt.at, extend.end);
  let remaining = MAX_CHARACTERS;
  for (const [index, message] of messages.entries()) {
    const json = JSON.stringify(message);
    remaining -= json.length;
    if (remaining < 0) return;
    hash.update(json);
    if (extend && index < extend.end) prefix?.update(json);
  }
  if (extend && prefix && digest(prefix, extend.receipt.prior) === extend.receipt.digest) {
    const { receipt, end } = extend;
    const prior = (receipt.prior ?? []).map(({ at, end }) => ({ at, end }));
    if (prior.length === MAX_PRIOR_OWNER_TURNS) prior.shift();
    prior.push({ at: receipt.at, end });
    return { hash, prior };
  }
  return { hash };
}

/** Issued only at the terminal event of a known owner. Bind the exact
 * persisted history, including tools and roles, to its conversation. Device,
 * queue and pin changes are independent of who completed this exchange. */
export function ownerTurnReceipt(
  id: string,
  createdAt: string,
  messages: readonly ChatMessage[],
  at: number,
  previous?: OwnerTurnReceipt,
): OwnerTurnReceipt | undefined {
  if (messages.length > MAX_MESSAGES || messages.at(-1)?.role !== "assistant") return;
  // A blank final request cannot transfer ownership to an earlier question.
  const request = messages.findLastIndex(
    (m) => m.role === "user" && m.parts.some((p) => p.kind === "text"),
  );
  const user = messages[request];
  if (user?.role !== "user" || !user.parts.some((p) => p.kind === "text" && !!p.text.trim()))
    return;
  // No intervening messages, reordering, branching, or edits. Never infer
  // authorship of the prefix from the current request or its caller.
  const extend = validReceipt(previous, createdAt, at, request)
    ? { receipt: previous, end: request }
    : undefined;
  const lastTool = messages.findLastIndex(
    (m) => m.role === "user" && m.parts.some((p) => p.kind === "tool_result"),
  );
  // A plain reply can keep a preceding search in view, only until that
  // search falls out of the window. Don't retain chains of ordinary chats.
  const earlier = extend?.receipt.prior;
  const floor = earlier?.length === MAX_PRIOR_OWNER_TURNS ? earlier[0].end : 0;
  const hasTools = lastTool > request;
  if (lastTool < floor || (!hasTools && !extend)) return;
  const result = historyHash(id, createdAt, messages, at, extend);
  if (!result || (!hasTools && !result.prior)) return;
  const { hash, prior } = result;
  return { at, digest: digest(hash, prior), ...(prior && { prior }) };
}

export function completedOwnerTurn(record: ConversationRecord): OwnerTurnReceipt | undefined {
  const { id, createdAt, updatedAt, messages, lastOwnerTurn: receipt } = record;
  if (
    messages.length > MAX_MESSAGES ||
    !validReceipt(receipt, createdAt, Date.parse(updatedAt), messages.length)
  )
    return;
  const result = historyHash(id, createdAt, messages, receipt.at);
  return result && digest(result.hash, receipt.prior) === receipt.digest ? receipt : undefined;
}
