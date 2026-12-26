// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Older pictures, on the pages of the two models that read pictures: the
// sources that hold pictures from before the gateway kept small copies, each
// with its own button to fetch them again. Nothing starts by itself, and
// nothing here deletes: it is always an in-place resync of the pictures only.

import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { cancelContentPass, resyncSource } from "../api.js";
import { sourceIcon, sourceLabel } from "../lib/format.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { RESYNC_IN_PLACE } from "../lib/resync-options.js";
import { sourceAccountOf } from "../lib/source-id.js";

const PICTURES = "pictures";
const ACTIVE = new Set(["waiting", "running"]);

/** Where a started pass stands, or null before it starts. */
function passText({ state, paused, seen = 0, added = 0 }) {
  if (paused && ACTIVE.has(state)) return t("settings.models.older.paused");
  if (state === "waiting") return t("settings.models.older.waiting");
  if (state === "running") {
    return t("settings.models.older.running", { count: seen, seen: formatNumber(seen), added: formatNumber(added) });
  }
  if (state === "done") return t("settings.models.older.done", { count: added, added: formatNumber(added) });
  if (state === "failed") return t("settings.models.older.failed");
  return null;
}

function OlderPicturesRow({ pass, busy, onStart, onStop }) {
  const { sourceId, state } = pass;
  const name = sourceLabel(sourceId);
  const account = sourceAccountOf(sourceId);
  const active = ACTIVE.has(state);
  // Some could not be read: they can be asked for again.
  const unread = active ? 0 : (pass.failed ?? 0);
  const finished = state === "done" && unread === 0;
  // A source read again in full goes on to the end: the gateway refuses to stop it.
  const wholeSource = pass.narrow === false || (!active && pass.note === "whole-source");
  const again = state === "failed" || state === "done";
  const include = t("settings.models.older.includeAria", { source: name });
  const progress = passText(pass);
  // What to know before starting, said again when it can be started again. That
  // the whole source is read is said while it is, since it cannot be stopped.
  const notes = finished ? [] : [
    unread > 0 ? t("settings.models.older.unreadable", { count: unread, failed: formatNumber(unread) }) : null,
    wholeSource ? t("settings.models.older.wholeSource") : null,
    !active && pass.note === "may-miss-expired" ? t("settings.models.older.mayMiss") : null,
    !active && pass.note === "may-miss-inline" ? t("settings.models.older.mayMissInline") : null,
  ].filter(Boolean);
  return html`<li>
    <span class="image-search-source-icon">${sourceIcon(sourceId)}</span>
    <span class="image-search-source">
      <span>${name}</span>
      ${account && account !== "local" ? html`<small>${account}</small>` : null}
      ${progress ? html`<span class="older-pictures-progress" role="status">${progress}</span>` : null}
      ${notes.map((note) => html`<small key=${note}>${note}</small>`)}
    </span>
    ${active && wholeSource ? null : active
      ? html`<button type="button" class="btn-tiny" disabled=${busy} aria-label=${t("settings.models.older.stopAria", { source: name })} onClick=${onStop}>${t("settings.models.older.stop")}</button>`
      : finished
        ? null
        : html`<button type="button" class="btn-tiny" disabled=${busy} aria-label=${again ? `${t("settings.models.older.again")}: ${include}` : include} onClick=${onStart}>
            ${t(again ? "settings.models.older.again" : "settings.models.older.include")}
          </button>`}
  </li>`;
}

/** `imageSearch` is what `useImageSearch` returns; a gateway without passes draws nothing. */
export function OlderPictures({ imageSearch }) {
  const [busySource, setBusySource] = useState(null);
  const [error, setError] = useState(null);
  const passes = imageSearch.status?.olderPictures;
  if (!Array.isArray(passes)) return null;

  const run = async (sourceId, work, errorText) => {
    setBusySource(sourceId);
    setError(null);
    try {
      await work();
      await imageSearch.refresh();
    } catch (failure) {
      setError(failure?.serverMessage ?? errorText);
    } finally {
      setBusySource(null);
    }
  };

  return html`<section class="image-search-copies older-pictures">
    <h3>${t("settings.models.older.title")}</h3>
    ${passes.length > 0
      ? html`<p class="cap-detail-desc">${t("settings.models.older.intro")} ${t("settings.models.older.keeps")}</p>
          ${error ? html`<div class="cap-detail-warn" role="alert">${error}</div>` : null}
          <ul>
            ${passes.map((pass) => html`<${OlderPicturesRow}
              key=${pass.sourceId}
              pass=${pass}
              busy=${busySource === pass.sourceId}
              onStart=${() => run(
                pass.sourceId,
                () => resyncSource(pass.sourceId, { mode: RESYNC_IN_PLACE, content: PICTURES }),
                t("settings.models.older.startError"),
              )}
              onStop=${() => run(
                pass.sourceId,
                () => cancelContentPass(pass.sourceId, PICTURES),
                t("settings.models.older.stopError"),
              )}
            />`)}
          </ul>`
      : null}
    <p class="cap-detail-desc">${t("settings.models.older.phones")}</p>
  </section>`;
}
