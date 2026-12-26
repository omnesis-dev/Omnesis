// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The resyncs of a source's pictures or PDFs alone that are under way or have
// stopped early, under the source's state on the Sources page.

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";

const TITLES = { pictures: "sources.resync.picturesTitle", pdfs: "sources.resync.pdfsTitle" };

function progressOf({ state, seen = 0, added = 0 }, paused) {
  if (state === "failed") return t("settings.models.older.failed");
  if (paused) return t("settings.models.older.paused");
  if (state === "waiting") return t("settings.models.older.waiting");
  return t("sources.pass.running", { seen: formatNumber(seen), added: formatNumber(added) });
}

/** `source` is a Sources row; `onStop(content)` stops one pass. */
export function ContentPasses({ source, label, busy, onStop }) {
  const passes = (source.contentPasses ?? []).filter(
    ({ content, state }) =>
      Object.hasOwn(TITLES, content) && ["waiting", "running", "failed"].includes(state),
  );
  return passes.map((pass) => {
    const title = t(TITLES[pass.content]);
    // A source read as a whole cannot be stopped halfway.
    const narrow = source.resyncContents?.find(({ content }) => content === pass.content)?.narrow;
    const stops = pass.state !== "failed" && narrow !== false;
    return html`<div class="source-content-pass" role="status" key=${pass.content}>
      <span><strong>${title}</strong> ${progressOf(pass, source.enabled === false)}</span>
      ${stops
        ? html`<button
            type="button"
            class="btn-tiny"
            disabled=${busy}
            aria-label=${t("sources.pass.stopAria", { content: title, source: label })}
            onClick=${() => onStop(pass.content)}
          >
            ${t("settings.models.older.stop")}
          </button>`
        : null}
    </div>`;
  });
}
