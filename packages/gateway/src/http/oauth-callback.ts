// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * OAuth-callback rendering helpers.
 *
 * The `/oauth/callback` route is publicly reachable — anyone who can
 * make a browser navigate to the gateway can send arbitrary query
 * strings here. Echoing the OAuth provider's `error=` value verbatim
 * is the bug we're closing: it makes the URL a one-shot reflected-XSS
 * sink. These helpers ensure every byte we render is either a fixed
 * string or has been HTML-escaped first.
 */

import { DEFAULT_LOCALE, type SupportedLocale } from "@omnesis/core/i18n";
import { gt, type GatewayI18nKey } from "../i18n/index.js";

const OAUTH_ERROR_KEYS: Record<string, GatewayI18nKey> = {
  // Standard OAuth 2.0 error codes (RFC 6749 §4.1.2.1) — short, safe.
  access_denied: "oauth.callback.error.access_denied",
  invalid_request: "oauth.callback.error.invalid_request",
  invalid_client: "oauth.callback.error.invalid_client",
  invalid_grant: "oauth.callback.error.invalid_grant",
  unauthorized_client: "oauth.callback.error.unauthorized_client",
  unsupported_response_type: "oauth.callback.error.unsupported_response_type",
  invalid_scope: "oauth.callback.error.invalid_scope",
  server_error: "oauth.callback.error.server_error",
  temporarily_unavailable: "oauth.callback.error.temporarily_unavailable",
};

/**
 * Map an OAuth `error=` query param to a user-readable explanation.
 * Falls back to a generic "refusal" message — never echoes the raw
 * input back to the rendered HTML, since that surface is reachable
 * by anyone who can craft a redirect to the gateway.
 */
export function friendlyOauthError(raw: string, locale: SupportedLocale = DEFAULT_LOCALE): string {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed && trimmed in OAUTH_ERROR_KEYS) {
    return gt(locale, OAUTH_ERROR_KEYS[trimmed]!);
  }
  return gt(locale, "oauth.callback.error.generic");
}

/** Whether `raw`, an OAuth `error=` value, says the user declined. */
export function isDenial(raw: string): boolean {
  return raw.trim().toLowerCase() === "access_denied";
}

const HEADING_KEYS = {
  success: "oauth.callback.headingSuccess",
  cancelled: "oauth.callback.headingCancelled",
  error: "oauth.callback.headingError",
} as const;

/**
 * Render a small self-contained HTML page for the OAuth callback
 * landing. The message flows only through `escapeHtml` — never untrusted
 * markup.
 *
 * The page renders identically across providers / errors so a
 * crafted callback can't choose a "richer" branch with more attack
 * surface. Inline CSS keeps it standalone (no portal asset deps,
 * no `script-src` to worry about) since this URL is loaded in the
 * user's browser AFTER an external redirect.
 */
export function renderOauthCallbackPage(
  status: "success" | "cancelled" | "error",
  message: string,
  locale: SupportedLocale = DEFAULT_LOCALE,
): string {
  const heading = gt(locale, HEADING_KEYS[status]);
  // A received sign-in can still fail and a cancelled one is the user's choice,
  // so only a failure gets a colour.
  const accent = status === "error" ? "#c0392b" : "#1a1a1a";
  const safeMessage = escapeHtml(message);
  return `<!DOCTYPE html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(gt(locale, "oauth.callback.title", { heading }))}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; background: #fafafa; color: #1a1a1a; margin: 0; padding: 48px 16px; }
  main { max-width: 480px; margin: 0 auto; background: #fff; border-radius: 8px; padding: 32px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); }
  h1 { margin: 0 0 12px; font-size: 18px; color: ${accent}; }
  p { margin: 0 0 12px; line-height: 1.5; }
  .hint { color: #666; font-size: 13px; }
</style>
</head>
<body>
<main>
  <h1>${escapeHtml(heading)}</h1>
  <p>${safeMessage}</p>
  <p class="hint">${escapeHtml(gt(locale, "oauth.callback.closeWindow"))}</p>
</main>
</body>
</html>`;
}

const HTML_ESCAPE_RE = /[&<>"'`=\/]/g;
const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "`": "&#96;",
  "=": "&#61;",
  "/": "&#47;",
};

/** Minimal HTML-attribute-safe escaper for the callback page. */
export function escapeHtml(s: string): string {
  return s.replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPES[ch] ?? ch);
}
