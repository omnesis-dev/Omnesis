// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The iMessage source's record of every day-chat it has rendered, carried in
 * its sync cursor: one short record per day, grouped by conversation and UTC
 * month, plus what the source needs to tell, cheaply, where `chat.db` changed
 * since the last sync.
 *
 * A day's full signature (see `signDays` in `imessage.ts`) is
 * `content[~state][+names]`, each part a SHA-256 hex digest. A record keeps
 * the first 8 hex digits of the content part and 8 of a digest over the rest,
 * so a day whose messages changed can still be told apart from one only
 * restated, at about 18 bytes a day instead of the full signature's 150.
 */

import { computeContentHash } from "@omnesis/core";
import { DOCUMENT_CONTINUATION_MAX_PARTS } from "@omnesis/types";
import type { DateRange } from "./imessage-dates.js";

/**
 * A day signature's parts after its content part: the state part follows `~`
 * and the contact-names part `+`. A part with nothing in it is left out.
 */
export const DAY_SIGNATURE_STATE_SEPARATOR = "~";
export const DAY_SIGNATURE_NAMES_SEPARATOR = "+";

/** `DD` + content (8) + rest (8). */
const RECORD_LENGTH = 18;
const NO_REST = "--------";

/**
 * What tells, without reading a message, whether rows were added to, removed
 * from or changed in a stretch of `chat_message_join` and
 * `message_attachment_join`:
 *
 * - message links: how many, and the sums of their message and chat ids;
 * - attachment links: how many, the sum of their attachment ids, and a sum
 *   over each attachment's size and the lengths of its name, path, type and
 *   UTI.
 */
export type LinkCounts = [
  messages: number,
  messageIds: number,
  chatIds: number,
  files: number,
  fileIds: number,
  fileDetails: number,
];

export const NO_LINKS: LinkCounts = [0, 0, 0, 0, 0, 0];

/** What the cursor carries: see `AppleIMessageSyncCursor.dayIndex`. */
export interface IMessageDayIndexData {
  /** Per conversation, per UTC month (`YYYY-MM`), the day records, sorted by day. */
  days: Record<string, Record<string, string>>;
  /**
   * Per conversation, per UTC month, the days (`DD`, sorted) found changed
   * but not yet rendered, because more changed than one run renders. They
   * keep their previous record, if any, until a later run renders them.
   */
  pending?: Record<string, Record<string, string>>;
  /**
   * How many documents a day, or the text of one of its attachments, is
   * written as, by the `externalId` of the first of them (`<chat>:YYYY-MM-DD`
   * for a day, `<chat>:YYYY-MM-DD/att/<id>` for an attachment), for the ones
   * too long for one. Anything not named here is one document.
   */
  parts?: Record<string, number>;
  /**
   * Set by the first pass that read the whole history and kept since; absent
   * while a first sync is still under way. Without it, or when its `context`
   * no longer matches, the next pass reads the whole history again.
   */
  coverage?: IMessageDayCoverage;
}

export interface IMessageDayCoverage {
  /** A digest of what a signature depends on besides `chat.db` (see `snapshotContext`). */
  context: string;
  /** The data cutoff the records were signed under, as an iMessage date. */
  cutoff: number | null;
  /** The message ROWID the link counts cover. */
  upTo: number;
  /** Link counts per UTC month of the message's date, over every message with ROWID ≤ `upTo`. */
  months: Record<string, LinkCounts>;
  /** A digest per conversation of what its days take from the chat rows (name, members). */
  chats: Record<string, string>;
  /** The month the walk re-verifying older months reached; it resumes with the months before it. */
  verified?: string;
  /**
   * Set while a cycle's pages render days before it reaches the newest
   * message: the gateway has not been sent the ids since, so the snapshot at
   * the end of the cycle sends them whatever else it finds.
   */
  unsent?: boolean;
  /** When the ids were last sent, in ms since the epoch. */
  listedAt?: number;
  /** When a sync last found something the ids changed for, in ms since the epoch. */
  changedAt?: number;
}

/** How a day's record compares with the one recorded before. */
export type DayChange = "same" | "restated" | "changed";

/** The record of a full day signature. */
export function dayRecord(signature: string): string {
  const ends = [
    signature.indexOf(DAY_SIGNATURE_STATE_SEPARATOR),
    signature.indexOf(DAY_SIGNATURE_NAMES_SEPARATOR),
  ].filter((at) => at >= 0);
  const contentEnd = ends.length === 0 ? signature.length : Math.min(...ends);
  const rest = signature.slice(contentEnd);
  return signature.slice(0, 8) + (rest ? computeContentHash(rest).slice(0, 8) : NO_REST);
}

export function compareRecords(before: string | undefined, after: string): DayChange {
  if (before === after) return "same";
  if (before !== undefined && before.slice(0, 8) === after.slice(0, 8)) return "restated";
  return "changed";
}

/** `<chat>:YYYY-MM-DD` split into its conversation and date. */
export function splitDayKey(key: string): { chat: string; date: string } | null {
  const date = key.slice(-10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || key.charAt(key.length - 11) !== ":") return null;
  return { chat: key.slice(0, -11), date };
}

/**
 * The day records, as a working copy the source reads and changes during a
 * sync and writes back into the cursor at the end.
 */
export class DayIndex {
  /** chat → month → day (`DD`) → record (16 characters, without the day). */
  private readonly chats = new Map<string, Map<string, Map<string, string>>>();
  /** Days found changed and not yet rendered, as `<chat>:YYYY-MM-DD`. */
  private readonly pendingDays = new Set<string>();
  /**
   * How many documents a day or one of its attachments is written as, by the
   * `externalId` of the first, for the ones written as several.
   */
  private readonly partCounts = new Map<string, number>();

  static decode(
    data: Partial<Pick<IMessageDayIndexData, "days" | "pending" | "parts">> | undefined,
  ): DayIndex {
    const index = new DayIndex();
    for (const [key, parts] of Object.entries(data?.parts ?? {})) index.setParts(key, parts);
    for (const [chat, months] of Object.entries(data?.pending ?? {})) {
      for (const [month, days] of Object.entries(months)) {
        for (let at = 0; at + 2 <= days.length; at += 2) {
          index.pendingDays.add(`${chat}:${month}-${days.slice(at, at + 2)}`);
        }
      }
    }
    for (const [chat, months] of Object.entries(data?.days ?? {})) {
      for (const [month, packed] of Object.entries(months)) {
        for (let at = 0; at + RECORD_LENGTH <= packed.length; at += RECORD_LENGTH) {
          const day = packed.slice(at, at + 2);
          index.set(`${chat}:${month}-${day}`, packed.slice(at + 2, at + RECORD_LENGTH));
        }
      }
    }
    return index;
  }

  /** From the full signatures a cursor written before this index carried. */
  static fromSignatures(signatures: Record<string, string>): DayIndex {
    const index = new DayIndex();
    for (const [key, signature] of Object.entries(signatures)) index.set(key, dayRecord(signature));
    return index;
  }

  get(key: string): string | undefined {
    const at = splitDayKey(key);
    if (!at) return undefined;
    return this.chats.get(at.chat)?.get(at.date.slice(0, 7))?.get(at.date.slice(8));
  }

  set(key: string, record: string): void {
    const at = splitDayKey(key);
    if (!at) return;
    let months = this.chats.get(at.chat);
    if (!months) this.chats.set(at.chat, (months = new Map()));
    const month = at.date.slice(0, 7);
    let days = months.get(month);
    if (!days) months.set(month, (days = new Map()));
    days.set(at.date.slice(8), record);
  }

  /** Mark a day found changed but left for a later run, or clear the mark. */
  setPending(key: string, pending: boolean): void {
    if (pending) this.pendingDays.add(key);
    else this.pendingDays.delete(key);
  }

  /** The days marked pending. */
  pending(): string[] {
    return [...this.pendingDays];
  }

  /** Record how many documents a day, or an attachment of one, was just written as. */
  setParts(key: string, parts: number): void {
    if (parts > 1) this.partCounts.set(key, parts);
    else this.partCounts.delete(key);
  }

  /** How many documents a day, or an attachment of one, is written as. */
  partsOf(key: string): number {
    return this.partCounts.get(key) ?? 1;
  }

  /**
   * Forget a day: its record, any pending mark and how many documents it and
   * its attachments took.
   */
  delete(key: string): void {
    this.pendingDays.delete(key);
    this.partCounts.delete(key);
    const attachments = `${key}/att/`;
    for (const counted of this.partCounts.keys()) {
      if (counted.startsWith(attachments)) this.partCounts.delete(counted);
    }
    const at = splitDayKey(key);
    if (!at) return;
    const months = this.chats.get(at.chat);
    const month = at.date.slice(0, 7);
    const days = months?.get(month);
    if (!months || !days) return;
    days.delete(at.date.slice(8));
    if (days.size === 0) months.delete(month);
    if (months.size === 0) this.chats.delete(at.chat);
  }

  /** Every day known: recorded, or pending without a record yet. */
  keys(): string[] {
    const keys = new Set(this.pendingDays);
    for (const [chat, months] of this.chats) {
      for (const [month, days] of months) {
        for (const day of days.keys()) keys.add(`${chat}:${month}-${day}`);
      }
    }
    return [...keys];
  }

  /** The days known whose dates fall within any of `ranges`. */
  keysWithin(ranges: readonly DateRange[]): string[] {
    return this.keys().filter((key) => {
      const date = key.slice(-10);
      return ranges.some((r) => date >= r.from && (r.to === undefined || date < r.to));
    });
  }

  /** The months a conversation has recorded days in. */
  monthsOf(chat: string): string[] {
    return [...(this.chats.get(chat)?.keys() ?? [])];
  }

  encode(): Pick<IMessageDayIndexData, "days" | "pending" | "parts"> {
    const pending: Record<string, Record<string, string>> = {};
    for (const key of [...this.pendingDays].sort()) {
      const at = splitDayKey(key);
      if (!at) continue;
      const months = (pending[at.chat] ??= {});
      const month = at.date.slice(0, 7);
      months[month] = (months[month] ?? "") + at.date.slice(8);
    }
    return {
      days: this.encodeDays(),
      ...(this.pendingDays.size > 0 && { pending }),
      ...(this.partCounts.size > 0 && {
        parts: Object.fromEntries([...this.partCounts].sort(([a], [b]) => a.localeCompare(b))),
      }),
    };
  }

  private encodeDays(): IMessageDayIndexData["days"] {
    const out: IMessageDayIndexData["days"] = {};
    for (const [chat, months] of [...this.chats].sort(([a], [b]) => a.localeCompare(b))) {
      const encoded: Record<string, string> = {};
      for (const [month, days] of [...months].sort(([a], [b]) => a.localeCompare(b))) {
        encoded[month] = [...days]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([day, record]) => day + record)
          .join("");
      }
      out[chat] = encoded;
    }
    return out;
  }
}

/**
 * Which older months a run re-verifies: walking from the newest month to the
 * oldest, the months before `after` (or from the newest when it is unset),
 * until their messages reach `budget` — always at least one month. `next` is
 * the last month taken, for the next run to resume after, or `undefined` once
 * the walk reached the oldest month, so the next run starts over.
 */
export function planVerification(
  months: Record<string, LinkCounts>,
  after: string | undefined,
  budget: number,
): { months: string[]; next: string | undefined } {
  const newestFirst = Object.keys(months).sort((a, b) => b.localeCompare(a));
  const remaining = after === undefined ? newestFirst : newestFirst.filter((m) => m < after);
  const taken: string[] = [];
  let messages = 0;
  for (const month of remaining) {
    if (taken.length > 0 && messages + months[month]![0] > budget) break;
    taken.push(month);
    messages += months[month]![0];
  }
  const done = taken.length === remaining.length;
  return { months: taken, next: done ? undefined : taken[taken.length - 1] };
}

export function addLinkCounts(a: LinkCounts, b: LinkCounts): LinkCounts {
  return a.map((n, i) => n + b[i]!) as LinkCounts;
}

export function sameLinkCounts(a: LinkCounts | undefined, b: LinkCounts | undefined): boolean {
  if (!a || !b) return a === b;
  return a.every((n, i) => n === b[i]);
}

function isLinkCounts(v: unknown): v is LinkCounts {
  return Array.isArray(v) && v.length === NO_LINKS.length && v.every((n) => typeof n === "number");
}

function isPacked(v: unknown, width: number): v is Record<string, Record<string, string>> {
  if (!v || typeof v !== "object") return false;
  for (const months of Object.values(v as Record<string, unknown>)) {
    if (!months || typeof months !== "object") return false;
    for (const packed of Object.values(months as Record<string, unknown>)) {
      if (typeof packed !== "string" || packed.length % width !== 0) return false;
    }
  }
  return true;
}

function isPartCounts(v: unknown): v is Record<string, number> {
  if (!v || typeof v !== "object") return false;
  return Object.values(v as Record<string, unknown>).every(
    (parts) =>
      typeof parts === "number" &&
      Number.isSafeInteger(parts) &&
      parts > 1 &&
      parts <= DOCUMENT_CONTINUATION_MAX_PARTS,
  );
}

function isCoverage(v: unknown): v is IMessageDayCoverage {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  return (
    typeof c.context === "string" &&
    (c.cutoff === null || typeof c.cutoff === "number") &&
    typeof c.upTo === "number" &&
    !!c.months &&
    typeof c.months === "object" &&
    Object.values(c.months).every(isLinkCounts) &&
    !!c.chats &&
    typeof c.chats === "object" &&
    Object.values(c.chats).every((d) => typeof d === "string") &&
    (c.verified === undefined || typeof c.verified === "string") &&
    (c.unsent === undefined || typeof c.unsent === "boolean") &&
    (c.listedAt === undefined || typeof c.listedAt === "number") &&
    (c.changedAt === undefined || typeof c.changedAt === "number")
  );
}

/**
 * The parts of a cursor's `dayIndex` that read cleanly, each on its own: a
 * malformed coverage costs a whole-history check, not the day records, and
 * malformed records cost the records, not the cursor.
 */
export function readDayIndex(v: unknown): {
  days?: IMessageDayIndexData["days"];
  pending?: IMessageDayIndexData["pending"];
  parts?: IMessageDayIndexData["parts"];
  coverage?: IMessageDayCoverage;
} {
  if (!v || typeof v !== "object") return {};
  const data = v as Record<string, unknown>;
  const days = isPacked(data.days, RECORD_LENGTH) ? data.days : undefined;
  return {
    days,
    pending: days && isPacked(data.pending, 2) ? data.pending : undefined,
    parts: days && isPartCounts(data.parts) ? data.parts : undefined,
    coverage: days && isCoverage(data.coverage) ? data.coverage : undefined,
  };
}
