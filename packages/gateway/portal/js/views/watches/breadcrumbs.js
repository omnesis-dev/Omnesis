// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where a page sits in the one tree of watches: Watches › a watch › a firing.
 *
 * Every level above the current page is a link, so going back always goes up
 * this tree — never sideways into Debug or Audit. The last crumb is the page
 * itself and is not a link.
 */

import { html } from "htm/preact";

import { t } from "../../lib/i18n.js";
import { navigate } from "../../lib/router.js";
import { WATCHES_PATH } from "../../lib/watch-paths.js";

function plainNavigation(href) {
  return (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    navigate(href);
  };
}

/**
 * @param trail The levels below Watches, outermost first: `{ label, href }`,
 * where the last one is the current page and its `href` is ignored. A label
 * still loading is `null` and renders as an ellipsis rather than shifting the
 * row when it arrives.
 */
export function WatchBreadcrumbs({ trail = [] }) {
  const levels = [{ label: t("content.watches.title"), href: WATCHES_PATH }, ...trail];
  return html`<nav class="watch-breadcrumbs" aria-label=${t("content.watches.breadcrumbs")}>
    <ol>
      ${levels.map((level, index) => {
        const last = index === levels.length - 1;
        const label = level.label ?? "…";
        return html`<li key=${index}>
          ${last || !level.href
            ? html`<span aria-current=${last ? "page" : null}>${label}</span>`
            : html`<a href=${level.href} onClick=${plainNavigation(level.href)}>${label}</a>`}
        </li>`;
      })}
    </ol>
  </nav>`;
}
