// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The iMessage snapshot as releases before the day index computed it: the
 * day signatures an earlier release left in a cursor, and the ids it listed.
 * Its signing rules, the `*SignaturePart` functions below and how parts are
 * gathered per day, are a copy kept as they were; it reads rows through the
 * source's own query helpers.
 *
 * The source must sign every day exactly as this does, or an upgrade would
 * find days changed that are not and render them again. A deliberate change
 * to how days are signed bumps `DAY_INDEX_VERSION` in `imessage.ts` and
 * updates this file in the same change.
 */

import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assignAttachmentSeqs, computeContentHash, deriveAttachmentStableId } from "@omnesis/core";
import {
  formatDateKey,
  imessageDateToDate,
  isTapback,
  isTapbackRemoval,
  mediaAttachmentNoun,
} from "../imessage-normalizer.js";
import type Database from "better-sqlite3";
import type { AppleIMessageSource } from "../imessage.js";
import type { RawIMessage, RawIMessageAttachment } from "../imessage-types.js";

type Db = Database.Database;

const DAY_SIGNATURE_STATE_SEPARATOR = "~";
const DAY_SIGNATURE_NAMES_SEPARATOR = "+";

export interface LegacySnapshot {
  externalIds: string[];
  daySignatures: Record<string, string>;
  signature: string;
  mediaDays: Map<string, number>;
}

interface Entry {
  raw: RawIMessageAttachment;
  filename: string;
  mimeType: string;
}

/** The source's private helpers this reference calls, as it called them. */
interface SourceInternals {
  attachmentConfig: { enabled: boolean };
  fetchMessageRows(db: Db, where: string, params: unknown[]): RawIMessage[];
  fetchChatRoster(db: Db, chatIdentifier: string, cache: Map<string, string[]>): string[];
  fetchAttachmentsForMessages(db: Db, rowIds: number[]): Map<number, RawIMessageAttachment[]>;
  namesSignature(handles: ReadonlySet<string> | undefined): string | undefined;
  parseMessageRow(
    row: RawIMessage,
    attMap: Map<number, RawIMessageAttachment[]>,
  ): { tapback?: unknown } | null;
  attachmentChildEntry(raw: RawIMessageAttachment): Entry | null;
  names: unknown;
  contactNames: { current(): unknown };
}

/** The snapshot of `db` as an earlier release took it, with `source`'s settings. */
export function legacySnapshot(
  source: AppleIMessageSource,
  db: Db,
  cutoffNs: number | null = null,
): LegacySnapshot {
  const src = source as unknown as SourceInternals;
  src.names = src.contactNames.current();
  const rows = src.fetchMessageRows(
    db,
    "WHERE c.chat_identifier IS NOT NULL ORDER BY c.chat_identifier ASC, m.date ASC, m.ROWID ASC",
    [],
  );
  const renderableRows = rows.filter(
    (row) => isRenderableMessageRow(row) && (cutoffNs === null || row.date >= cutoffNs),
  );
  const rowsByGuid = new Map(renderableRows.map((row) => [row.guid, row]));
  const dayParts = new Map<string, string[]>();
  const dayStateParts = new Map<string, string[]>();
  const dayRows = new Map<string, RawIMessage[]>();
  /** Every handle a day's document names: its chat's, and its senders'. */
  const dayHandles = new Map<string, Set<string>>();
  const rosterCache = new Map<string, string[]>();

  for (const row of renderableRows) {
    const key = dayKeyForRow(row);
    const parts = dayParts.get(key) ?? [];
    parts.push(messageSignaturePart(row));
    const state = messageStateSignaturePart(row);
    if (state) {
      const stateParts = dayStateParts.get(key) ?? [];
      stateParts.push(state);
      dayStateParts.set(key, stateParts);
    }
    const roster =
      row.chatHandleCount > 1
        ? src.fetchChatRoster(db, row.chatIdentifier, rosterCache)
        : undefined;
    if (roster) {
      parts.push(`roster:${roster.join("\u0000")}`);
    }
    dayParts.set(key, parts);

    let handles = dayHandles.get(key);
    if (!handles) {
      handles = new Set(roster ?? [row.chatIdentifier]);
      dayHandles.set(key, handles);
    }
    if (!row.isFromMe && row.contactId) handles.add(row.contactId);

    const groupedRows = dayRows.get(key) ?? [];
    groupedRows.push(row);
    dayRows.set(key, groupedRows);
  }

  for (const row of rows) {
    if (!isTapback(row.associatedMessageType) && !isTapbackRemoval(row.associatedMessageType)) {
      continue;
    }
    const targetGuid = normalizeAssociatedMessageGuid(row.associatedMessageGuid);
    if (!targetGuid) continue;
    const target = rowsByGuid.get(targetGuid);
    if (!target) continue;
    const key = dayKeyForRow(target);
    const parts = dayParts.get(key) ?? [];
    parts.push(tapbackSignaturePart(row));
    dayParts.set(key, parts);
    if (!row.isFromMe && row.contactId) dayHandles.get(key)?.add(row.contactId);
  }

  const attMap = src.fetchAttachmentsForMessages(
    db,
    renderableRows.map((row) => row.rowId),
  );
  for (const [key, groupedRows] of dayRows) {
    const parts = dayParts.get(key) ?? [];
    for (const row of groupedRows) {
      for (const att of attMap.get(row.rowId) ?? []) {
        parts.push(attachmentSignaturePart(att));
      }
    }
    dayParts.set(key, parts);
  }

  const daySignatures: Record<string, string> = {};
  const externalIds: string[] = [];
  const mediaDays = new Map<string, number>();
  for (const [key, parts] of Array.from(dayParts.entries()).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const contentSignature = computeContentHash(parts.sort().join("\n"));
    const stateParts = dayStateParts.get(key);
    const state = stateParts ? computeContentHash(stateParts.sort().join("\n")) : undefined;
    const names = src.namesSignature(dayHandles.get(key));
    daySignatures[key] =
      contentSignature +
      (state ? `${DAY_SIGNATURE_STATE_SEPARATOR}${state}` : "") +
      (names ? `${DAY_SIGNATURE_NAMES_SEPARATOR}${names}` : "");
    externalIds.push(key);
    if (src.attachmentConfig.enabled) {
      const entries = collectEligibleAttachmentEntries(src, dayRows.get(key) ?? [], attMap);
      externalIds.push(...enumerateAttachmentExternalIdsForDay(key, entries));
      const media = entries.filter(
        (entry) => mediaAttachmentNoun(entry.mimeType) !== undefined,
      ).length;
      if (media > 0) mediaDays.set(key, media);
    }
  }
  externalIds.sort();
  const signature = computeContentHash(
    Object.entries(daySignatures)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, sig]) => `${key}\u0000${sig}`)
      .join("\n") + `\nids\n${externalIds.join("\n")}`,
  );

  return { externalIds, daySignatures, signature, mediaDays };
}

function collectEligibleAttachmentEntries(
  src: SourceInternals,
  rows: ReadonlyArray<RawIMessage>,
  attMap: Map<number, RawIMessageAttachment[]>,
): Entry[] {
  const carriers = rows.filter((row) => {
    const parsed = src.parseMessageRow(row, attMap);
    return parsed !== null && !parsed.tapback;
  });
  const entries: Entry[] = [];
  const seen = new Set<number>();
  for (const message of carriers) {
    for (const raw of attMap.get(message.rowId) ?? []) {
      if (seen.has(raw.attachmentRowId)) continue;
      seen.add(raw.attachmentRowId);
      const entry = src.attachmentChildEntry(raw);
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

function enumerateAttachmentExternalIdsForDay(
  parentExternalId: string,
  entries: ReadonlyArray<Entry>,
): string[] {
  return assignAttachmentSeqs(
    entries,
    (entry) => ({
      filename: entry.filename,
      sizeBytes: entry.raw.totalBytes,
      mimeType: entry.mimeType,
    }),
    (entry) => `${entry.raw.guid ?? ""}:${entry.raw.attachmentRowId}`,
  ).map(({ item, seq }) => {
    const stableId = deriveAttachmentStableId(
      item.filename,
      item.raw.totalBytes,
      item.mimeType,
      seq,
    );
    return `${parentExternalId}/att/${stableId}`;
  });
}

function isRenderableMessageRow(row: RawIMessage): boolean {
  return !isTapback(row.associatedMessageType) && !isTapbackRemoval(row.associatedMessageType);
}

function normalizeAssociatedMessageGuid(guid: string | null): string | null {
  if (!guid) return null;
  return guid.replace(/^(p:\d+\/|bp:)/, "");
}

function dayKeyForRow(row: RawIMessage): string {
  return `${row.chatIdentifier}:${formatDateKey(imessageDateToDate(row.date))}`;
}

function resolveAttachmentPath(path: string | null): string | null {
  if (!path) return null;
  if (path.startsWith("file://")) {
    try {
      return fileURLToPath(path);
    } catch {
      return path;
    }
  }
  const expanded = path.startsWith("~/") ? homedir() + path.slice(1) : path;
  if (isAbsolute(expanded)) return expanded;
  if (expanded.startsWith("Library/Messages/Attachments/")) return join(homedir(), expanded);
  return expanded;
}

function attachmentFileSignature(path: string | null): string {
  const resolved = resolveAttachmentPath(path);
  if (!resolved) return "no-path";
  try {
    const stat = statSync(resolved);
    return `file:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return "missing";
  }
}

function messageSignaturePart(row: RawIMessage): string {
  const attributed =
    row.attributedBody && row.attributedBody.byteLength > 0
      ? computeContentHash(Buffer.from(row.attributedBody).toString("base64"))
      : "";
  return [
    "msg",
    row.rowId,
    row.guid,
    row.date,
    row.isFromMe,
    row.isSystemMessage,
    row.handleId,
    row.service ?? "",
    row.text ?? "",
    attributed,
    row.replyToGuid ?? "",
    row.threadOriginatorGuid ?? "",
    row.groupTitle ?? "",
    row.chatDisplayName ?? "",
    row.chatHandleCount,
    row.contactId ?? "",
  ].join("\u0000");
}

/**
 * A message's read, delivery, edit and unsend state and its chat's guid, or
 * nothing when the database has none of them. They change a row without
 * touching its text, the day document's metadata carries them, and they sign
 * a day's state part rather than its content part (see
 * `DAY_SIGNATURE_STATE_SEPARATOR`), so a change to them alone is a bounded
 * restatement.
 */
function messageStateSignaturePart(row: RawIMessage): string | undefined {
  const fields = [
    row.isRead,
    row.isDelivered,
    row.dateRead,
    row.dateEdited,
    row.dateRetracted,
    row.chatGuid,
  ];
  if (fields.every((field) => field == null)) return undefined;
  return ["state", row.rowId, ...fields.map((field) => field ?? "")].join("\u0000");
}

function tapbackSignaturePart(row: RawIMessage): string {
  return [
    "tapback",
    row.rowId,
    row.guid,
    row.date,
    row.isFromMe,
    row.handleId,
    row.associatedMessageGuid ?? "",
    row.associatedMessageType,
    row.associatedMessageEmoji ?? "",
    row.contactId ?? "",
  ].join("\u0000");
}

function attachmentSignaturePart(att: RawIMessageAttachment): string {
  return [
    "att",
    att.messageRowId,
    att.attachmentRowId,
    att.guid ?? "",
    att.filename ?? "",
    att.mimeType ?? "",
    att.transferName ?? "",
    att.totalBytes,
    attachmentFileSignature(att.filename),
  ].join("\u0000");
}
