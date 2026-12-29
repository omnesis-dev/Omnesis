// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The resyncs of a source's pictures or PDFs alone that are under way or have
// stopped early, under the source's state on the Sources page.

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";

const COPY = {
  pictures: {
    title: "sources.resync.picturesTitle",
    whole: "sources.pass.wholePictures",
    kept: "settings.models.older.fetchedKept",
    unread: "settings.models.older.unreadable",
    gone: "settings.models.older.gone",
  },
  pdfs: {
    title: "sources.resync.pdfsTitle",
    whole: "sources.pass.wholePdfs",
    kept: "sources.pass.pdfsKept",
    unread: "sources.pass.pdfsUnread",
    gone: "sources.pass.pdfsGone",
  },
};

/** What to say about a pass, one sentence or two at a time. */
function linesOf({ content, state, reason, seen = 0, added = 0, failed = 0, gone = 0 }, { paused, whole }) {
  const copy = COPY[content];
  if (state === "failed") {
    return [
      reason
        ? t("settings.models.older.failedReason", { reason })
        : t("settings.models.older.failed"),
      reason ? t(copy.kept) : null,
      failed > gone ? t(copy.unread, { count: failed - gone, failed: formatNumber(failed - gone) }) : null,
      gone > 0 ? t(copy.gone, { count: gone, gone: formatNumber(gone) }) : null,
    ].filter(Boolean);
  }
  const progress = paused
    ? t("settings.models.older.paused")
    : state === "waiting"
      ? t("settings.models.older.waiting")
      : t("sources.pass.running", { seen: formatNumber(seen), added: formatNumber(added) });
  return whole ? [progress, t("settings.models.older.wholeRunning")] : [progress];
}

/** `source` is a Sources row; `onStop(content)` stops one pass, `onRetry(content)` reads it again. */
export function ContentPasses({ source, label, busy, onStop, onRetry }) {
  const passes = (source.contentPasses ?? []).filter(
    ({ content, state }) =>
      Object.hasOwn(COPY, content) && ["waiting", "running", "failed"].includes(state),
  );
  return passes.map((pass) => {
    const failed = pass.state === "failed";
    const name = t(COPY[pass.content].title);
    // A source read as a whole cannot be stopped halfway.
    const narrow = source.resyncContents?.find(({ content }) => content === pass.content)?.narrow;
    const whole = pass.whole === true || narrow === false;
    const title = whole && !failed ? t(COPY[pass.content].whole) : name;
    const [first, ...rest] = linesOf(pass, { paused: source.enabled === false, whole });
    const button = (onClick, text, aria) => html`<button
      type="button"
      class="btn-tiny"
      disabled=${busy}
      aria-label=${t(aria, { content: name, source: label })}
      onClick=${() => onClick(pass.content)}
    >
      ${t(text)}
    </button>`;
    return html`<div class="source-content-pass" key=${pass.content}>
      <span role="status"><strong>${title}</strong> ${first}${rest.map((line) => html`<small key=${line}>${line}</small>`)}</span>
      ${failed
        ? button(onRetry, "settings.models.older.again", "sources.pass.againAria")
        : whole
          ? null
          : button(onStop, "settings.models.older.stop", "sources.pass.stopAria")}
    </div>`;
  });
}
