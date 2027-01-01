// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort, pathPart, query, type LibraryApi } from "../../library/api.js";
import { previewRef, type PreviewRef } from "../../library/pictures.js";
import { pictureCaption } from "../../library/picture-caption.js";

const documentItem = z.looseObject({
  id: z.string(),
  at: z.string(),
  start: z.number(),
  end: z.number(),
  textStart: z.number().nullish(),
  textEnd: z.number().nullish(),
  transcribed: z.boolean().nullish(),
  flags: z.array(z.string()).nullish(),
  author: z
    .looseObject({
      name: z.string().nullish(),
      personId: z.string().nullish(),
      personName: z.string().nullish(),
      isSelf: z.boolean().nullish(),
      kind: z.string().nullish(),
    })
    .nullish(),
  parent: z
    .looseObject({
      id: z.string(),
      documentId: z.string().nullish(),
      title: z.string().nullish(),
      authorName: z.string().nullish(),
    })
    .nullish(),
});
export type DocumentItem = z.infer<typeof documentItem>;

const libraryDocument = z.looseObject({
  id: z.string(),
  provider_id: z.string().nullish(),
  source_id: z.string(),
  external_id: z.string().nullish(),
  stream_id: z.string().nullish(),
  device_name: z.string().nullish(),
  title: z.string(),
  content: z.string(),
  metadata: z.string().nullish(),
  source_created_at: z.string().nullish(),
  source_updated_at: z.string().nullish(),
  ingested_at: z.string().nullish(),
  internal: z.boolean().nullish(),
  preview: previewRef.nullish(),
  caption: pictureCaption.nullish(),
  items: z.array(documentItem).nullish(),
  itemNoun: z.string().nullish(),
  continuation: z
    .looseObject({
      part: z.number(),
      parts: z.number(),
      documents: z.array(z.looseObject({ id: z.string(), part: z.number() })),
    })
    .nullish(),
});
export type LibraryDocument = z.infer<typeof libraryDocument>;

const pageInfo = z.looseObject({ hasMore: z.boolean(), nextCursor: z.string().nullish() });
const nextOf = (page: z.infer<typeof pageInfo> | null | undefined): string | undefined =>
  (page?.hasMore && page.nextCursor) || undefined;

const mention = z.looseObject({
  personId: z.string(),
  canonicalName: z.string().nullish(),
  role: z.string(),
  isSelf: z.boolean().nullish(),
});
export type Mention = z.infer<typeof mention>;

export const attachment = z.looseObject({
  id: z.string(),
  title: z.string(),
  attachmentId: z.string().nullish(),
  mimeType: z.string().nullish(),
  sizeBytes: z.number().nullish(),
  pages: z.number().nullish(),
  sourceUrl: z.string().nullish(),
  appUrl: z.string().nullish(),
  preview: previewRef.nullish(),
});
export type DocumentAttachment = z.infer<typeof attachment>;

const extractedDate = z.looseObject({
  kind: z.string(),
  resolvedStart: z.string().nullish(),
  resolvedEnd: z.string().nullish(),
  mod: z.string().nullish(),
  text: z.string(),
});
export type ExtractedDate = z.infer<typeof extractedDate>;

export const annotation = z.looseObject({
  id: z.string(),
  claimText: z.string(),
  evidenceDocId: z.string().nullish(),
  evidenceQuote: z.string().nullish(),
  confidence: z.number(),
  createdAt: z.string(),
  claimBasis: z.string().nullish(),
  verificationState: z.string().nullish(),
});
export type Annotation = z.infer<typeof annotation>;

const outbound = z.looseObject({
  linkType: z.string(),
  rawTarget: z.string(),
  normalizedTarget: z.string(),
  targetDocId: z.string().nullish(),
  targetTitle: z.string().nullish(),
  targetSourceId: z.string().nullish(),
  preview: previewRef.nullish(),
});
const inbound = z.looseObject({
  sourceDocId: z.string(),
  sourceTitle: z.string().nullish(),
  sourceSourceId: z.string(),
  linkType: z.string(),
  preview: previewRef.nullish(),
});
const nearDuplicate = z.looseObject({
  otherDocId: z.string(),
  otherTitle: z.string().nullish(),
  otherSourceId: z.string(),
  jaccard: z.number(),
  preview: previewRef.nullish(),
});

/** One line of the connections: another document, or an address outside the library. */
export interface Connection {
  readonly key: string;
  readonly documentId: string | undefined;
  readonly title: string;
  readonly sourceId: string | undefined;
  readonly linkType: string;
  readonly similarity?: number;
  /** The address as it is written in the document. */
  readonly target?: string;
  readonly preview?: PreviewRef | null;
}

/** A list that continues from a cursor. */
export interface Paged<T> {
  readonly items: readonly T[];
  readonly next: string | undefined;
}

const vertex = z.looseObject({
  id: z.string(),
  kind: z.string(),
  tableName: z.string().nullish(),
  tableDisplayName: z.string().nullish(),
  row: z.record(z.string(), z.unknown()).nullish(),
});
export type RecordRow = z.infer<typeof vertex>;

const trailEvent = z.looseObject({
  eventId: z.string(),
  at: z.string().nullish(),
  kind: z.string(),
  doc: z.looseObject({ documentId: z.string(), title: z.string(), sourceId: z.string() }).nullish(),
  record: z
    .looseObject({
      title: z.string().nullish(),
      sourceId: z.string().nullish(),
      boundDocumentId: z.string().nullish(),
    })
    .nullish(),
});
export type TrailEvent = z.infer<typeof trailEvent>;

const PAGE = 25;
const MAX_OTHER_PARTS = 20;

const pathOf = (id: string): string => `/documents/${pathPart(id)}`;

export const readDocument = (
  api: LibraryApi,
  id: string,
  signal: AbortSignal,
): Promise<LibraryDocument> => api.json("GET", pathOf(id), libraryDocument, { signal });

const hasItem = (document: LibraryDocument, itemId: string): boolean =>
  document.items?.some((item) => item.id === itemId) === true;

/**
 * The part of a split document that holds an item. A later collection can divide it differently, so
 * a link to an item may name the wrong part.
 */
export async function partWithItem(
  api: LibraryApi,
  document: LibraryDocument,
  itemId: string,
  signal: AbortSignal,
): Promise<LibraryDocument> {
  if (hasItem(document, itemId)) return document;
  const others = new Set(document.continuation?.documents.map((part) => part.id));
  others.delete(document.id);
  for (const id of [...others].slice(0, MAX_OTHER_PARTS)) {
    try {
      const candidate = await readDocument(api, id, signal);
      if (candidate.source_id === document.source_id && hasItem(candidate, itemId)) {
        return candidate;
      }
    } catch (error) {
      if (isAbort(error)) throw error;
      // This part may have been removed since the list was served.
    }
  }
  return document;
}

export const readPeople = async (api: LibraryApi, id: string): Promise<Mention[]> =>
  (await api.json("GET", `${pathOf(id)}/people`, z.object({ people: z.array(mention) }))).people;

export const readAttachments = async (
  api: LibraryApi,
  id: string,
): Promise<DocumentAttachment[]> => {
  const schema = z.object({ attachments: z.array(attachment) });
  return (await api.json("GET", `${pathOf(id)}/attachments`, schema)).attachments;
};

export const readDates = async (api: LibraryApi, id: string): Promise<ExtractedDate[]> =>
  (await api.json("GET", `${pathOf(id)}/dates`, z.object({ dates: z.array(extractedDate) }))).dates;

export async function readAnnotations(
  api: LibraryApi,
  id: string,
  cursor?: string,
): Promise<Paged<Annotation>> {
  const schema = z.object({ annotations: z.array(annotation), pageInfo: pageInfo.nullish() });
  const answer = await api.json("GET", `${pathOf(id)}/annotations${query({ cursor })}`, schema);
  return { items: answer.annotations, next: nextOf(answer.pageInfo) };
}

export async function readOutbound(
  api: LibraryApi,
  id: string,
  cursor?: string,
): Promise<Paged<Connection>> {
  const schema = z.object({ items: z.array(outbound), pageInfo: pageInfo.nullish() });
  const path = `${pathOf(id)}/refs/outbound${query({ limit: PAGE, cursor })}`;
  const answer = await api.json("GET", path, schema);
  return {
    items: answer.items.map((link) => ({
      key: `${link.linkType}:${link.normalizedTarget}`,
      documentId: link.targetDocId ?? undefined,
      title: link.targetTitle ?? "",
      sourceId: link.targetSourceId ?? undefined,
      linkType: link.linkType,
      target: link.rawTarget,
      preview: link.preview,
    })),
    next: nextOf(answer.pageInfo),
  };
}

export async function readInbound(
  api: LibraryApi,
  id: string,
  cursor?: string,
): Promise<Paged<Connection>> {
  const schema = z.object({ items: z.array(inbound), pageInfo: pageInfo.nullish() });
  const path = `${pathOf(id)}/refs/inbound${query({ limit: PAGE, cursor })}`;
  const answer = await api.json("GET", path, schema);
  return {
    items: answer.items.map((link) => ({
      key: link.sourceDocId,
      documentId: link.sourceDocId,
      title: link.sourceTitle ?? "",
      sourceId: link.sourceSourceId,
      linkType: link.linkType,
      preview: link.preview,
    })),
    next: nextOf(answer.pageInfo),
  };
}

export async function readSimilar(
  api: LibraryApi,
  id: string,
  after?: string,
): Promise<Paged<Connection>> {
  const schema = z.object({ edges: z.array(nearDuplicate), nextCursor: z.string().nullish() });
  const answer = await api.json("GET", `${pathOf(id)}/near-dupes${query({ after })}`, schema);
  return {
    items: answer.edges.map((edge) => ({
      key: edge.otherDocId,
      documentId: edge.otherDocId,
      title: edge.otherTitle ?? "",
      sourceId: edge.otherSourceId,
      linkType: "similar",
      similarity: edge.jaccard,
      preview: edge.preview,
    })),
    next: answer.nextCursor ?? undefined,
  };
}

/** The records that describe the same thing as the document. */
export async function readRecords(api: LibraryApi, id: string): Promise<RecordRow[]> {
  const schema = z.object({ vertices: z.array(vertex) });
  const { vertices } = await api.json("GET", `${pathOf(id)}/graph`, schema);
  return vertices.filter((each) => each.kind === "analytics-row");
}

export const readTrail = async (api: LibraryApi, id: string): Promise<TrailEvent[]> =>
  (await api.json("GET", `${pathOf(id)}/trail`, z.object({ events: z.array(trailEvent) }))).events;

/** `onlyThisCopy` lets the source bring the document back. */
export const deleteDocument = (api: LibraryApi, id: string, onlyThisCopy: boolean): Promise<void> =>
  api.send("DELETE", `${pathOf(id)}${query({ tombstone: onlyThisCopy ? 0 : undefined })}`);
