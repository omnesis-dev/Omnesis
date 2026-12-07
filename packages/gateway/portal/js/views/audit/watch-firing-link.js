// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * An Answer exchange an agent made about a watch firing names that firing
 * (`watchFiring` on the exchange). The row says so in passing; the exchange's
 * page names the watch and links the firing. A gateway that does not link
 * them sends no field, and nothing is shown.
 */

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";

import { getWatchV2Watch } from "../../api.js";
import { t } from "../../lib/i18n.js";
import { navigate } from "../../lib/router.js";
import { watchFiringPageHref } from "../../lib/watch-paths.js";
import { installedWatchDocument, installedWatchSummary } from "../watches/vocabulary.js";

const present = (value) => typeof value === "string" && value.length > 0;

/** The firing an exchange is about, or null when it names none it can link. */
export function exchangeWatchFiring(exchange) {
  const link = exchange?.watchFiring;
  if (!link || typeof link !== "object") return null;
  if (!present(link.firingId) || !present(link.subscriptionId)) return null;
  return {
    firingId: link.firingId,
    subscriptionId: link.subscriptionId,
    watchId: present(link.watchId) ? link.watchId : null,
  };
}

/** The firing's page, under its watch when the link names one. */
export function watchFiringHref(link) {
  return watchFiringPageHref(link.watchId ?? link.subscriptionId, link.firingId);
}

/** The muted note on an Answer row; the row stays one link to the exchange. */
export function ExchangeWatchFiringNote({ exchange }) {
  if (!exchangeWatchFiring(exchange)) return null;
  return html`<span class="privacy-feed-watch-firing">${t("audit.watchFiring.row")}</span>`;
}

/** The watch's own words for it, read once when the link names a watch. */
function useWatchLabel(watchId) {
  const [label, setLabel] = useState(null);
  useEffect(() => {
    setLabel(null);
    if (!watchId) return undefined;
    let live = true;
    getWatchV2Watch(watchId)
      .then((payload) => {
        const watch = installedWatchDocument(payload);
        if (live && watch) setLabel(installedWatchSummary(watch));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [watchId]);
  return label;
}

/** On the exchange's page: which watch firing it was about, and the way to it. */
export function ExchangeWatchFiring({ exchange }) {
  const link = exchangeWatchFiring(exchange);
  const label = useWatchLabel(link?.watchId ?? null);
  if (!link) return null;
  const href = watchFiringHref(link);
  return html`<p class="privacy-exchange-watch-firing">
    <span>${label ? t("audit.watchFiring.named", { watch: label }) : t("audit.watchFiring.row")}</span>
    <a
      class="watch-link"
      href=${href}
      onClick=${(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        navigate(href);
      }}
    >${t("audit.watchFiring.open")}</a>
  </p>`;
}
