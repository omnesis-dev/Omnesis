// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The files attached to notes, as NoteStore.sqlite describes them and as they
 * lie in the Notes container.
 *
 * An attachment is a row of `ZICCLOUDSYNCINGOBJECT`. An ordinary file has a
 * media row, which names `Accounts/<account>/Media/<media>/[<generation>/]<name>`.
 * A scan or a drawing has no file of its own: Notes renders it to
 * `FallbackPDFs` or `FallbackImages`, and keeps thumbnails in `Previews`. Older
 * systems keep these folders at the container's root, and have no generation.
 */

import { join } from "node:path";
import { createLogger, resolveEffectiveMimeType } from "@omnesis/core";
import {
  isPlainName,
  listFolder,
  type AppleAttachment,
  type FileLocation,
} from "./attachment-files.js";
import { decodeNoteTranscript } from "./note-transcript.js";
import { mimeTypeForUti } from "./uti.js";
import type { Db } from "./db-helpers/internal.js";
import type { NotesSchemaColumns } from "./types.js";

const log = createLogger("apple-notes:attachments");

/** Kinds of attachment that are not files, or only hold others that are. */
const NOT_A_FILE = /^(com\.apple\.notes\.(table|gallery|inlinetextattachment.*)|public\.url.*)$/;
const SCAN = /^com\.apple\.paper\.doc\./;
const DRAWING = /^com\.apple\.(drawing(\.\d+)?|paper)$/;

export interface NoteAttachmentSchema {
  entity: number;
  columns: ReadonlySet<string>;
}

/** Null when this database does not describe attachments the way this reader knows. */
export function probeNoteAttachmentSchema(db: Db): NoteAttachmentSchema | null {
  const columns = new Set(
    (db.prepare("PRAGMA table_info(ZICCLOUDSYNCINGOBJECT)").all() as { name: string }[]).map(
      (column) => column.name,
    ),
  );
  const missing = ["ZTYPEUTI", "ZNOTE", "ZMEDIA", "ZFILENAME"].filter((c) => !columns.has(c));
  const hasEntities = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'Z_PRIMARYKEY'")
    .get();
  const entity = hasEntities
    ? (db.prepare("SELECT Z_ENT AS ent FROM Z_PRIMARYKEY WHERE Z_NAME = 'ICAttachment'").get() as
        { ent: number } | undefined)
    : undefined;
  if (missing.length > 0 || !entity) {
    log.info(
      `Attachments in notes are not read: ${missing.length > 0 ? `no ${missing.join(", ")}` : "no ICAttachment entity"}`,
    );
    return null;
  }
  return { entity: entity.ent, columns };
}

interface AttachmentRow {
  pk: number;
  id: string | null;
  uti: string | null;
  title: string | null;
  parentPk: number | null;
  parentUti: string | null;
  noteId: string;
  noteCreated: number | null;
  account: string | null;
  mediaId: string | null;
  filename: string | null;
  generation: string | null;
  pdfGeneration: string | null;
  imageGeneration: string | null;
  transcriptBytes: number | null;
}

/** SQL that keeps the notes this source reads: neither deleted, nor in the trash, nor locked. */
export function liveNoteFilter(cols: NotesSchemaColumns, note: string, folder: string): string {
  return `(${note}.${cols.markedForDeletion} != 1 OR ${note}.${cols.markedForDeletion} IS NULL)
    AND (${folder}.ZIDENTIFIER NOT LIKE 'Trash%' OR ${folder}.ZIDENTIFIER IS NULL)
    AND (${note}.${cols.isPasswordProtected} != 1 OR ${note}.${cols.isPasswordProtected} IS NULL)`;
}

/** An attachment of a note, before its file is looked for. */
export interface NoteAttachment {
  noteId: string;
  id: string;
  name: string;
  noteCreated: number | null;
  account: string | null;
  /** Rows whose files make up this attachment. */
  rows: AttachmentRow[];
  transcript?: AppleAttachment["transcript"];
}

/**
 * The attachments of every note this source reads, or of the notes given,
 * those of the latest edited note first.
 */
export function listNoteAttachments(
  db: Db,
  cols: NotesSchemaColumns,
  { entity, columns }: NoteAttachmentSchema,
  notePks?: readonly number[],
): NoteAttachment[] {
  const column = (row: string, name: string): string =>
    columns.has(name) ? `${row}.${name}` : "NULL";
  const firstOf = (row: string, names: string[]): string =>
    `COALESCE(${[...names.filter((name) => columns.has(name)).map((name) => `${row}.${name}`), "NULL", "NULL"].join(", ")})`;
  const generations = [...columns].filter((name) => /^ZGENERATION\d*$/.test(name)).sort();
  const parent = column("a", "ZPARENTATTACHMENT");
  const rows = db
    .prepare(
      `SELECT
         a.Z_PK AS pk,
         a.ZIDENTIFIER AS id,
         a.ZTYPEUTI AS uti,
         ${firstOf("a", ["ZUSERTITLE", "ZTITLE"])} AS title,
         ${parent} AS parentPk,
         p.ZTYPEUTI AS parentUti,
         n.ZIDENTIFIER AS noteId,
         n.${cols.creationDate} AS noteCreated,
         account.ZIDENTIFIER AS account,
         m.ZIDENTIFIER AS mediaId,
         m.ZFILENAME AS filename,
         ${firstOf("m", generations)} AS generation,
         ${column("a", "ZFALLBACKPDFGENERATION")} AS pdfGeneration,
         ${column("a", "ZFALLBACKIMAGEGENERATION")} AS imageGeneration,
         ${columns.has("ZMERGEABLEDATA1") ? "length(a.ZMERGEABLEDATA1)" : "NULL"} AS transcriptBytes
       FROM ZICCLOUDSYNCINGOBJECT AS a
       LEFT JOIN ZICCLOUDSYNCINGOBJECT AS p ON p.Z_PK = ${parent}
       INNER JOIN ZICCLOUDSYNCINGOBJECT AS n ON n.Z_PK = COALESCE(a.ZNOTE, p.ZNOTE)
       INNER JOIN ZICNOTEDATA AS d ON d.Z_PK = n.ZNOTEDATA
       LEFT JOIN ZICCLOUDSYNCINGOBJECT AS folder ON folder.Z_PK = n.ZFOLDER
       LEFT JOIN ZICCLOUDSYNCINGOBJECT AS account ON account.Z_PK = n.${cols.account}
       LEFT JOIN ZICCLOUDSYNCINGOBJECT AS m ON m.Z_PK = a.ZMEDIA
       WHERE a.Z_ENT = ?
         AND ${liveNoteFilter(cols, "n", "folder")}
         AND COALESCE(a.${cols.markedForDeletion}, 0) != 1
         AND COALESCE(p.${cols.markedForDeletion}, 0) != 1
         AND COALESCE(a.${cols.isPasswordProtected}, 0) != 1
         ${notePks ? `AND n.Z_PK IN (${notePks.map(Number).join(",")})` : ""}
       ORDER BY n.${cols.modificationDate} DESC, a.Z_PK`,
    )
    .all(entity) as AttachmentRow[];

  const takes = new Map<number, AttachmentRow[]>();
  for (const row of rows) {
    if (row.parentPk !== null && isAudio(row.parentUti)) {
      takes.set(row.parentPk, [...(takes.get(row.parentPk) ?? []), row]);
    }
  }
  return rows.flatMap((row) => {
    const attachment = describeAttachment(db, row, takes.get(row.pk) ?? []);
    return attachment ? [attachment] : [];
  });
}

function isAudio(uti: string | null): boolean {
  return uti !== null && (/audio(?!visual)/.test(uti) || mimeTypeForUti(uti).startsWith("audio/"));
}

function describeAttachment(
  db: Db,
  row: AttachmentRow,
  takes: AttachmentRow[],
): NoteAttachment | null {
  const { id, uti, parentUti } = row;
  if (!isPlainName(id) || !uti || NOT_A_FILE.test(uti)) return null;
  // A take belongs to its recording, and a page to the scan that is rendered whole.
  if (parentUti && (isAudio(parentUti) || SCAN.test(parentUti))) return null;
  const base = { noteId: row.noteId, id, noteCreated: row.noteCreated, account: row.account };
  if (isAudio(uti)) {
    // The recording's own file holds all of it; without one, its takes do.
    const rows = row.mediaId === null && takes.length > 0 ? takes : [row];
    return {
      ...base,
      name: row.title ?? rows[0].title ?? rows[0].filename ?? "Recording",
      rows,
      ...(row.transcriptBytes
        ? { transcript: { bytes: row.transcriptBytes, read: () => readTranscript(db, row.pk) } }
        : {}),
    };
  }
  if (SCAN.test(uti)) {
    // A PDF without a name of its own carries this placeholder as its title.
    const title = row.title === "(untitled)" ? null : row.title;
    const kind = uti.endsWith(".pdf") ? "PDF" : "Scan";
    return { ...base, name: title ?? row.filename ?? kind, rows: [row] };
  }
  if (DRAWING.test(uti)) return { ...base, name: row.title ?? "Drawing", rows: [row] };
  if (row.mediaId === null && mimeTypeForUti(uti) === "") return null;
  return { ...base, name: row.filename ?? row.title ?? "Attachment", rows: [row] };
}

function readTranscript(db: Db, pk: number): string | null {
  const row = db
    .prepare("SELECT ZMERGEABLEDATA1 AS data FROM ZICCLOUDSYNCINGOBJECT WHERE Z_PK = ?")
    .get(pk) as { data: Buffer | null } | undefined;
  return row?.data ? decodeNoteTranscript(row.data) : null;
}

/** Say where each attachment's files would be in the container. */
export async function locateNoteAttachments(
  containerDir: string,
  attachments: readonly NoteAttachment[],
  isEligible: (noteCreated: number | null) => boolean,
): Promise<AppleAttachment[]> {
  const { names: accounts, denied } = await listFolder(join(containerDir, "Accounts"));
  const previews = new Map<string, Map<string, string[]>>();
  const located: AppleAttachment[] = [];
  for (const attachment of attachments) {
    // Ids are unique, so looking in every account finds the same file even
    // where the note's account is not the one recorded.
    const own = accounts.filter((name) => name === attachment.account);
    const roots = [...own, ...accounts.filter((name) => name !== attachment.account)]
      .map((name) => `Accounts/${name}/`)
      .concat("");
    const files: FileLocation[][] = [];
    for (const row of attachment.rows) {
      const locations = roots.flatMap((root) => storedLocations(row, root));
      if (onlyAsPreview(row)) {
        for (const root of roots) {
          let index = previews.get(root);
          if (!index) previews.set(root, (index = await indexPreviews(containerDir, root)));
          locations.push(...(await previewLocations(containerDir, root, index.get(row.id!) ?? [])));
        }
      }
      files.push(locations);
    }
    located.push({
      parentId: attachment.noteId,
      id: attachment.id,
      name: attachment.name,
      files,
      ...(denied ? { denied } : {}),
      eligible: isEligible(attachment.noteCreated),
      ...(attachment.transcript ? { transcript: attachment.transcript } : {}),
    });
  }
  return located;
}

/** Where a row's file, or Notes' own rendering of it, is under one account. */
function storedLocations(row: AttachmentRow, root: string): FileLocation[] {
  const { id, uti, mediaId, filename } = row;
  const locations: FileLocation[] = [];
  const add = (mimeType: string, ...parts: (string | null)[]): void => {
    if (parts.every(isPlainName)) locations.push({ path: root + parts.join("/"), mimeType });
  };
  if (uti && SCAN.test(uti)) {
    add("application/pdf", "FallbackPDFs", id, row.pdfGeneration, "FallbackPDF.pdf");
    add("application/pdf", "FallbackPDFs", `${id}.pdf`);
  }
  if (uti && DRAWING.test(uti)) {
    for (const ext of ["png", "jpeg", "jpg"]) {
      const mimeType = resolveEffectiveMimeType(`image.${ext}`, "");
      add(mimeType, "FallbackImages", id, row.imageGeneration, `FallbackImage.${ext}`);
      add(mimeType, "FallbackImages", `${id}.${ext}`);
    }
  }
  const mimeType = resolveEffectiveMimeType(filename, mimeTypeForUti(uti));
  add(mimeType, "Media", mediaId, row.generation, filename);
  add(mimeType, "Media", mediaId, filename);
  return locations;
}

/**
 * Whether Notes names no better file than a thumbnail. Where it does name one,
 * a thumbnail is not read in its place: another Mac may hold the real file,
 * and this one's reading would replace that.
 */
function onlyAsPreview(row: AttachmentRow): boolean {
  if (row.mediaId !== null || !row.uti) return false;
  if (SCAN.test(row.uti)) return row.pdfGeneration === null;
  if (DRAWING.test(row.uti)) return row.imageGeneration === null;
  return row.parentUti === "com.apple.notes.gallery";
}

const UUID_LENGTH = 36;

/** The entries of an account's `Previews`, by the attachment each belongs to. */
async function indexPreviews(containerDir: string, root: string): Promise<Map<string, string[]>> {
  const index = new Map<string, string[]>();
  for (const name of (await listFolder(join(containerDir, root, "Previews"))).names) {
    const id = name.slice(0, UUID_LENGTH);
    index.set(id, [...(index.get(id) ?? []), name]);
  }
  return index;
}

/**
 * The thumbnails of one attachment, largest first. Each is an image file, or a
 * folder of numbered versions that hold one.
 */
async function previewLocations(
  containerDir: string,
  root: string,
  names: string[],
): Promise<FileLocation[]> {
  const locations: FileLocation[] = [];
  const bySize = [...names].sort((a, b) => pixels(b) - pixels(a) || (a < b ? -1 : 1));
  for (const name of bySize) {
    const path = `${root}Previews/${name}`;
    const mimeType = resolveEffectiveMimeType(name, "");
    if (mimeType) {
      locations.push({ path, mimeType });
      continue;
    }
    const versions = (await listFolder(join(containerDir, path))).names.sort(
      (a, b) => parseInt(b, 10) - parseInt(a, 10),
    );
    for (const version of versions) {
      locations.push({ path: `${path}/${version}/Preview.png`, mimeType: "image/png" });
    }
  }
  return locations;
}

/** The size a thumbnail's name states: `<attachment>-<scale>-<width>x<height>-<appearance>`. */
function pixels(name: string): number {
  const size = /-(\d{1,6})x(\d{1,6})(?=-|\.|$)/.exec(name.slice(UUID_LENGTH));
  return size ? Number(size[1]) * Number(size[2]) : 0;
}

/** Show each attachment in a note's text by its name instead of its id. */
export function nameAttachments(content: string, names: ReadonlyMap<string, string>): string {
  if (names.size === 0) return content;
  return content.replace(/\[attachment: ([^\]\n]+)\]/g, (marker, id: string) => {
    const name = names
      .get(id)
      ?.replace(/[[\]\s]+/g, " ")
      .trim();
    return name ? `[attachment: ${name}]` : marker;
  });
}
