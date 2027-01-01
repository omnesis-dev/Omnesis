// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  createLogger,
  computeContentHash,
  cleanPersonName,
  extractEmailsFromText,
  extractPhonesFromText,
  shouldExtractAttachment,
  resolveEffectiveMimeType,
  attachmentDocumentIds,
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  describeMessagePicture,
  isShownInline,
  formatAttachmentMarkers,
  htmlToMarkdown,
  deriveAttachmentStableId,
  isTransientSyncError,
  isFileOfContent,
  toErrorMessage,
} from "@omnesis/core";
import {
  decodeBoundedBase64,
  readAttachmentWithPicture,
  withDescribedPictures,
} from "@omnesis/source-sdk";
import { isAboutOneItem, type GraphClient, type GraphRequestOptions } from "./graph-client.js";
import { FULL_SELECT } from "./outlook-types.js";
import type {
  AttachmentInfo,
  AttachmentExtractionConfig,
  AttachmentExtractFn,
  ExtractionResult,
} from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type {
  DocumentInput,
  PersonMention,
  SourceId as SourceIdType,
  ProviderId as ProviderIdType,
  ResyncContent,
} from "@omnesis/types";

import type {
  GraphAttachment,
  GraphAttachmentListResponse,
  GraphFileAttachment,
  GraphReferenceAttachment,
  GraphMessage,
  GraphRecipient,
} from "./outlook-types.js";

const FILE_ATTACHMENT_TYPE = "#microsoft.graph.fileAttachment";
const REFERENCE_ATTACHMENT_TYPE = "#microsoft.graph.referenceAttachment";

export function isFileAttachment(a: GraphAttachment): a is GraphFileAttachment {
  return a["@odata.type"] === FILE_ATTACHMENT_TYPE;
}

export function isReferenceAttachment(a: GraphAttachment): a is GraphReferenceAttachment {
  return a["@odata.type"] === REFERENCE_ATTACHMENT_TYPE;
}

const log = createLogger("source:outlook-email");

export interface NormalizerDeps {
  providerId: ProviderIdType;
  sourceId: SourceIdType;
  attachmentConfig: AttachmentExtractionConfig;
  extractAttachment?: AttachmentExtractFn;
  /** Where pictures are handed for their small copies; see `SourcePictures`. */
  pictures?: SourcePictures;
  graph: GraphClient;
}

/** Pages of one item's attachment list that are read; Graph gives ten a page unless asked otherwise. */
export const MAX_ATTACHMENT_PAGES = 50;

/**
 * Every attachment of a message or an event, by its path, over as many pages
 * as Graph splits the list into.
 */
export async function listAttachments(
  graph: Pick<GraphClient, "get">,
  item: string,
  query = "",
  options: GraphRequestOptions = {},
): Promise<GraphAttachment[]> {
  const attachments: GraphAttachment[] = [];
  let next: string | undefined = `${item}/attachments${query}`;
  for (let page = 0; next !== undefined; page++) {
    if (page >= MAX_ATTACHMENT_PAGES) {
      log.warn(
        `${item} lists more than ${MAX_ATTACHMENT_PAGES} pages of attachments; the rest are left out`,
      );
      break;
    }
    const listed: GraphAttachmentListResponse = await graph.get<GraphAttachmentListResponse>(
      next,
      undefined,
      undefined,
      options,
    );
    attachments.push(...listed.value);
    next = listed["@odata.nextLink"];
  }
  return attachments;
}

/**
 * Fetch the file + reference attachments for a Graph message. Drops
 * `itemAttachment` (forwarded Outlook items) — those are tracked
 * separately in #22. File attachments carry bytes and feed the
 * extraction pipeline; reference attachments are OneDrive/SharePoint
 * links and surface as link-only metadata in the parent.
 */
export async function fetchAttachments(
  graph: GraphClient,
  messageId: string,
): Promise<{ files: GraphFileAttachment[]; references: GraphReferenceAttachment[] }> {
  const files: GraphFileAttachment[] = [];
  const references: GraphReferenceAttachment[] = [];
  for (const a of await listAttachments(graph, `/me/messages/${messageId}`)) {
    if (isFileAttachment(a)) files.push(a);
    else if (isReferenceAttachment(a)) references.push(a);
    // itemAttachment intentionally dropped here — see #22.
  }
  return { files, references };
}

export function computeRelevanceScore(msg: GraphMessage): number {
  let score = 0.5;
  if (msg.importance === "high") score += 0.15;
  if (msg.flag?.flagStatus === "flagged") score += 0.15;
  if (msg.categories && msg.categories.length > 0) score += 0.1;
  return Math.max(0, Math.min(1, score));
}

/** A file of a message or an event, with its bytes. */
export interface OutlookFile {
  name: string;
  contentType: string;
  size: number;
  /** Whether the item's own body displays it. */
  inline: boolean;
  /** Its bytes, or null for more than the configured limit. */
  data: () => Uint8Array | null;
}

/** An attachment that became a document. */
interface OutlookAttachmentChild {
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

/** What the files of a message or an event came to. */
export interface ReadAttachments {
  /** What the item's text says of each, in the order given. */
  infos: AttachmentInfo[];
  read: (OutlookAttachmentChild & { extractionResult: ExtractionResult })[];
  /** Pictures that have a document though no text was read from them. */
  described: OutlookAttachmentChild[];
  /** Files that could not be had or read. */
  failed: number;
}

/**
 * Read the files of the item whose document is `externalId`. Children are named after a file's name, size
 * and type (`deriveAttachmentStableId`), which stay the same from one sync to
 * the next; Graph's own attachment id serves only to ask for the file. With
 * `copyOnly`, pictures are handed over for their small copy and no text is read.
 */
export async function readAttachments(
  externalId: string,
  files: readonly OutlookFile[],
  deps: Pick<NormalizerDeps, "attachmentConfig" | "pictures"> & {
    extractAttachment: AttachmentExtractFn;
  },
  copyOnly: boolean,
): Promise<ReadAttachments> {
  const infos: AttachmentInfo[] = [];
  const read: ReadAttachments["read"] = [];
  const described: ReadAttachments["described"] = [];
  let failed = 0;
  for (const att of files) {
    // Recover the real type when the client sent a generic Content-Type
    // (a .pkpass mislabeled application/octet-stream is the common case).
    const contentType = resolveEffectiveMimeType(att.name, att.contentType);
    const check = shouldExtractAttachment(contentType, att.size, deps.attachmentConfig);
    if (!check.extract) {
      failed++;
      infos.push({
        filename: att.name,
        mimeType: contentType,
        size: att.size,
        extracted: false,
        reason: check.reason,
      });
      continue;
    }

    try {
      const data = att.data();
      if (!data) {
        failed++;
        infos.push({
          filename: att.name,
          mimeType: contentType,
          size: att.size,
          extracted: false,
          reason: "too-large",
        });
        continue;
      }
      // A picture's own document has the id of the first file with its
      // name, size and type; a twin that held text takes it instead.
      const attachmentId = deriveAttachmentStableId(att.name, att.size, contentType);
      const { result, describe } = await readAttachmentWithPicture(
        { extractAttachment: deps.extractAttachment, pictures: deps.pictures },
        {
          externalId: attachmentDocumentIds(externalId, attachmentId)[0]!,
          data,
          mimeType: contentType,
          maxTextLength: deps.attachmentConfig.maxTextLength,
          copyOnly,
          inline: att.inline,
        },
      );
      if (describe) {
        described.push({
          filename: att.name,
          mimeType: contentType,
          sizeBytes: att.size,
        });
      }

      if (result?.noText) {
        infos.push({
          filename: att.name,
          mimeType: contentType,
          size: att.size,
          extracted: false,
          reason: "no-text",
          ...(describe ? { attachmentId } : {}),
        });
      } else if (result) {
        infos.push({
          filename: att.name,
          mimeType: contentType,
          size: att.size,
          extracted: true,
        });
        read.push({
          filename: att.name,
          extractionResult: result,
          mimeType: contentType,
          sizeBytes: att.size,
        });
      } else {
        if (!copyOnly) failed++;
        infos.push({
          filename: att.name,
          mimeType: contentType,
          size: att.size,
          extracted: false,
          reason: "extraction-failed",
          ...(describe ? { attachmentId } : {}),
        });
      }
    } catch (err) {
      // Transient extraction-backend blip → fail the page so it retries,
      // rather than recording a permanent extraction failure and advancing
      // the cursor past a file that would extract cleanly later.
      if (isTransientSyncError(err)) throw err;
      failed++;
      log.warn(
        `Failed to extract attachment ${att.name} from ${externalId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      infos.push({
        filename: att.name,
        mimeType: contentType,
        size: att.size,
        extracted: false,
        reason: "extraction-failed",
      });
    }
  }
  return { infos, read, described, failed };
}

/** The bytes a message's attachments came with, and which of them its body displays. */
function messageFiles(
  msg: GraphMessage,
  files: readonly GraphFileAttachment[],
  maxBytes: number,
): OutlookFile[] {
  const html = msg.body?.contentType === "html" ? msg.body.content : undefined;
  return files.map(({ name, contentType, size, contentId, contentBytes }) => ({
    name,
    contentType,
    size,
    inline: isShownInline(contentId ?? undefined, html),
    data: () => decodeBoundedBase64(contentBytes, maxBytes),
  }));
}

/** The documents of an item's attachments, hanging under the item's own. */
export function attachmentDocuments(
  parentDoc: DocumentInput,
  { read, described }: Pick<ReadAttachments, "read" | "described">,
): DocumentInput[] {
  const documents: DocumentInput[] = [];
  const seqByBase = new Map<string, number>();
  for (const { filename, extractionResult, mimeType, sizeBytes } of read) {
    const baseId = deriveAttachmentStableId(filename, sizeBytes, mimeType);
    const seq = seqByBase.get(baseId) ?? 0;
    seqByBase.set(baseId, seq + 1);
    documents.push(
      ...buildAttachmentDocuments(parentDoc, filename, extractionResult, {
        mimeType,
        sizeBytes,
        seq,
      }),
    );
  }
  return withDescribedPictures(
    documents,
    described.map(({ filename, ...meta }) =>
      buildMediaAttachmentDocument(parentDoc, filename, {
        ...meta,
        description: describeMessagePicture(parentDoc, meta.mimeType),
      }),
    ),
  );
}

/** The names, types and sizes of a message's files, without their bytes. */
const ATTACHMENT_LIST_SELECT = "id,name,contentType,size";

/**
 * The attachments of one kind that message `id` carries, as documents, with
 * how many there were and how many could not be read. The message is read, and
 * a file downloaded, only when the list of its files names one of that kind.
 */
export async function readAttachmentsOfContent(
  id: string,
  content: ResyncContent,
  deps: NormalizerDeps & { extractAttachment: AttachmentExtractFn },
): Promise<{ documents: DocumentInput[]; seen: number; failed: number }> {
  const listed = await listAttachments(
    deps.graph,
    `/me/messages/${id}`,
    `?$select=${ATTACHMENT_LIST_SELECT}`,
  );
  const wanted = listed
    .filter(isFileAttachment)
    .filter((att) => isFileOfContent(resolveEffectiveMimeType(att.name, att.contentType), content));
  if (wanted.length === 0) return { documents: [], seen: 0, failed: 0 };
  const files: GraphFileAttachment[] = [];
  for (const att of wanted) {
    const mimeType = resolveEffectiveMimeType(att.name, att.contentType);
    if (!shouldExtractAttachment(mimeType, att.size, deps.attachmentConfig).extract) continue;
    try {
      files.push(
        await deps.graph.get<GraphFileAttachment>(`/me/messages/${id}/attachments/${att.id}`),
      );
    } catch (err) {
      if (!isAboutOneItem(err)) throw err;
      log.debug(`Attachment ${att.name} of ${id} cannot be had: ${toErrorMessage(err)}`);
    }
  }
  const seen = wanted.length;
  if (files.length === 0) return { documents: [], seen, failed: seen };
  const msg = await deps.graph.get<GraphMessage>(`/me/messages/${id}?$select=${FULL_SELECT}`);
  if (msg.isDraft || !msg.receivedDateTime) return { documents: [], seen: 0, failed: 0 };
  const read = await readAttachments(
    msg.id,
    messageFiles(msg, files, deps.attachmentConfig.maxSizeBytes),
    deps,
    content === "pictures",
  );
  return {
    documents: attachmentDocuments(
      emailDocument(msg, msg.receivedDateTime, read.infos, deps),
      read,
    ),
    seen,
    failed: seen - files.length + read.failed,
  };
}

export async function normalizeMessage(
  msg: GraphMessage,
  deps: NormalizerDeps,
): Promise<DocumentInput[]> {
  if (msg.isDraft) return [];

  if (!msg.receivedDateTime) {
    log.debug(`Skipping partial delta message ${msg.id}: missing receivedDateTime`);
    return [];
  }

  const attachmentInfos: AttachmentInfo[] = [];
  let attachments: Pick<ReadAttachments, "read" | "described"> = { read: [], described: [] };
  const { extractAttachment } = deps;
  if (deps.attachmentConfig.enabled && extractAttachment && msg.hasAttachments) {
    try {
      const { files, references } = await fetchAttachments(deps.graph, msg.id);

      // referenceAttachments — OneDrive / SharePoint links. No bytes to
      // extract; surface as link metadata so the user sees them and so the
      // link graph can resolve them once the OneDrive source ships.
      for (const ref of references) {
        attachmentInfos.push({
          filename: ref.name,
          // Reference attachments often omit contentType — fall back to a
          // sensible placeholder so the panel still has something to render.
          mimeType: ref.contentType ?? "application/x-onedrive-reference",
          size: ref.size ?? null,
          extracted: false,
          reason: "reference-only",
          url: ref.sourceUrl,
        });
      }

      const read = await readAttachments(
        msg.id,
        messageFiles(msg, files, deps.attachmentConfig.maxSizeBytes),
        { ...deps, extractAttachment },
        false,
      );
      attachmentInfos.push(...read.infos);
      attachments = read;
    } catch (err) {
      // Don't let this guard swallow a transient extraction blip: the page
      // fails and retries.
      if (isTransientSyncError(err)) throw err;
      log.warn(
        `Failed to fetch attachments for ${msg.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const emailDoc = emailDocument(msg, msg.receivedDateTime, attachmentInfos, deps);
  return [emailDoc, ...attachmentDocuments(emailDoc, attachments)];
}

/** A message as its own document, saying what became of its attachments. */
function emailDocument(
  msg: GraphMessage,
  receivedAt: string,
  attachmentInfos: AttachmentInfo[],
  deps: Pick<NormalizerDeps, "providerId" | "sourceId">,
): DocumentInput {
  const subject = msg.subject || "(no subject)";

  let body: string;
  if (!msg.body) {
    body = "";
  } else if (msg.body.contentType === "text") {
    body = msg.body.content ?? "";
  } else {
    body = htmlToMarkdown(msg.body.content ?? "");
  }

  const from = msg.from?.emailAddress;
  const toRecips = msg.toRecipients ?? [];
  const ccRecips = msg.ccRecipients ?? [];
  const bccRecips = msg.bccRecipients ?? [];

  const formatRecipient = (r: GraphRecipient) => {
    const addr = r.emailAddress;
    return addr.name ? `${addr.name} <${addr.address}>` : addr.address;
  };

  // SECURITY CAVEAT: these identities come from the sender-claimed
  // `from`/`to`/`cc` addresses (Microsoft Graph) and attacker-controlled body
  // text. We don't inspect `internetMessageHeaders` for an aligned DKIM/DMARC
  // pass, so a spoofed sender is ingested as a normal mention. Treat as
  // UNVERIFIED — usable for search/graph completeness, but a retrieval-trust
  // gate must verify before crediting a person.
  const people: PersonMention[] = [];
  const seenEmails = new Set<string>();

  if (from?.address) {
    const email = from.address.toLowerCase();
    seenEmails.add(email);
    people.push({
      role: "sender",
      name: cleanPersonName(from.name),
      emails: [email],
    });
  }

  for (const recip of [...toRecips, ...ccRecips, ...bccRecips]) {
    const addr = recip.emailAddress;
    if (!addr?.address) continue;
    const email = addr.address.toLowerCase();
    if (seenEmails.has(email)) continue;
    seenEmails.add(email);
    people.push({
      role: "recipient",
      name: cleanPersonName(addr.name),
      emails: [email],
    });
  }

  const bodyEmails = extractEmailsFromText(body).filter((e) => !seenEmails.has(e));
  const bodyPhones = extractPhonesFromText(body);

  for (const email of bodyEmails) {
    people.push({ role: "mentioned", emails: [email] });
  }
  for (const phone of bodyPhones) {
    people.push({ role: "mentioned", phones: [phone], allowPersonCreation: false });
  }

  const relevanceScore = computeRelevanceScore(msg);

  let content = [
    `# ${subject}`,
    "",
    from ? `**From:** ${from.name ? `${from.name} <${from.address}>` : from.address}` : "",
    toRecips.length ? `**To:** ${toRecips.map(formatRecipient).join(", ")}` : "",
    ccRecips.length ? `**Cc:** ${ccRecips.map(formatRecipient).join(", ")}` : "",
    `**Date:** ${receivedAt}`,
    "",
    "---",
    "",
    body,
  ]
    .filter(Boolean)
    .join("\n");

  if (attachmentInfos.length > 0) {
    content += formatAttachmentMarkers(attachmentInfos);
  }

  const contentHash = computeContentHash(content);

  return {
    providerId: deps.providerId,
    sourceId: deps.sourceId,
    externalId: msg.id,
    title: subject,
    content,
    contentHash,
    metadata: {
      // No `appUrl`. Outlook's `ms-outlook://` scheme is registered on iOS but
      // addresses no item: every path form opens the app on the inbox,
      // discarding which message was tapped. `sourceUrl` opens the message in a
      // browser, which is less slick and actually arrives — the same reason
      // Gmail declares no `appUrl` for a scheme that can only compose.
      sourceUrl: msg.webLink,
      tags: msg.categories ?? [],
      documentType: "email",
      relevanceScore,
      people,
      // A listing without its body: the headers alone, until it is fetched.
      ...(msg.body ? {} : { contentState: "pending" as const }),
      extra: {
        threadId: msg.conversationId,
        conversationId: msg.conversationId,
        // The folder the message sits in. Moving a message gives it a new
        // Graph id, so a move reaches the index as a deletion and a new record.
        ...(msg.parentFolderId ? { folderId: msg.parentFolderId } : {}),
        internetMessageId: msg.internetMessageId,
        importance: msg.importance,
        isRead: msg.isRead,
        hasAttachments: msg.hasAttachments,
        flagStatus: msg.flag?.flagStatus,
        ...(attachmentInfos.length > 0 ? { attachments: attachmentInfos } : {}),
      },
    },
    sourceCreatedAt: receivedAt,
    sourceUpdatedAt: msg.lastModifiedDateTime ?? receivedAt,
  };
}
