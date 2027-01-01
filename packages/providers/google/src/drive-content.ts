// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Reading the content of one Drive file: the export of a Google document, the
 * bytes of a text file, the text of anything the attachment pipeline reads.
 * The Drive source and the files attached to calendar events both read here.
 */

import { createLogger, shouldExtractAttachment } from "@omnesis/core";
import { readAttachmentWithPicture } from "@omnesis/source-sdk";
import {
  DRIVE_EXPORT_MAP,
  DRIVE_MAX_CONTENT_SIZE,
  DRIVE_TEXT_MIME_PREFIXES,
  DRIVE_TEXT_MIME_TYPES,
} from "./constants.js";
import { googleApiErrorReasons, googleApiStatus } from "./api-error.js";
import { readGoogleDownload } from "./download-response.js";
import type {
  AttachmentExtractFn,
  AttachmentExtractionConfig,
  ExtractionResult,
} from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { drive_v3 } from "googleapis";

const log = createLogger("source:google-drive");

/** What reading a Drive file needs besides the file. */
export interface DriveContentReader {
  drive: drive_v3.Drive;
  attachmentConfig: AttachmentExtractionConfig;
  extractAttachment?: AttachmentExtractFn;
  pictures?: SourcePictures;
}

/**
 * A file's text; `"picture"` for one that held none and is still worth a
 * document, `"failed"` for one that could not be read, null for one of a type
 * that is not read.
 */
export type DriveFileContent = ExtractionResult | "too-large" | "picture" | "failed" | null;

export function isTextMimeType(mimeType: string): boolean {
  if (DRIVE_TEXT_MIME_TYPES.has(mimeType)) return true;
  return DRIVE_TEXT_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
}

/** The most bytes a file read as text, or exported to it, may weigh. */
export function textByteCeiling(config: AttachmentExtractionConfig): number {
  return Math.max(DRIVE_MAX_CONTENT_SIZE, config.maxSizeBytes);
}

/**
 * Whether Drive refused a `files.export` because the exported content would
 * exceed the size the API exports (`exportSizeLimitExceeded`, a 403).
 */
export function isExportTooLargeError(error: unknown): boolean {
  return (
    googleApiStatus(error) === 403 &&
    googleApiErrorReasons(error).includes("exportSizeLimitExceeded")
  );
}

/**
 * Read one file. Whatever Drive or the extractor throws is thrown from here;
 * the caller decides what a failure means for the item it is reading.
 */
export async function readDriveFileContent(
  reader: DriveContentReader,
  file: {
    fileId: string;
    mimeType: string;
    /** The size Drive lists, in bytes; null for a Google document, which has none. */
    size: number | null;
    /** The id the document holding this content has or would have. */
    externalId: string;
  },
  options: { copyOnly?: boolean; signal?: AbortSignal } = {},
): Promise<DriveFileContent> {
  const { drive, attachmentConfig: config, extractAttachment, pictures } = reader;
  const { fileId, mimeType } = file;
  const request = {
    responseType: "stream" as const,
    ...(options.signal ? { signal: options.signal } : {}),
  };
  const download = () =>
    drive.files.get({ fileId, alt: "media", supportsAllDrives: true }, request);

  const exportMimeType = DRIVE_EXPORT_MAP[mimeType];
  if (exportMimeType || isTextMimeType(mimeType)) {
    const res = exportMimeType
      ? await drive.files.export({ fileId, mimeType: exportMimeType }, request)
      : await download();
    const bytes = await readGoogleDownload(res.data, textByteCeiling(config));
    if (bytes === null) return "too-large";
    return { text: new TextDecoder().decode(bytes), truncated: false };
  }

  // Binary files (PDF, Office, EML, …) go through the shared
  // attachment-extraction pipeline when it is available and the type is
  // allowlisted.
  if (!extractAttachment || !config.enabled) return null;
  const check = shouldExtractAttachment(mimeType, file.size, config);
  if (!check.extract) return check.reason === "too-large" ? "too-large" : null;

  // Bounded by the bytes that arrive: the listed size can describe an earlier
  // version of the file than the one downloaded.
  const bytes = await readGoogleDownload((await download()).data, config.maxSizeBytes);
  if (bytes === null) return "too-large";
  if (bytes.length === 0) {
    // Drive sometimes returns empty bytes for files that are listed in
    // metadata but have no usable payload (e.g. uploaded as zero-byte
    // stubs, in-flight uploads, or rare quirks of the Drive API). Don't
    // pass empty bytes downstream — extractors log noisy "0 bytes"
    // failures that look like a download bug. Treat as extraction failure.
    log.debug(
      `Drive file ${fileId} (${mimeType}, advertised ${file.size} bytes) returned empty bytes — treating as failed extraction`,
    );
    return "failed";
  }
  const { result, describe } = await readAttachmentWithPicture(
    { extractAttachment, pictures },
    {
      externalId: file.externalId,
      data: bytes,
      mimeType,
      maxTextLength: config.maxTextLength,
      copyOnly: options.copyOnly,
    },
  );
  if (describe) return "picture";
  return result ?? (options.copyOnly ? null : "failed");
}
