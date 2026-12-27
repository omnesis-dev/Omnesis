// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { computeContentHash, createLogger, normalizeUrl } from "@omnesis/core";
import { judgeCaptureUrl, type WebCapturePolicy } from "@omnesis/provider-web/capture-policy";
import {
  capCapturedPage,
  MAX_CAPTURED_PAGE_CHARS,
  MAX_CAPTURED_TEXT_CHARS,
  MAX_CAPTURED_TITLE_CHARS,
  redactSecrets,
  redactShapedSecrets,
} from "@omnesis/provider-web/redact-secrets";
import { renderTextParts, sourceTypeOf } from "@omnesis/types";
import { yieldToEventLoop } from "../../async-yield.js";
import { WEB_SOURCE_ID } from "../../web-dataset.js";
import type { DocumentInput } from "@omnesis/types";

const log = createLogger("gateway").child("web-ingest");

/** The analytics table the browser extension writes one row per visit into. */
const PAGE_VISITS_TABLE = "page_visits";

/**
 * The gateway's backstop for captured web pages.
 *
 * The browser extension redacts credentials from a page before it leaves the
 * browser, and skips the pages the capture policy refuses. A browser running
 * an older or modified extension may do neither, so the gateway does both
 * again on ingest, before anything is stored or indexed:
 *
 * - a page or visit whose address the policy refuses (a built-in mail,
 *   messaging or password-manager app, an excluded or owned domain, a
 *   credential path or token link) is turned away the way a page deleted for
 *   good is. It is judged by the address it arrived with, before redaction
 *   could hide the token that makes it a token link;
 * - every remaining web document's title, text, address, tags and extra
 *   metadata, and every visit row's title, address and browser label, are
 *   redacted with the extension's own rules
 *   (`@omnesis/provider-web/redact-secrets`);
 * - a page whose redacted text is longer than one document carries is stored
 *   whole, as that document and its continuation parts. Only text past the
 *   gateway's own ceiling for one capture is cut, and the page says so.
 *
 * Redaction is idempotent, so a page the extension already redacted is stored
 * exactly as sent, content hash included; a page this pass changes gets the
 * hash of its redacted text. Every document and row of the `web` source type
 * is covered, whatever account suffix its source id carries; every other
 * source's records are the user's own, stored as the source wrote them.
 */

/** Whether `sourceId` names the web source type, with or without an account suffix. */
export function isWebSourceId(sourceId: string | undefined): boolean {
  return sourceId !== undefined && sourceTypeOf(sourceId) === WEB_SOURCE_ID;
}

/**
 * An address as it is stored: without a user or password, normalized (which
 * strips known credential query parameters) and redacted with the shaped
 * rules only — an address holds no assignments, and a path such as
 * `/token=…/docs` must keep its shape.
 */
function redactUrl(url: string): string {
  let clean = url;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) {
      parsed.username = "";
      parsed.password = "";
      clean = parsed.toString();
    }
  } catch {
    // Not a URL: redacted as text below.
  }
  return redactShapedSecrets(normalizeUrl(clean));
}

function redactStrings(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((entry) => redactStrings(entry, redact));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        redactStrings(entry, redact),
      ]),
    );
  }
  return value;
}

/**
 * Redact one web document's metadata — every string in it, at any depth,
 * except the `documentType` that routes it — with `sourceUrl` treated as an
 * address. The same object when nothing changed.
 */
function redactMetadata(
  metadata: DocumentInput["metadata"],
  redact: (text: string) => string,
): DocumentInput["metadata"] {
  if (!metadata || typeof metadata !== "object") return metadata;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (key === "documentType") next[key] = value;
    else if (key === "sourceUrl" && typeof value === "string") next[key] = redactUrl(value);
    else next[key] = redactStrings(value, redact);
  }
  return JSON.stringify(next) === JSON.stringify(metadata)
    ? metadata
    : (next as DocumentInput["metadata"]);
}

/**
 * Redact one web document; the same object when nothing changed.
 *
 * The whole text is redacted in one pass, so a credential is seen whole
 * wherever the page is later divided. Text past
 * {@link MAX_CAPTURED_PAGE_CHARS} is cut first, which bounds that pass, and
 * the document's `extra.truncated` then says so.
 */
export function redactWebDocument(document: DocumentInput): DocumentInput {
  if (!isWebSourceId(document.sourceId)) return document;
  const title =
    typeof document.title === "string"
      ? redactSecrets(document.title.slice(0, MAX_CAPTURED_TITLE_CHARS))
      : document.title;
  const cut =
    typeof document.content === "string" && document.content.length > MAX_CAPTURED_PAGE_CHARS;
  const content =
    typeof document.content === "string"
      ? redactSecrets(capCapturedPage(document.content))
      : document.content;
  const redacted = redactMetadata(document.metadata, redactSecrets);
  const metadata =
    cut && redacted && typeof redacted === "object"
      ? { ...redacted, extra: { ...redacted.extra, truncated: true } }
      : redacted;
  if (title === document.title && content === document.content && metadata === document.metadata) {
    return document;
  }
  return {
    ...document,
    title,
    content,
    metadata,
    contentHash: content === document.content ? document.contentHash : computeContentHash(content),
  };
}

/**
 * A redacted web document as the documents it is stored as: itself, declared
 * part 1 of 1, when its text fits one document, so the parts a longer capture
 * of the page left are retired; otherwise that text divided at paragraph and
 * line ends into continuation parts. Every part carries the page's address
 * and metadata, and its own content hash; the first keeps the page's id and
 * title. A document that already declares its place in a whole, or that is
 * not a captured page, is returned as it is.
 */
export function splitWebDocument(document: DocumentInput): DocumentInput[] {
  if (
    !isWebSourceId(document.sourceId) ||
    typeof document.content !== "string" ||
    document.continuation !== undefined
  ) {
    return [document];
  }
  if (document.content.length <= MAX_CAPTURED_TEXT_CHARS) {
    return [{ ...document, continuation: { of: document.externalId, part: 1, parts: 1 } }];
  }
  // Item positions describe the undivided text; no part can keep them.
  const page: DocumentInput = { ...document };
  delete page.items;
  const parts = renderTextParts({
    externalId: document.externalId,
    maxChars: MAX_CAPTURED_TEXT_CHARS,
    body: document.content,
    header: (part, total) => (part === 1 ? "" : `_(part ${part} of ${total})_\n\n`),
  });
  return parts.map(({ externalId, content, continuation, part, parts: total }) => ({
    ...page,
    externalId,
    title:
      part === 1 || typeof page.title !== "string"
        ? page.title
        : `${page.title} (part ${part} of ${total})`,
    content,
    contentHash: computeContentHash(content),
    continuation,
  }));
}

/** How long redaction runs on the main thread before it lets other requests in. */
const REDACTION_TURN_MS = 20;

/**
 * Redact every web document in a batch, and divide a page longer than one
 * document carries into its parts; other sources' documents are returned as
 * they are. A large page takes a few milliseconds, so a batch of them
 * returns control to the event loop between pages once a turn has run for
 * {@link REDACTION_TURN_MS}.
 */
export async function redactWebDocuments(
  documents: readonly DocumentInput[],
): Promise<DocumentInput[]> {
  let changed = 0;
  let cut = 0;
  let divided = 0;
  let turnStart = performance.now();
  const out: DocumentInput[] = [];
  for (const document of documents) {
    if (performance.now() - turnStart >= REDACTION_TURN_MS) {
      await yieldToEventLoop();
      turnStart = performance.now();
    }
    const redacted = redactWebDocument(document);
    if (redacted !== document) changed += 1;
    if (typeof document.content === "string" && isWebSourceId(document.sourceId)) {
      if (document.content.length > MAX_CAPTURED_PAGE_CHARS) cut += 1;
    }
    const parts = splitWebDocument(redacted);
    if (parts.length > 1) divided += 1;
    out.push(...parts);
  }
  if (changed > 0) log.info(`Redacted secrets from ${changed} captured web page(s) on ingest`);
  if (divided > 0) {
    log.info(`Stored ${divided} captured web page(s) as several documents each`);
  }
  if (cut > 0) {
    log.warn(
      `Cut ${cut} captured web page(s) at ${MAX_CAPTURED_PAGE_CHARS} characters; the text past that is not indexed`,
    );
  }
  return out;
}

/** Whether a batch is the web source type's `page_visits` table. */
function isWebVisitBatch(sourceId: string | undefined, tableName: string): boolean {
  return isWebSourceId(sourceId) && tableName.toLowerCase() === PAGE_VISITS_TABLE;
}

/**
 * Redact the title, address and browser label of a web `page_visits` batch,
 * letting other requests in between rows as {@link redactWebDocuments} does;
 * any other batch is returned as is.
 */
export async function redactWebVisitRecords(
  sourceId: string | undefined,
  tableName: string,
  records: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  if (!isWebVisitBatch(sourceId, tableName)) return records;
  let turnStart = performance.now();
  const out: Record<string, unknown>[] = [];
  for (const record of records) {
    if (performance.now() - turnStart >= REDACTION_TURN_MS) {
      await yieldToEventLoop();
      turnStart = performance.now();
    }
    out.push(redactVisitRecord(record));
  }
  return out;
}

function redactVisitRecord(record: Record<string, unknown>): Record<string, unknown> {
  const next = { ...record };
  if (typeof next.title === "string") {
    next.title = redactSecrets(next.title.slice(0, MAX_CAPTURED_TITLE_CHARS));
  }
  if (typeof next.url === "string") next.url = redactUrl(next.url);
  if (typeof next.browser_profile_label === "string") {
    next.browser_profile_label = redactSecrets(next.browser_profile_label);
  }
  return next.title === record.title &&
    next.url === record.url &&
    next.browser_profile_label === record.browser_profile_label
    ? record
    : next;
}

/** Whether `url` is an http(s) address, the only kind a browser captures. */
function isHttpUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Whether the policy refuses a page at `url`. The pause is not consulted —
 * a page captured before a pause began is still delivered. An address that is
 * missing or not http(s) is refused: a captured page always has one.
 */
export function refusesWebUrl(policy: WebCapturePolicy | null | undefined, url: unknown): boolean {
  if (!isHttpUrl(url)) return true;
  if (!policy) return false;
  return !judgeCaptureUrl({ ...policy, pause: null }, url, { gatewayHosts: [], now: 0 }).allowed;
}

/** Split a batch into the documents the policy lets in and the web pages it refuses. */
export function partitionCapturableDocuments(
  documents: readonly DocumentInput[],
  policy: WebCapturePolicy | null | undefined,
): { kept: DocumentInput[]; refused: DocumentInput[] } {
  const kept: DocumentInput[] = [];
  const refused: DocumentInput[] = [];
  for (const document of documents) {
    const refuse =
      isWebSourceId(document.sourceId) && refusesWebUrl(policy, document.metadata?.sourceUrl);
    (refuse ? refused : kept).push(document);
  }
  if (refused.length > 0) {
    log.info(`Refused ${refused.length} captured web page(s) the capture policy does not allow`);
  }
  return { kept, refused };
}

/** Drop the visit rows the policy refuses from a web `page_visits` batch; any other batch is returned as is. */
export function filterCapturableVisits(
  sourceId: string | undefined,
  tableName: string,
  records: Record<string, unknown>[],
  policy: WebCapturePolicy | null | undefined,
): Record<string, unknown>[] {
  if (!isWebVisitBatch(sourceId, tableName)) return records;
  const kept = records.filter((record) => !refusesWebUrl(policy, record.url));
  if (kept.length < records.length) {
    log.info(
      `Refused ${records.length - kept.length} page visit(s) the capture policy does not allow`,
    );
  }
  return kept;
}
