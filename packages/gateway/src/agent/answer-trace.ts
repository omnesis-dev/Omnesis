// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What an external answer's agent turn keeps of itself for the owner's audit
 * view: the observable transcript, bounded. The same projection serves the
 * trace stored when the turn ends and the transcript shown while it runs, so
 * the two never disagree about what is kept.
 */

import { createHash } from "node:crypto";

import type { ChatMessage } from "@omnesis/agent";

const MAX_ANSWER_TRACE_VALUE_BYTES = 128 * 1024;
/** Observable parts kept of one turn's transcript. */
export const MAX_ANSWER_PARENT_TRACE_PARTS = 64;

export function sanitizeAnswerTraceMessages(messages: ReadonlyArray<ChatMessage>): unknown[] {
  const sanitized: unknown[] = [];
  let retainedParts = 0;
  let omittedParts = 0;
  for (const message of messages) {
    const parts = message.parts.flatMap((part) => {
      // Provider reasoning is not part of the product audit contract. The
      // trusted trace records observable tool activity and output, not hidden
      // chain-of-thought.
      if (part.kind === "thinking") return [];
      if (retainedParts >= MAX_ANSWER_PARENT_TRACE_PARTS) {
        omittedParts += 1;
        return [];
      }
      retainedParts += 1;
      if (part.kind === "tool_use") {
        return [
          {
            kind: part.kind,
            toolCallId: part.toolCallId,
            tool: part.tool,
            args: boundedTraceValue(part.args),
          },
        ];
      }
      if (part.kind === "tool_result") {
        return [
          {
            kind: part.kind,
            toolCallId: part.toolCallId,
            result: boundedTraceValue(part.result),
          },
        ];
      }
      return [boundedTraceValue(part)];
    });
    if (parts.length > 0) sanitized.push({ role: message.role, parts });
  }
  if (omittedParts > 0) sanitized.push({ type: "trace_truncated", omittedParts });
  return sanitized;
}

export function boundedTraceValue(value: unknown): unknown {
  const raw = JSON.stringify(value);
  if (raw === undefined) return { unavailable: true, reason: "not_json_serializable" };
  const bytes = Buffer.byteLength(raw, "utf8");
  if (bytes <= MAX_ANSWER_TRACE_VALUE_BYTES) return JSON.parse(raw) as unknown;
  return {
    truncated: true,
    reason: "tool_payload_limit",
    originalBytes: bytes,
    sha256: createHash("sha256").update(raw, "utf8").digest("hex"),
  };
}
