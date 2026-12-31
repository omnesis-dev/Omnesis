// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { LastRead } from "../../library/conversations.js";

export interface OpenedConversation {
  readonly conversation: string;
  /** Its last answer is still being written. */
  readonly busy: boolean;
  /** Its last message is Omnesis's. */
  readonly endsWithAnswer: boolean;
  /** Fixed once an answer has ended, so it tells one answer from the next. */
  readonly messageCount: number;
}

/**
 * Where a conversation opens: at the start of its last answer while the owner has not been shown
 * that one, and at its end otherwise. The Mac app, the phones and the web page follow the same rule.
 */
export function readingAnchor(
  { conversation, busy, endsWithAnswer, messageCount }: OpenedConversation,
  read: LastRead | undefined,
): { readonly atAnswer: boolean; readonly read: LastRead | undefined } {
  if (busy || !endsWithAnswer) return { atAnswer: false, read };
  const answer = `${conversation}#${messageCount}`;
  const known =
    read !== undefined &&
    ("answer" in read ? read.answer === answer : read.watched === conversation);
  return { atAnswer: !known, read: { answer } };
}
