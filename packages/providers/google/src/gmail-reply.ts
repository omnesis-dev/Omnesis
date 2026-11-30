// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { parseEmailHeader, splitEmailList } from "@omnesis/core";

const MESSAGE_ID = /<[^<>\s]+>/g;

function messageIds(header: string): string[] {
  return header.match(MESSAGE_ID) ?? [];
}

/**
 * Raw RFC 5322 identifiers a write-only connector needs to answer inside a
 * Gmail thread, flat on `metadata.extra` beside `threadId`: `messageId`,
 * `inReplyTo` and `references`, each absent when the message lacks it.
 */
export function gmailReplyFields(headers: {
  messageId: string;
  inReplyTo: string;
  references: string;
}): Record<string, string | string[]> {
  const messageId = messageIds(headers.messageId)[0];
  const inReplyTo = messageIds(headers.inReplyTo)[0];
  const references = messageIds(headers.references);
  return {
    ...(messageId ? { messageId } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(references.length ? { references } : {}),
  };
}

/** `sent` when Gmail filed the message under SENT or the From address is the account's own. */
export function gmailDirection(
  labelIds: readonly string[],
  from: string,
  accountEmail: string | undefined,
): "sent" | "received" {
  if (labelIds.includes("SENT")) return "sent";
  const sender = from ? parseEmailHeader(from).email?.toLowerCase() : undefined;
  if (sender && accountEmail && sender === accountEmail.toLowerCase()) return "sent";
  return "received";
}

/** Mutable triage state read from Gmail's system labels. */
export function gmailTriage(labelIds: readonly string[]): {
  unread: boolean;
  archived: boolean;
  starred: boolean;
} {
  const has = (label: string) => labelIds.includes(label);
  return {
    unread: has("UNREAD"),
    archived: !has("INBOX") && !has("SENT") && !has("DRAFT"),
    starred: has("STARRED"),
  };
}

/** The bare, de-duplicated email addresses a `From`/`To`/`Cc`/`Bcc`/`Reply-To` header names. */
function headerAddresses(header: string): string[] {
  if (!header) return [];
  const seen = new Set<string>();
  for (const entry of splitEmailList(header)) {
    const email = parseEmailHeader(entry).email;
    if (email) seen.add(email);
  }
  return [...seen];
}

/**
 * Lossless structured headers, flat on `metadata.extra`: `fromAddress`,
 * `toAddresses`, `ccAddresses`, `bccAddresses` (parsed addresses, always
 * arrays), `replyTo` (absent when the header is missing) and `gmailLabels`
 * (Gmail's raw label ids).
 */
export function gmailHeaderFields(headers: {
  from: string;
  to: string;
  cc: string;
  bcc: string;
  replyTo: string;
  labelIds: readonly string[];
}): Record<string, string | string[]> {
  const fromAddress = headerAddresses(headers.from)[0];
  const replyTo = headers.replyTo.trim();
  return {
    ...(fromAddress ? { fromAddress } : {}),
    toAddresses: headerAddresses(headers.to),
    ccAddresses: headerAddresses(headers.cc),
    bccAddresses: headerAddresses(headers.bcc),
    ...(replyTo ? { replyTo } : {}),
    gmailLabels: [...headers.labelIds],
  };
}

const SKIPPED_RAW_HEADERS = new Set([
  "received",
  "x-received",
  "dkim-signature",
  "arc-seal",
  "arc-message-signature",
  "arc-authentication-results",
  "authentication-results",
  "received-spf",
  "x-google-dkim-signature",
  "x-google-smtp-source",
]);

function isTransportBlobHeader(lowerName: string): boolean {
  return SKIPPED_RAW_HEADERS.has(lowerName) || lowerName.startsWith("x-gm-");
}

export function gmailTriageHeaderFields(
  rawPayloadHeaders: readonly { name?: string | null; value?: string | null }[] | undefined,
): Record<string, string[]> {
  if (!Array.isArray(rawPayloadHeaders)) return {};
  const rawHeaders: string[] = [];
  for (const h of rawPayloadHeaders) {
    const name = typeof h?.name === "string" ? h.name.trim() : "";
    const value = typeof h?.value === "string" ? h.value.trim() : "";
    if (!name || !value) continue;
    if (isTransportBlobHeader(name.toLowerCase())) continue;
    const bounded = value.length > 2000 ? value.slice(0, 2000) : value;
    rawHeaders.push(`${name}: ${bounded}`);
  }
  return { rawHeaders };
}
