// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The items a firing was about, each a link that opens its document at the
 * item.
 *
 * A watch on items fires for one message, note or turn. Linking the document
 * alone would land the reader on a whole day of a chat and leave them to find
 * the line, so each item gets its own link, the item's own time, and — when the
 * gateway says them — who wrote it and a few of its words.
 */

import { html } from "htm/preact";

import { DocumentIcon } from "../../components/document-icon.js";
import { t } from "../../lib/i18n.js";
import { plainNavigation } from "../../lib/navigation.js";
import { sourceTypeOf } from "../../lib/source-id.js";
import { watchFiringItemHref } from "../../lib/watch-items.js";
import { formatPrivacyDate, privacyDateTimeAttribute } from "../shared/privacy-vocabulary.js";
import { watchInstant } from "./vocabulary.js";

/**
 * One item as a link, drawn like the chip a document gets: its picture or its
 * source's icon, and the title of the document the item sits in.
 *
 * `document` is what the caller knows about that document (`title`,
 * `sourceId`), or null: the link works either way, since it is built from the
 * item's own ids.
 */
export function WatchItemLink({ item, document = null }) {
  const href = watchFiringItemHref(item);
  const title = typeof document?.title === "string" && document.title.trim()
    ? document.title.trim()
    : null;
  const sourceId = typeof document?.sourceId === "string" && document.sourceId ? document.sourceId : null;
  return html`<a
    class="doc-chip watch-item-link"
    data-source=${sourceId ? sourceTypeOf(sourceId) : null}
    href=${href}
    onClick=${plainNavigation(href)}
    title=${title ? t("watches.firingItem.openIn", { title }) : t("watches.firingItem.open")}
  >
    ${sourceId ? html`<span class="doc-chip-icon"><${DocumentIcon} documentId=${item.docId} sourceId=${sourceId} /></span>` : null}
    <span class="doc-chip-title">${title ?? t("watches.firingItem.untitled")}</span>
  </a>`;
}

/**
 * What the link says about the item's document. The title the gateway read
 * for where the item sits now wins over the one recorded at firing time, which
 * names a document a re-split day may have replaced.
 */
function itemDocument(item, recorded) {
  const title = typeof item.title === "string" && item.title.trim() ? item.title : null;
  if (!title) return recorded ?? null;
  return { ...(recorded ?? {}), title };
}

/**
 * Every item of a firing: its link, then one line with the item's time, its
 * author and its words. Null when the firing names no item.
 *
 * `items` is the list `readWatchFiringItems` returns. `documents` is whatever
 * the firing says about its documents, as `{ id, title, sourceId }` entries;
 * an item whose document is not among them still links.
 */
export function WatchFiringItems({ items, documents = [] }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const byId = new Map(
    (Array.isArray(documents) ? documents : [])
      .filter((document) => document && typeof document.id === "string")
      .map((document) => [document.id, document]),
  );
  return html`${items.map((item) => {
    const at = watchInstant(item.at);
    return html`<div class="watch-firing-item" key=${`${item.docId}\u0000${item.id}`}>
      <${WatchItemLink} item=${item} document=${itemDocument(item, byId.get(item.docId))} />
      ${at !== null || item.author || item.excerpt
        ? html`<p class="watch-match-reason">
            ${at !== null
              ? html`<time class="watch-match-when" datetime=${privacyDateTimeAttribute(at)}>${formatPrivacyDate(at)}</time>`
              : null}
            ${item.author ? html`<span class="watch-item-author">${t("watches.firingItem.from", { author: item.author })}</span>` : null}
            ${item.excerpt ? html`<q class="watch-match-document">${item.excerpt}</q>` : null}
          </p>`
        : null}
    </div>`;
  })}`;
}
