// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The page a link was followed from, carried on the link as `?from=<path>`
 * so the page it opens can lead back there rather than to a fixed parent.
 *
 * Only a path inside the portal is ever carried or read back: the value comes
 * from the address bar, so anything else — another origin, a scheme, a
 * protocol-relative `//host` — is dropped, and the page falls back to its own
 * parent.
 */

const PORTAL_PREFIX = "/portal/";
const PARAM = "from";

/** The portal path `value` names, with its query and fragment; null for anything else. */
export function safePortalPath(value) {
  if (typeof value !== "string" || !value.startsWith(PORTAL_PREFIX) || value.includes("\\")) return null;
  let url;
  try {
    url = new URL(value, "https://portal.invalid");
  } catch {
    return null;
  }
  if (url.origin !== "https://portal.invalid" || !url.pathname.startsWith(PORTAL_PREFIX)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** `href` carrying `from` as the page to lead back to; `href` unchanged when `from` is not a portal path. */
export function withReturnPath(href, from) {
  const path = safePortalPath(from);
  if (!path) return href;
  return `${href}${href.includes("?") ? "&" : "?"}${PARAM}=${encodeURIComponent(path)}`;
}

/** The page to lead back to that a query string carries, or null. */
export function returnPathFrom(search) {
  try {
    return safePortalPath(new URLSearchParams(search ?? "").get(PARAM));
  } catch {
    return null;
  }
}

/** The page being shown now, as a path a link can carry. */
export function currentPortalPath() {
  if (typeof location === "undefined") return null;
  return safePortalPath(`${location.pathname}${location.search}`);
}
