// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** What Whisper writes for a stretch in which nobody speaks. */
const SILENCE = /\s*\[BLANK_AUDIO\]/g;

/** The words of a transcript, without surrounding space or the marker Whisper leaves for silence. */
export function spokenWords(text: string): string {
  return text.replace(SILENCE, "").trim();
}
