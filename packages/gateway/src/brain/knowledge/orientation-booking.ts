// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Alternatives must stay together before as well as after the transfer
// limit. Compare the displayed headings. Keep source fingerprints exact.
export const compact = (s: string) => s.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();

export function bookingKey({ at, until, text }: { at: number; until?: number; text: string }) {
  return JSON.stringify([at, until !== undefined && until > at ? until : null, text.toLowerCase()]);
}
