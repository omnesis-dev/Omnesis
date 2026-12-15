// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Pure projection: one day's `note_entries` → the title + markdown body
 * of that day's corpus document. Deterministic given the same entries —
 * the upserter re-renders on every ledger mutation and relies on the
 * content hash only changing when the rendered text does.
 *
 * Body shape: one `## HH:MM` section per entry (gateway-local capture
 * time, with an ` · <surface>` suffix when the capture surface is known
 * and an ` · <place>` suffix when the note was geotagged), followed by
 * the note text verbatim. Folding the place name into the heading (not
 * a separate metadata field) is what makes a note retrievable by where
 * it was spoken — the day document is the search unit.
 *
 * Each entry is also declared as an item of the document: its heading and
 * text are the item, the text alone is its words. A note taken on a web page
 * ends with the page and passage the gateway attached to it; that context is
 * part of the item and not of its words.
 */

import { createHash } from "node:crypto";

import { DOCUMENT_ITEM_LIMITS, ItemizedText } from "@omnesis/types";

import { browserNoteUserText } from "./browser-note.js";
import { localHourMinute } from "./day.js";
import type { NoteEntry } from "./storage.js";
import type {
  DocumentItemFacts,
  DocumentItemFlag,
  DocumentItems,
  NoteCaptureContext,
} from "@omnesis/types";

export interface RenderedNotesDay {
  title: string;
  body: string;
  /** UTF-16 start offsets of the rendered entries, including their headings. */
  chunkBoundaries: number[];
  /** One item per entry, in body order. */
  items: DocumentItems;
}

/** The flags a note's item can carry. */
export const NOTE_ITEM_FLAGS = [
  "fromSelf",
  "automated",
  "edited",
] as const satisfies readonly DocumentItemFlag[];

/**
 * Whether an entry's text was changed after it was captured. The gateway's
 * own transcript replacing a voice note's placeholder also moves `updatedAt`,
 * and is not an edit.
 */
function wasEdited(entry: NoteEntry): boolean {
  return entry.updatedAt !== entry.capturedAt && entry.updatedAt !== entry.transcribedAt;
}

/** The entry's ledger id, which is what identifies its item. */
function noteItemId(entry: NoteEntry): string {
  if (entry.id.length > 0 && entry.id.length <= DOCUMENT_ITEM_LIMITS.idChars) return entry.id;
  return `note:${createHash("sha256").update(entry.id).digest("hex").slice(0, 32)}`;
}

/**
 * What an entry's item says beyond its text: the operator wrote the entries
 * they captured themselves, and an entry captured through an access grant was
 * written by that grant's principal, which is software.
 */
function noteItemFacts(entry: NoteEntry): DocumentItemFacts {
  const edited: DocumentItemFlag[] = wasEdited(entry) ? ["edited"] : [];
  const facts = { id: noteItemId(entry), at: entry.capturedAt };
  if (!entry.captureContext) {
    return { ...facts, author: { name: "You", isSelf: true }, flags: ["fromSelf", ...edited] };
  }
  const name = principalDisplayName(entry.captureContext);
  return {
    ...facts,
    author: {
      kind: "agent",
      ...(name.length > 0 && name.length <= DOCUMENT_ITEM_LIMITS.nameChars ? { name } : {}),
    },
    flags: ["automated", ...edited],
  };
}

/**
 * The capturing principal's name as the day document shows it, in the entry
 * heading and in the document's people: inner whitespace collapsed so a
 * client-registered name cannot smuggle a line break into a heading.
 */
export function principalDisplayName(context: NoteCaptureContext): string {
  return context.principalName.replace(/\s+/g, " ").trim();
}

/** Render a day's entries. Callers pass them in capture order. */
export function renderNotesDay(day: string, entries: readonly NoteEntry[]): RenderedNotesDay {
  const chunkBoundaries: number[] = [];
  const out = new ItemizedText();
  entries.forEach((entry, index) => {
    const surfaceSuffix = entry.surface ? ` · ${entry.surface}` : "";
    const principalSuffix = entry.captureContext
      ? ` · ${principalDisplayName(entry.captureContext)}`
      : "";
    const placeSuffix = entry.placeName ? ` · ${entry.placeName}` : "";
    const heading = `## ${localHourMinute(entry.capturedAt, entry.capturedUtcOffsetSeconds)}${surfaceSuffix}${principalSuffix}${placeSuffix}\n\n`;
    if (index > 0) out.append("\n\n");
    chunkBoundaries.push(out.size);
    const words = browserNoteUserText(entry);
    out.item(noteItemFacts(entry), (writer) => {
      writer.append(heading);
      writer.text(words);
      writer.append(entry.text.slice(words.length));
    });
  });
  const { content, items } = out.finish();
  return { title: `Notes — ${day}`, body: content, chunkBoundaries, items };
}
