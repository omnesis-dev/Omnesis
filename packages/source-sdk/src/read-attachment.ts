// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  isPictureMimeType,
  isStillMimeType,
  isVideoMimeType,
  type AttachmentExtractFn,
  type AttachmentExtractionConfig,
  type ExtractionResult,
} from "@omnesis/core";
import type { DocumentInput, ResyncContent } from "@omnesis/types";
import type { SourcePictures } from "./source-host.js";

/** A read that is over, so a source does not try the video again for its text. */
const NO_TEXT_IN_VIDEO: ExtractionResult = { text: "", truncated: false, noText: true };

export interface AttachmentRead {
  /** What the extractor returned; null when nothing could be read. */
  result: ExtractionResult | null;
  /**
   * The attachment is a picture, video or PDF that held no readable text and is worth a
   * document of its own, holding a line that says what it is
   * (`buildMediaAttachmentDocument`).
   */
  describe: boolean;
}

/**
 * Read an attachment's text and, when it is a picture, a video or a PDF, hand
 * it to the host for its small copy. No text is looked for in a video.
 *
 * `externalId` is the id the attachment's document has or would have. Without
 * `pictures` this is the extraction alone. An extractor that throws throws
 * from here, before the picture is considered, so a page that will be read
 * again leaves nothing behind.
 *
 * With `copyOnly`, as a resync limited to pictures asks, the text is not read:
 * the picture is handed over as one whose reading failed, so it is described
 * only where no document holds more.
 */
export async function readAttachmentWithPicture(
  host: { extractAttachment: AttachmentExtractFn; pictures?: SourcePictures },
  attachment: {
    externalId: string;
    data: Uint8Array;
    /** May carry parameters, such as a text part's charset. */
    mimeType: string;
    maxTextLength: number;
    inline?: boolean;
    copyOnly?: boolean;
  },
): Promise<AttachmentRead> {
  const { externalId, data, mimeType, maxTextLength } = attachment;
  const inline = attachment.inline ? { inline: true } : {};
  if (attachment.copyOnly) {
    const describe =
      (await host.pictures?.consider({ externalId, data, mimeType, ...inline, read: "failed" })) ??
      false;
    return { result: null, describe };
  }
  if (!host.pictures || !(isPictureMimeType(mimeType) || isStillMimeType(mimeType))) {
    return {
      result: await host.extractAttachment(data, mimeType, { maxTextLength }),
      describe: false,
    };
  }
  const result = isVideoMimeType(mimeType)
    ? NO_TEXT_IN_VIDEO
    : await host.extractAttachment(data, mimeType, { maxTextLength, reportUnconfigured: true });
  const describe = await host.pictures.consider({
    externalId,
    data,
    mimeType,
    ...inline,
    // With nothing configured to read it, whether it holds text is not known.
    read: result === null || result.noExtractor ? "failed" : result.noText ? "no-text" : "text",
  });
  // Nothing configured to read it is, to a source, a read that gave nothing.
  return { result: result?.noExtractor ? null : result, describe };
}

/**
 * An item's attachment documents: the ones holding text, then each described
 * picture once, unless a document holding text has the same id.
 *
 * Two attachments with one name, size and type share an id until text is read
 * from the first, so without this a page could carry both a description and
 * the text it stands in for.
 */
export function withDescribedPictures(
  read: readonly DocumentInput[],
  described: readonly DocumentInput[],
): DocumentInput[] {
  const documents = [...read];
  const ids = new Set(documents.map((doc) => doc.externalId));
  for (const doc of described) {
    if (ids.has(doc.externalId)) continue;
    ids.add(doc.externalId);
    documents.push(doc);
  }
  return documents;
}

/**
 * Whether a resync limited to `content` can bring this source anything. With
 * attachments not read, or no copies kept, it ends at once instead of walking
 * the whole history for nothing.
 */
export function canReadContent(
  content: ResyncContent,
  host: {
    attachmentConfig: AttachmentExtractionConfig;
    extractAttachment?: AttachmentExtractFn;
    pictures?: SourcePictures;
  },
): boolean {
  if (!host.attachmentConfig.enabled || !host.extractAttachment) return false;
  return content !== "pictures" || host.pictures !== undefined;
}
