// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The way back from an exchange's page, to the page its link was followed
 * from (`?from=`, see lib/return-path.js).
 *
 * Opened from a watch's firing or from the watch itself, the page sits in the
 * one tree of watches and shows its breadcrumbs: Watches › the watch › the
 * firing › this exchange. Opened from another portal page, one link leads back
 * to it. Opened directly, the link leads to Audit's activity.
 */

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";

import { getWatchV2Watch } from "../../api.js";
import { t } from "../../lib/i18n.js";
import { plainNavigation } from "../../lib/navigation.js";
import { returnPathFrom } from "../../lib/return-path.js";
import { watchPageHref, WATCHES_PATH, WATCH_TABS } from "../../lib/watch-paths.js";
import { formatPrivacyTimeOfDay } from "../shared/privacy-vocabulary.js";
import { WatchBreadcrumbs } from "../watches/breadcrumbs.js";
import { loadWatchFiring } from "../watches/firing.js";
import { installedWatchDocument, installedWatchTitle, subscriptionSummary } from "../watches/vocabulary.js";

const AUDIT_PATH = "/portal/audit";

function segment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * Where a return path sits: a firing's page (`firing`, with its watch, firing
 * and record ids), a watch's page (`watch`), a page under Audit (`audit`), or
 * another portal page (`page`). Null without a path.
 */
export function exchangeOrigin(path) {
  if (!path) return null;
  const url = new URL(path, "https://portal.invalid");
  const parts = url.pathname.replace(/\/+$/, "").split("/").slice(1);
  if (url.pathname.startsWith(`${WATCHES_PATH}/`) && parts.length >= 3) {
    const watchId = segment(parts[2]);
    if (watchId && parts[3] === "firings" && parts.length === 5) {
      const firingId = segment(parts[4]);
      if (firingId) return { kind: "firing", path, watchId, firingId, recordId: url.searchParams.get("record") };
    }
    if (watchId && (parts.length === 3 || WATCH_TABS.includes(parts[3]))) return { kind: "watch", path, watchId };
  }
  if (url.pathname === AUDIT_PATH || url.pathname.startsWith(`${AUDIT_PATH}/`)) return { kind: "audit", path };
  return { kind: "page", path };
}

/** The watch, and the firing when the origin is one, that the crumbs name. */
function useOriginCrumbs(origin) {
  const [crumbs, setCrumbs] = useState({ watch: null, firing: null, subscription: null });
  const key = origin ? `${origin.kind}:${origin.path}` : "";
  useEffect(() => {
    setCrumbs({ watch: null, firing: null, subscription: null });
    if (origin?.kind !== "firing" && origin?.kind !== "watch") return undefined;
    let live = true;
    const read = origin.kind === "firing"
      ? loadWatchFiring({ ownerId: origin.watchId, firingId: origin.firingId, recordId: origin.recordId })
      : getWatchV2Watch(origin.watchId).then((payload) => ({ watch: installedWatchDocument(payload), firing: null, subscription: null }));
    read
      .then(({ watch, firing, subscription }) => {
        if (live) setCrumbs({ watch: watch ?? null, firing: firing ?? null, subscription: subscription ?? null });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key]);
  return crumbs;
}

/**
 * The crumbs below Watches for an exchange opened from a watch or one of its
 * firings, ending with the exchange itself (`current`). A label not read yet
 * is null and shows as an ellipsis.
 */
export function exchangeWatchTrail(origin, { watch = null, firing = null, subscription = null } = {}, current = null) {
  const watchLabel = watch ? installedWatchTitle(watch) : subscription ? subscriptionSummary(subscription) : null;
  if (origin.kind === "watch") {
    return [{ label: watchLabel, href: origin.path }, { label: current }];
  }
  const firedAt = firing ? (Number.isFinite(firing.firedAt) ? firing.firedAt : firing.createdAt) : null;
  return [
    { label: watchLabel, href: watchPageHref(watch?.id ?? origin.watchId) },
    { label: firing ? t("content.watches.firing.crumb", { time: formatPrivacyTimeOfDay(firedAt) }) : null, href: origin.path },
    { label: current },
  ];
}

/** The way back from an exchange's page. */
export function ExchangeBackNav({ search = typeof location === "undefined" ? "" : location.search }) {
  const origin = exchangeOrigin(returnPathFrom(search));
  const crumbs = useOriginCrumbs(origin);
  if (origin?.kind === "firing" || origin?.kind === "watch") {
    return html`<${WatchBreadcrumbs} trail=${exchangeWatchTrail(origin, crumbs, t("access.audit.detail.exchangeCrumb"))} />`;
  }
  const href = origin?.path ?? AUDIT_PATH;
  const label = !origin || origin.kind === "audit"
    ? t("access.audit.activity.backToActivity")
    : t("access.audit.detail.back");
  return html`<a class="doc-back" href=${href} onClick=${plainNavigation(href)}>${label}</a>`;
}
