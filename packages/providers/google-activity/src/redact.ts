// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { normalizeUrl } from "@omnesis/core";
import { redactSecrets, redactShapedSecrets } from "@omnesis/provider-web/redact-secrets";
import type { StagedRecord } from "./families.js";

/** Fields that name or place a record; none is text the owner or a page wrote. */
const STRUCTURAL = new Set(["id", "product", "kind", "time", "addedAt"]);

/**
 * A parameter with a long value whose name says it is a credential or part of
 * a sign-in, in the query, in a fragment that holds one, or in an address
 * encoded inside another. A browsing history
 * is every page of every sign-in, so this goes further than the shared rules,
 * which only drop the exact names that are never anything else.
 */
const CREDENTIAL_PARAM =
  /((?:[?&#;]|%3f|%26|%23)(?:[\w.-]*(?:token|secret|passw(?:or)?d|session|nonce|challenge|verifier|signature|credential|csrf|xsrf|jwt|saml\w*|assertion|otp|auth|oobcode|ticket)(?:[_-]?(?:id|key|code))?|code|state|key|sid|sig)(?:=|%3d))(?:(?!%26|%23)[^&#;\s]){12,}/giu;
/** An Omnesis access token, wherever it stands in an address or a title. */
const OMNESIS_TOKEN = /omn_[0-9a-z]{16,}/giu;

const REDACTED = "[redacted]";

/**
 * A web address as it is stored: without a user or password, without the query
 * parameters that carry a credential (a reset link's token, a sign-in's code)
 * or only track the visitor, and with anything else that reads as a credential
 * replaced. Starts from the rules the browser-capture source applies.
 */
export function storedUrl(url: string): string {
  let clean = url;
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    clean = parsed.toString();
  } catch {
    // Not a URL this can read; redacted as text.
  }
  return redactShapedSecrets(normalizeUrl(clean))
    .replace(OMNESIS_TOKEN, REDACTED)
    .replace(CREDENTIAL_PARAM, `$1${REDACTED}`);
}

/** Text as it is stored. An address inside it follows the rules for addresses. */
function storedText(value: string): string {
  return redactSecrets(value.replace(/https?:\/\/[^\s"'<>]+/giu, storedUrl)).replace(
    OMNESIS_TOKEN,
    REDACTED,
  );
}

function redactValue(key: string, value: unknown): unknown {
  if (typeof value === "string") {
    if (STRUCTURAL.has(key)) return value;
    return key === "url" || key === "titleUrl" ? storedUrl(value) : storedText(value);
  }
  if (Array.isArray(value)) return value.map((entry) => redactValue(key, entry));
  if (value && typeof value === "object") return redactFields(value);
  return value;
}

function redactFields<T extends object>(record: T): T {
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, redactValue(key, value)]),
  ) as T;
}

/**
 * A record without the credentials that browsing leaves in addresses and page
 * titles. Its `id` stays the one derived from what Google exported, so a
 * record keeps its row whichever rules stored it.
 */
export function withoutSecrets<R extends StagedRecord>(record: R): R {
  return redactFields(record);
}
