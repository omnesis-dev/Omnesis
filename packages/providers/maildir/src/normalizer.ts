// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One parsed message, and the folders and flags it has across the tree, as the
 * documents Omnesis stores: the email itself and one child per attachment
 * whose text was extracted, or that is a picture worth keeping without any.
 */

import {
  attachmentDocumentIds,
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  describeMessagePicture,
  isShownInline,
  computeContentHash,
  createLogger,
  deriveAttachmentStableId,
  extractSchemaOrgDatesFromHtml,
  formatAttachmentMarkers,
  htmlToMarkdown,
  isAutomatedSenderAddress,
  isAutoSubmittedGenerated,
  mailHeaderRelevancePenalty,
  mailPeopleMentions,
  isFileOfContent,
  resolveEffectiveMimeType,
  shouldExtractAttachment,
} from "@omnesis/core";
import { readAttachmentWithPicture, withDescribedPictures } from "@omnesis/source-sdk";
import {
  continuationExternalIds,
  isTransientSyncError,
  renderTextParts,
  SyncError,
} from "@omnesis/types";
import type {
  AttachmentExtractionConfig,
  AttachmentExtractFn,
  AttachmentInfo,
  ExtractionResult,
  MailAddress,
} from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { DocumentInput, ProviderId, ResyncContent, SourceId, TextPart } from "@omnesis/types";
import type { EmittedAttachment } from "./index-store.js";
import type { ParsedAttachment, ParsedMessage } from "./message.js";

const log = createLogger("source:maildir");

/**
 * The most body text one document carries. A longer body continues in
 * further documents, so nothing of it is left out of the index.
 */
export const MAX_BODY_CHARS = 512 * 1024;
const MAX_PEOPLE_PER_MESSAGE = 1_000;
/** Addresses shown per header line; a message to a large list names the rest by count. */
const MAX_SHOWN_ADDRESSES = 50;
/** Thread references kept; the root is the first, and it is the one threading reads. */
const MAX_REFERENCES = 50;

/** Where a message lives in the tree, gathered over every copy of it. */
export interface MessagePlacement {
  key: string;
  /** The tags the folders holding a copy give it (see `folderTag`), sorted. */
  folders: string[];
  /** Whether any of those folders holds sent mail. */
  sent: boolean;
  /** Whether any copy is flagged (starred). */
  flagged: boolean;
  /** Whether any copy has been replied to. */
  answered: boolean;
  /** When the message was sent, from the header scan; the fallback when the parse finds no date. */
  dateMs: number;
}

export interface NormalizeContext {
  sourceId: SourceId;
  providerId: ProviderId;
  attachmentConfig: AttachmentExtractionConfig;
  extractAttachment?: AttachmentExtractFn;
  /** Where pictures are handed for their small copies; see `SourcePictures`. */
  pictures?: SourcePictures;
}

export interface NormalizedMessage {
  /** The message's own documents, one per part of its body, then every part of each extracted attachment. */
  documents: DocumentInput[];
  /** How many documents the body took. */
  parts: number;
  /** Whether the file was larger than the parse reads, so its attachments were left out. */
  oversized: boolean;
  /** The attachments as emitted; the snapshot names the child documents they made. */
  attachments: EmittedAttachment[];
}

function attachmentsEnabled(ctx: NormalizeContext): boolean {
  return ctx.attachmentConfig.enabled && ctx.extractAttachment !== undefined;
}

/**
 * Every document a message was last emitted as: each part of its body, then
 * each part of every extracted attachment.
 */
export function emittedDocumentIds(
  key: string,
  emitted: { parts?: number; attachments: readonly EmittedAttachment[] },
): string[] {
  return [
    ...continuationExternalIds(key, emitted.parts ?? 1),
    ...attachmentChildIds(key, emitted.attachments),
  ];
}

/**
 * The child documents a message's emitted attachments made: every part of each
 * extracted attachment, each picture described without text, and what an
 * earlier read made of one that could not be read again.
 */
function attachmentChildIds(key: string, attachments: readonly EmittedAttachment[]): string[] {
  return attachments
    .filter((a) => attachmentDocumentCount(a) > 0)
    .flatMap((a) => attachmentDocumentIds(key, a.stableId, attachmentDocumentCount(a)));
}

/** How many documents the gateway may hold for an attachment. */
function attachmentDocumentCount(attachment: EmittedAttachment): number {
  const made = attachment.info.extracted || attachment.described ? (attachment.parts ?? 1) : 0;
  return Math.max(made, attachment.earlierDocuments ?? 0);
}

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: "\u00a0",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  eacute: "é",
  egrave: "è",
  agrave: "à",
  ccedil: "ç",
  euro: "€",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  hellip: "…",
  ndash: "–",
  mdash: "—",
};

/**
 * Tidy the text a message is read as: HTML entities decoded, and runs of blank
 * lines cut to one. Mailers that build the plain-text part from HTML often
 * leave `&nbsp;` and `&#8217;` in it, and layout tables leave dozens of empty
 * lines; neither is text anyone wrote, and both get in the way of search.
 */
function tidyBody(text: string): string {
  const decoded = text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name.startsWith("#")) {
      const code =
        name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : entity;
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
  });
  return decoded.replace(/[ \t\u00a0]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
}

function countReplacements(text: string): number {
  return text.match(/\uFFFD/g)?.length ?? 0;
}

/** A plain-text part shorter than this may be a stand-in for the HTML one. */
const STUB_TEXT_CHARS = 400;

/** Whether a "plain text" part is really markup: several tags a person would not type. */
function looksLikeHtml(text: string): boolean {
  if (!/<(html|body|div|table|p|br|span|td)\b/i.test(text)) return false;
  return (text.match(/<\/?[a-z][a-z0-9]*\b[^>]*>/gi)?.length ?? 0) >= 5;
}

/**
 * The text a message is read as.
 *
 * The plain-text part when it carries the message, since it is what the sender
 * wrote for reading as text. Two kinds of mail break that: a newsletter whose
 * plain part is a one-line stand-in ("view this email in your browser") while
 * the HTML holds everything, and a sender that put markup in the plain part.
 * The first is read from its HTML when that says much more; the second is
 * converted as the HTML it is.
 */
function messageBody(message: ParsedMessage): string {
  const text = message.text?.trim() ?? "";
  const html = () => (message.html ? htmlToMarkdown(message.html).trim() : "");
  if (!text) return html();
  // A text part whose charset was declared wrong decodes into replacement
  // characters; the HTML part of the same message is often labelled right.
  if (text.includes("\uFFFD") && message.html) {
    const fromHtml = html();
    if (countReplacements(fromHtml) < countReplacements(text)) return fromHtml;
  }
  if (looksLikeHtml(text)) return htmlToMarkdown(text).trim();
  if (text.length < STUB_TEXT_CHARS && message.html) {
    const fromHtml = html();
    if (fromHtml.length > Math.max(STUB_TEXT_CHARS, text.length * 3)) return fromHtml;
  }
  return message.text ?? "";
}

function formatAddresses(addresses: MailAddress[]): string[] {
  const shown = addresses
    .slice(0, MAX_SHOWN_ADDRESSES)
    .map((a) => (a.name ? `${a.name} <${a.address}>` : a.address));
  const rest = addresses.length - shown.length;
  return rest > 0 ? [...shown, `and ${rest} more`] : shown;
}

function computeRelevanceScore(message: ParsedMessage, placement: MessagePlacement): number {
  let score = 0.5;
  if (placement.sent) score += 0.4;
  if (placement.flagged) score += 0.15;
  if (placement.folders.includes("IMPORTANT")) score += 0.15;
  score += mailHeaderRelevancePenalty(message);
  return Math.max(0, Math.min(1, score));
}

async function extractOne(
  attachment: ParsedAttachment,
  mimeType: string,
  ctx: NormalizeContext,
  child: { messageKey: string; stableId: string; inline: boolean; copyOnly?: boolean },
): Promise<{ info: AttachmentInfo; result?: ExtractionResult; describe?: boolean }> {
  const base = { filename: attachment.filename, mimeType, size: attachment.size };
  try {
    const { result, describe } = await readAttachmentWithPicture(
      { extractAttachment: ctx.extractAttachment!, pictures: ctx.pictures },
      {
        externalId: attachmentDocumentIds(child.messageKey, child.stableId)[0]!,
        data: attachment.content,
        mimeType,
        maxTextLength: ctx.attachmentConfig.maxTextLength,
        inline: child.inline,
        copyOnly: child.copyOnly,
      },
    );
    if (result?.noText) return { info: { ...base, extracted: false, reason: "no-text" }, describe };
    if (result) return { info: { ...base, extracted: true }, result };
    return { info: { ...base, extracted: false, reason: "extraction-failed" }, describe };
  } catch (error) {
    // Extraction runs on the host; a typed or transient failure there is
    // infrastructure, and failing the page retries it. Recording it as this
    // attachment's permanent failure would never read it again.
    if (error instanceof SyncError || isTransientSyncError(error)) throw error;
    log.warn(
      `Failed to extract attachment ${attachment.filename}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { info: { ...base, extracted: false, reason: "extraction-failed" } };
  }
}

/**
 * Whether an attachment's extraction failed in a way a later try may not: the
 * extractor, or the OCR backend behind it, gave nothing back. A type or size
 * the settings exclude, or a picture that holds no text, is settled.
 */
function isRetryableFailure(attachment: EmittedAttachment): boolean {
  return !attachment.info.extracted && attachment.info.reason === "extraction-failed";
}

/**
 * Build a message's documents.
 *
 * `reuse` is what was last emitted for its attachments, passed when the
 * settings that decide attachment documents have not changed since. Each
 * attachment that was settled keeps its marker and is not extracted again —
 * starring or archiving a message does not re-run text extraction or OCR on
 * what is attached to it, and child documents already made are left as they
 * are. An attachment whose extraction failed is tried again.
 *
 * `earlier` is what was last emitted for them under any settings. An
 * attachment read again without result keeps the documents it names.
 */
export async function normalizeMessage(
  message: ParsedMessage,
  placement: MessagePlacement,
  ctx: NormalizeContext,
  reuse?: readonly EmittedAttachment[],
  earlier: readonly EmittedAttachment[] = reuse ?? [],
): Promise<NormalizedMessage> {
  const recorded: EmittedAttachment[] = [];
  const extracted: ExtractedAttachment[] = [];
  const described: DescribedAttachment[] = [];
  const reused = new Map((reuse ?? []).map((a) => [a.stableId, a]));
  const earlierDocuments = new Map(earlier.map((a) => [a.stableId, attachmentDocumentCount(a)]));
  if (attachmentsEnabled(ctx)) {
    for (const attachment of message.attachments) {
      // The real type when the sender labelled the part generically.
      const mimeType = resolveEffectiveMimeType(attachment.filename, attachment.mimeType);
      const stableId = deriveAttachmentStableId(attachment.filename, attachment.size, mimeType);
      const previous = reused.get(stableId);
      if (previous && !isRetryableFailure(previous)) {
        recorded.push(previous);
        continue;
      }
      const check = shouldExtractAttachment(mimeType, attachment.size, ctx.attachmentConfig);
      if (!check.extract) {
        recorded.push({
          stableId,
          info: {
            filename: attachment.filename,
            mimeType,
            size: attachment.size,
            extracted: false,
            reason: check.reason,
          },
        });
        continue;
      }
      const { info, result, describe } = await extractOne(attachment, mimeType, ctx, {
        messageKey: placement.key,
        stableId,
        inline: isShownInline(attachment.contentId, message.html),
      });
      const emitted: EmittedAttachment = { stableId, info };
      recorded.push(emitted);
      const standing = earlierDocuments.get(stableId) ?? 0;
      if (!result && standing > 0) emitted.earlierDocuments = standing;
      if (result) {
        extracted.push({ attachment, mimeType, result, emitted });
      } else if (describe || previous?.described) {
        // One described before stays so while its text still cannot be read.
        info.attachmentId = stableId;
        emitted.described = true;
        described.push({ attachment, mimeType });
      }
    }
  }
  const messageDocs = messageDocuments(
    message,
    placement,
    ctx,
    recorded.map((a) => a.info),
  );
  return {
    parts: messageDocs.length,
    oversized: message.oversized,
    documents: [...messageDocs, ...childDocuments(messageDocs[0], extracted, described)],
    attachments: recorded,
  };
}

/** The message's own documents, one per part of its body, saying what became of its attachments. */
function messageDocuments(
  message: ParsedMessage,
  placement: MessagePlacement,
  ctx: NormalizeContext,
  attachmentInfos: AttachmentInfo[],
): [DocumentInput, ...DocumentInput[]] {
  const title = message.subject || "(no subject)";
  const body = tidyBody(messageBody(message));
  const date = message.date ?? new Date(placement.dateMs);
  const createdAt = date.toISOString();
  const automatedSender =
    isAutoSubmittedGenerated(message.autoSubmitted) ||
    isAutomatedSenderAddress(message.from[0]?.address ?? "");
  const schemaDates = message.html ? extractSchemaOrgDatesFromHtml(message.html) : {};
  const threadId = message.references[0] ?? message.inReplyTo ?? message.messageId ?? placement.key;
  const people = mailPeopleMentions(message, body, MAX_PEOPLE_PER_MESSAGE);

  const from = formatAddresses(message.from);
  const to = formatAddresses(message.to);
  const cc = formatAddresses(message.cc);
  // Only absent header lines are dropped. The blank line before the rule is
  // kept: without it Markdown reads the line above `---` as a heading.
  const headerLines = [
    from.length ? `**From:** ${from.join(", ")}` : undefined,
    to.length ? `**To:** ${to.join(", ")}` : undefined,
    cc.length ? `**Cc:** ${cc.join(", ")}` : undefined,
    `**Date:** ${createdAt}`,
  ].filter((line): line is string => line !== undefined);
  const partTitle = (part: number, parts: number): string =>
    part === 1 ? title : `${title} (part ${part} of ${parts})`;
  const rendered = renderTextParts({
    externalId: placement.key,
    maxChars: MAX_BODY_CHARS,
    body,
    header: (part, parts) =>
      [`# ${partTitle(part, parts)}`, "", ...headerLines, "", "---", "", ""].join("\n"),
    // The attachment markers belong to the message once, with the list in
    // the first part's metadata.
    footer: (part) =>
      part === 1 && attachmentInfos.length > 0 ? formatAttachmentMarkers(attachmentInfos) : "",
  });

  const partDoc = ({
    externalId,
    content,
    continuation,
    part,
    parts,
  }: TextPart): DocumentInput => ({
    providerId: ctx.providerId,
    sourceId: ctx.sourceId,
    externalId,
    title: partTitle(part, parts),
    content,
    contentHash: computeContentHash(content),
    ...(continuation ? { continuation } : {}),
    metadata: {
      tags: placement.folders,
      documentType: "email",
      relevanceScore: computeRelevanceScore(message, placement),
      ...(message.listUnsubscribe ? { bulkMail: true } : {}),
      ...(automatedSender ? { automatedSender: true } : {}),
      ...(schemaDates.scheduledAt ? { scheduledAt: schemaDates.scheduledAt } : {}),
      ...(schemaDates.dueAt ? { dueAt: schemaDates.dueAt } : {}),
      people,
      extra: {
        internetMessageId: message.messageId,
        inReplyTo: message.inReplyTo,
        references:
          message.references.length > 0 ? message.references.slice(0, MAX_REFERENCES) : undefined,
        threadId,
        ...(placement.flagged ? { flagged: true } : {}),
        ...(placement.answered ? { answered: true } : {}),
        truncated: message.oversized,
        ...(part === 1 && attachmentInfos.length > 0 ? { attachments: attachmentInfos } : {}),
      },
    },
    sourceCreatedAt: createdAt,
    sourceUpdatedAt: createdAt,
  });
  return rendered.map(partDoc) as [DocumentInput, ...DocumentInput[]];
}

/** An attachment whose text was read. */
interface ExtractedAttachment {
  attachment: ParsedAttachment;
  mimeType: string;
  result: ExtractionResult;
  emitted: EmittedAttachment;
}

/** A picture with a document though no text was read from it. */
interface DescribedAttachment {
  attachment: ParsedAttachment;
  mimeType: string;
}

/** The documents of a message's attachments, hanging under its first document. */
function childDocuments(
  emailDoc: DocumentInput,
  extracted: readonly ExtractedAttachment[],
  described: readonly DescribedAttachment[],
): DocumentInput[] {
  const attachmentDocs = extracted.flatMap(({ attachment, mimeType, result, emitted }) => {
    const children = buildAttachmentDocuments(emailDoc, attachment.filename, result, {
      mimeType,
      sizeBytes: attachment.size,
    });
    // Recorded so the snapshot names every part until the message is emitted again.
    if (children.length > 1) emitted.parts = children.length;
    return children;
  });
  const describedDocs = described.map(({ attachment, mimeType }) =>
    buildMediaAttachmentDocument(emailDoc, attachment.filename, {
      mimeType,
      sizeBytes: attachment.size,
      description: describeMessagePicture(emailDoc, mimeType),
    }),
  );
  return withDescribedPictures(attachmentDocs, describedDocs);
}

/** Whether what was emitted for an attachment says it is a picture, or a PDF. */
export function isAttachmentOf({ info }: EmittedAttachment, content: ResyncContent): boolean {
  return isFileOfContent(info.mimeType, content);
}

/**
 * Read a message's pictures, or its PDFs, again and build their documents
 * alone. A picture is handed over for its small copy and its text is not read.
 *
 * `emitted` is what was last emitted for the message's attachments. When this
 * read added something, the answer holds it twice: `named` is what was known
 * before, naming the new documents too, and `attachments` is with them read.
 * An attachment read without result keeps what it had.
 */
export async function readAttachmentsOfContent(
  message: ParsedMessage,
  placement: MessagePlacement,
  ctx: NormalizeContext,
  content: ResyncContent,
  emitted: readonly EmittedAttachment[],
): Promise<{
  documents: DocumentInput[];
  recorded?: { named: EmittedAttachment[]; attachments: EmittedAttachment[] };
  failed: number;
}> {
  const attachments = new Map(emitted.map((a) => [a.stableId, a]));
  const extracted: ExtractedAttachment[] = [];
  const described: DescribedAttachment[] = [];
  let failed = 0;
  for (const attachment of message.attachments) {
    const mimeType = resolveEffectiveMimeType(attachment.filename, attachment.mimeType);
    if (!isFileOfContent(mimeType, content)) continue;
    const stableId = deriveAttachmentStableId(attachment.filename, attachment.size, mimeType);
    const before = attachments.get(stableId);
    if (!before) continue;
    if (!shouldExtractAttachment(mimeType, attachment.size, ctx.attachmentConfig).extract) {
      failed++;
      continue;
    }
    const { info, result, describe } = await extractOne(attachment, mimeType, ctx, {
      messageKey: placement.key,
      stableId,
      inline: isShownInline(attachment.contentId, message.html),
      copyOnly: content === "pictures",
    });
    if (result) {
      const after: EmittedAttachment = { stableId, info };
      attachments.set(stableId, after);
      extracted.push({ attachment, mimeType, result, emitted: after });
    } else if (describe) {
      described.push({ attachment, mimeType });
      // One whose text was read keeps the documents that hold it.
      if (!before.info.extracted) {
        const named = { ...before.info, attachmentId: stableId };
        attachments.set(stableId, { ...before, info: named, described: true });
      }
    } else if (content === "pdfs" && info.reason === "extraction-failed") {
      failed++;
    }
  }
  if (extracted.length + described.length === 0) return { documents: [], failed };
  const infos = [...attachments.values()].map((a) => a.info);
  const [emailDoc] = messageDocuments(message, placement, ctx, infos);
  const documents = childDocuments(emailDoc, extracted, described);
  const named = emitted.map((before) => {
    const made = attachmentDocumentCount(attachments.get(before.stableId)!);
    return made > attachmentDocumentCount(before) ? { ...before, earlierDocuments: made } : before;
  });
  return { documents, recorded: { named, attachments: [...attachments.values()] }, failed };
}
