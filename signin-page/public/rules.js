// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the sign-in page does, without a browser's own objects so it can be
 * tested alone.
 *
 * Omnesis opens `/start#to=<gateway or "app">&next=<the provider's sign-in>`.
 * The page writes "sign-in <state> goes to <gateway>" in this browser's own
 * storage and opens the provider. The provider ends at `/return?code&state`;
 * the page finds the entry for that state, deletes it, and sends the browser
 * on. Nobody but this browser ever holds the gateway's address: everything
 * after `#` stays out of requests, and the storage is never sent anywhere.
 */

const PREFIX = "signin:";
/** Longer than a gateway keeps a sign-in open. */
const LIFETIME_MS = 20 * 60_000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** What a gateway's callback reads; anything else a provider adds is dropped. */
const FORWARDED = ["code", "state", "scope", "error"];

function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function only(query, name) {
  const values = query.getAll(name);
  return values.length === 1 && values[0] ? values[0] : null;
}

/** `value` as something a sign-in may be handed to, or null. */
export function destination(value) {
  if (value === "app") return value;
  const url = value ? parseUrl(value) : null;
  if (!url || url.origin !== value) return null;
  if (url.protocol === "https:") return value;
  return url.protocol === "http:" && LOOPBACK.has(url.hostname) ? value : null;
}

/** Drops entries of sign-ins that were never finished. */
export function forgetOld(storage, now) {
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  for (const key of keys) {
    if (!key?.startsWith(PREFIX)) continue;
    const at = Number(storage.getItem(key)?.split(" ")[0]);
    if (!(now - at < LIFETIME_MS)) storage.removeItem(key);
  }
}

/**
 * The provider's sign-in to open, with where it goes noted first; null when
 * the link is not one Omnesis makes.
 */
export function start({ hash, returnAddress, providers, storage, now }) {
  const link = new URLSearchParams(hash.replace(/^#/, ""));
  const to = destination(only(link, "to"));
  const next = parseUrl(only(link, "next") ?? "");
  if (!to || !next || !providers.includes(next.origin) || next.username || next.password) {
    return null;
  }
  const state = only(next.searchParams, "state");
  if (!state || only(next.searchParams, "redirect_uri") !== returnAddress) return null;
  forgetOld(storage, now);
  storage.setItem(PREFIX + state, `${now} ${to}`);
  return next.toString();
}

/**
 * Where to send the browser now that the provider is done.
 *
 * `lost` means this browser holds no entry for the sign-in: it began in
 * another browser or profile, or took too long. The address then has to be
 * copied into Omnesis by hand.
 */
export function finish({ search, storage, now }) {
  const query = new URLSearchParams(search);
  const state = only(query, "state");
  if (!state || (!only(query, "code") && !only(query, "error"))) return { kind: "empty" };
  forgetOld(storage, now);
  const entry = storage.getItem(PREFIX + state);
  if (!entry) return { kind: "lost" };
  storage.removeItem(PREFIX + state);
  const to = destination(entry.slice(entry.indexOf(" ") + 1));
  if (!to) return { kind: "lost" };
  const forwarded = new URLSearchParams();
  for (const name of FORWARDED) {
    const value = only(query, name);
    if (value) forwarded.set(name, value);
  }
  return to === "app"
    ? { kind: "app", url: `omnesis://sign-in?${forwarded}` }
    : { kind: "gateway", url: `${to}/oauth/callback?${forwarded}` };
}
