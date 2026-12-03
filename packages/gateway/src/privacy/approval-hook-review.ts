// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Complete plain-text review content; receivers render it as untrusted text. */
export function approvalHookReview(
  title: string,
  introduction: string,
  disclosure: unknown,
): { title: string; text: string } {
  return {
    title,
    text: `${introduction}\n\nComplete proposed disclosure and approval constraints (JSON):\n${JSON.stringify(disclosure, null, 2)}`,
  };
}
