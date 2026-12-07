// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where everything about one watch lives in the portal.
 *
 * A watch has one home: the list at `/portal/watches`, one watch at
 * `/portal/watches/<id>` with a tab per view of it, and one firing under the
 * watch at `/portal/watches/<id>/firings/<firingId>`. Every link into a watch,
 * from the Watches list, Audit, a notification or the Debug engine page, is
 * built here so the tree stays one tree.
 *
 * Ids are opaque strings from stores that never promised they would be
 * path-safe, so every segment is encoded rather than interpolated.
 */

export const WATCHES_PATH = "/portal/watches";

/** The tabs of one watch's page, in the order they are shown. */
export const WATCH_TABS = ["activity", "instructions", "delivery", "technical"];

/**
 * One watch's page, on one of its tabs. Activity is the bare path. A journal
 * event (`seq`) is addressed only on the Technical tab, where it lights the
 * path that event took across the watch's graph.
 */
export function watchPageHref(watchId, tab = "activity", seq = null) {
  const base = `${WATCHES_PATH}/${encodeURIComponent(watchId)}`;
  if (!WATCH_TABS.includes(tab) || tab === "activity") return base;
  if (tab === "technical" && Number.isFinite(seq)) {
    return `${base}/technical/${encodeURIComponent(String(seq))}`;
  }
  return `${base}/${tab}`;
}

/** One watch's Technical tab, optionally with one journal event selected. */
export function watchTechnicalHref(watchId, seq = null) {
  return watchPageHref(watchId, "technical", Number.isFinite(seq) ? seq : null);
}

/**
 * One firing's page. `watchOrSubscriptionId` is the watch's id where the
 * caller knows it; a firing record names only the subscription that
 * authorised it, and the firing page resolves that to its watch.
 *
 * `recordId` is that subscription's id, when the caller knows it and it is
 * not already the path's id. It rides along as `?record=` so the page can
 * still read the firing once its watch has been removed: the firing record
 * outlives the watch, and the watch's id alone no longer finds it.
 */
export function watchFiringPageHref(watchOrSubscriptionId, firingId, recordId = null) {
  const path = `${WATCHES_PATH}/${encodeURIComponent(watchOrSubscriptionId)}`
    + `/firings/${encodeURIComponent(firingId)}`;
  return typeof recordId === "string" && recordId.length > 0 && recordId !== watchOrSubscriptionId
    ? `${path}?record=${encodeURIComponent(recordId)}`
    : path;
}

/** The Audit timeline, narrowed to one watch's activity. */
export function watchAuditHref(watchId) {
  return `/portal/audit/watches?watch=${encodeURIComponent(watchId)}`;
}
