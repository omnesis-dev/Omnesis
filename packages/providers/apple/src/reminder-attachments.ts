// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The pictures and files attached to reminders.
 *
 * Each is a row of `ZREMCDOBJECT` that names its file by the SHA-512 of its
 * bytes. The files lie beside the stores, in
 * `Files/Account-<account>/Attachments/<sha512>.<extension>`.
 */

import { join } from "node:path";
import { createLogger, resolveEffectiveMimeType, type AttachmentInfo } from "@omnesis/core";
import { listFolder, type AppleAttachment } from "./attachment-files.js";
import { mimeTypeForUti } from "./uti.js";
import type { Db } from "./db-helpers/internal.js";

const log = createLogger("apple-reminders:attachments");

/** Kinds that hold a file, and what one without a name is called. A URL attachment holds none. */
const FILE_ENTITIES: Record<string, string> = {
  REMCDImageAttachment: "Image",
  REMCDFileAttachment: "File",
  REMCDAudioAttachment: "Recording",
};

interface AttachmentEntity {
  entity: number;
  fallbackName: string;
  /** The column that points at the reminder. It differs by kind and by macOS version. */
  reminderColumn: string;
}

export interface ReminderAttachment {
  reminderPk: number;
  reminderId: string;
  reminderCreated: number | null;
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number | null;
  sha512: string | null;
}

/** Null when this store does not describe attachments the way this reader knows. */
export function probeReminderAttachments(db: Db): AttachmentEntity[] | null {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('ZREMCDOBJECT', 'Z_PRIMARYKEY')",
    )
    .all();
  if (tables.length < 2) return null;
  const columns = (db.prepare("PRAGMA table_info(ZREMCDOBJECT)").all() as { name: string }[]).map(
    (column) => column.name,
  );
  const required = ["Z_ENT", "ZIDENTIFIER", "ZFILENAME", "ZUTI", "ZSHA512SUM"];
  const missing = required.filter((name) => !columns.includes(name));
  if (missing.length > 0) {
    log.info(`Attachments of reminders are not read: no ${missing.join(", ")}`);
    return null;
  }
  const links = columns.filter((name) => /^ZREMINDER\d*$/.test(name));
  const entities = db.prepare("SELECT Z_ENT AS entity, Z_NAME AS name FROM Z_PRIMARYKEY").all() as {
    entity: number;
    name: string;
  }[];
  const found: AttachmentEntity[] = [];
  for (const { entity, name } of entities) {
    if (!Object.hasOwn(FILE_ENTITIES, name)) continue;
    const count = (join: string): number =>
      (
        db
          .prepare(`SELECT COUNT(*) AS n FROM ZREMCDOBJECT AS o ${join} WHERE o.Z_ENT = ?`)
          .get(entity) as { n: number }
      ).n;
    if (count("") === 0) continue;
    const [link] = links
      .map((column) => ({
        column,
        rows: count(`INNER JOIN ZREMCDREMINDER AS r ON r.Z_PK = o.${column}`),
      }))
      .sort((a, b) => b.rows - a.rows);
    if (!link || link.rows === 0) {
      log.info(`Attachments of reminders are not read: no column links ${name} to a reminder`);
      return null;
    }
    found.push({ entity, fallbackName: FILE_ENTITIES[name], reminderColumn: link.column });
  }
  return found;
}

/** The attachments of every reminder, or of those given, the latest changed reminder's first. */
export function listReminderAttachments(
  db: Db,
  entities: readonly AttachmentEntity[],
  reminderPks?: readonly number[],
): ReminderAttachment[] {
  const columns = new Set(
    (db.prepare("PRAGMA table_info(ZREMCDOBJECT)").all() as { name: string }[]).map((c) => c.name),
  );
  const rows = entities.flatMap(({ entity, fallbackName, reminderColumn }) =>
    (
      db
        .prepare(
          `SELECT
             r.Z_PK AS reminderPk,
             hex(r.ZIDENTIFIER) AS reminderId,
             r.ZCREATIONDATE AS reminderCreated,
             r.ZLASTMODIFIEDDATE AS reminderModified,
             hex(o.ZIDENTIFIER) AS id,
             o.ZFILENAME AS filename,
             o.ZUTI AS uti,
             o.ZSHA512SUM AS sha512,
             ${columns.has("ZFILESIZE") ? "o.ZFILESIZE" : "NULL"} AS sizeBytes
           FROM ZREMCDOBJECT AS o
           INNER JOIN ZREMCDREMINDER AS r ON r.Z_PK = o.${reminderColumn}
           WHERE o.Z_ENT = ? AND o.ZIDENTIFIER IS NOT NULL
             AND COALESCE(r.ZMARKEDFORDELETION, 0) != 1
             ${columns.has("ZMARKEDFORDELETION") ? "AND COALESCE(o.ZMARKEDFORDELETION, 0) != 1" : ""}
             ${reminderPks ? `AND r.Z_PK IN (${reminderPks.map(Number).join(",")})` : ""}`,
        )
        .all(entity) as (Omit<ReminderAttachment, "name" | "mimeType"> & {
        reminderModified: number | null;
        filename: string | null;
        uti: string | null;
      })[]
    ).map(({ reminderModified, filename, uti, ...row }) => ({
      modified: reminderModified ?? 0,
      attachment: {
        ...row,
        name: filename || fallbackName,
        mimeType: resolveEffectiveMimeType(filename, mimeTypeForUti(uti)),
      },
    })),
  );
  return rows
    .sort(
      (a, b) =>
        b.modified - a.modified ||
        compare(a.attachment.name, b.attachment.name) ||
        compare(a.attachment.id, b.attachment.id),
    )
    .map((row) => row.attachment);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** What a reminder's own document says of its attachments, the same on every Mac. */
export function reminderAttachmentInfo(
  attachment: ReminderAttachment,
): Pick<AttachmentInfo, "filename" | "mimeType" | "size" | "attachmentId"> {
  return {
    filename: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.sizeBytes,
    attachmentId: attachment.id,
  };
}

/** Say where each attachment's file is, from a listing of the folders that hold them. */
export async function locateReminderAttachments(
  filesDir: string,
  attachments: readonly ReminderAttachment[],
  isEligible: (reminderCreated: number | null) => boolean,
): Promise<AppleAttachment[]> {
  const bySha = new Map<string, string>();
  const accounts = await listFolder(filesDir);
  let denied = accounts.denied;
  for (const account of accounts.names) {
    if (!account.startsWith("Account-")) continue;
    const folder = await listFolder(join(filesDir, account, "Attachments"));
    denied ||= folder.denied;
    for (const name of folder.names) {
      const sha = name.split(".")[0].toLowerCase();
      if (!bySha.has(sha)) bySha.set(sha, `${account}/Attachments/${name}`);
    }
  }
  return attachments.map((attachment) => {
    const path = bySha.get(attachment.sha512?.toLowerCase() ?? "");
    const mimeType = attachment.mimeType || resolveEffectiveMimeType(path, "");
    return {
      parentId: attachment.reminderId,
      id: attachment.id,
      name: attachment.name,
      files: [path ? [{ path, mimeType }] : []],
      ...(denied && !path ? { denied } : {}),
      eligible: isEligible(attachment.reminderCreated),
    };
  });
}
