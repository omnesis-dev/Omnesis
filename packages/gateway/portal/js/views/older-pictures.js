// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Older pictures, on the pages of the two models that read pictures: the
// sources that hold pictures from before the gateway kept small copies, each
// with its own button to fetch them again. Nothing starts by itself, and
// nothing here deletes: it is always an in-place resync of the pictures only.

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { cancelContentPass, resyncSource } from "../api.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { sourceIcon, sourceLabel } from "../lib/format.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { RESYNC_IN_PLACE } from "../lib/resync-options.js";
import { sourceAccountOf } from "../lib/source-id.js";

const PICTURES = "pictures";
const ACTIVE = new Set(["waiting", "running"]);

/** The account of a source that names one. */
function accountOf(sourceId) {
  const account = sourceAccountOf(sourceId);
  return account && account !== "local" ? account : null;
}

/** A source named on its own, where two accounts of one type could be meant. */
function fullName(sourceId) {
  const account = accountOf(sourceId);
  return account ? `${sourceLabel(sourceId)} (${account})` : sourceLabel(sourceId);
}

/** Whether the gateway can only read the whole source again to find its pictures. */
const readsWhole = (pass) =>
  pass.narrow === false || (!ACTIVE.has(pass.state) && pass.note === "whole-source");

/** Where a started pass stands, or null before it starts. */
function passText({ state, paused, reason, seen = 0, added = 0 }) {
  if (paused && ACTIVE.has(state)) return t("settings.models.older.paused");
  if (state === "waiting") return t("settings.models.older.waiting");
  if (state === "running") {
    return t("settings.models.older.running", { count: seen, seen: formatNumber(seen), added: formatNumber(added) });
  }
  if (state === "done") return t("settings.models.older.done", { count: added, added: formatNumber(added) });
  if (state === "failed") return t(reason ? "settings.models.older.failedReason" : "settings.models.older.failed", { reason });
  return null;
}

/** `stoppedAt` is how many pictures had been added when the owner stopped the pass here. */
function OlderPicturesRow({ pass, busy, error, stoppedAt, onStart, onStop }) {
  const { sourceId, state } = pass;
  const name = fullName(sourceId);
  const account = accountOf(sourceId);
  const active = ACTIVE.has(state);
  // Some could not be read: they can be asked for again.
  const unread = active ? 0 : (pass.failed ?? 0);
  const finished = state === "done" && unread === 0;
  const whole = readsWhole(pass);
  const again = state === "failed" || state === "done";
  const include = t("settings.models.older.includeAria", { source: name });
  const progress = passText(pass)
    ?? (stoppedAt === undefined ? null : t("settings.models.older.stopped", { count: stoppedAt, added: formatNumber(stoppedAt) }));
  // What to know before starting, said again when it can be started again.
  const notes = finished ? [] : [
    state === "failed" && pass.reason ? t("settings.models.older.fetchedKept") : null,
    unread > 0 ? t("settings.models.older.unreadable", { count: unread, failed: formatNumber(unread) }) : null,
    whole ? t(active ? "settings.models.older.wholeRunning" : "settings.models.older.wholeSource") : null,
    !active && pass.note === "may-miss-expired" ? t("settings.models.older.mayMiss") : null,
    !active && pass.note === "may-miss-inline" ? t("settings.models.older.mayMissInline") : null,
  ].filter(Boolean);
  return html`<li data-source=${sourceId}>
    <span class="image-search-source-icon">${sourceIcon(sourceId)}</span>
    <span class="image-search-source">
      <span>${sourceLabel(sourceId)}</span>
      ${account ? html`<small>${account}</small>` : null}
      ${progress
        ? html`<span class="older-pictures-progress" role="status" tabindex="-1">
            ${active && !pass.paused ? html`<span class="source-filter-spinner" aria-hidden="true"></span>` : null}${progress}
          </span>`
        : null}
      ${notes.map((note) => html`<small key=${note}>${note}</small>`)}
      ${error ? html`<small class="older-pictures-error" role="alert">${error}</small>` : null}
    </span>
    ${active
      ? whole
        ? null
        : html`<button type="button" class="btn-tiny" disabled=${busy} aria-label=${t("settings.models.older.stopAria", { source: name })} onClick=${onStop}>${t("settings.models.older.stop")}</button>`
      : finished
        ? null
        : html`<button type="button" class="btn-tiny" disabled=${busy} aria-label=${again ? `${t("settings.models.older.again")}: ${include}` : include} onClick=${onStart}>
            ${t(again ? "settings.models.older.again" : "settings.models.older.include")}
          </button>`}
  </li>`;
}

/**
 * `imageSearch` is what `useImageSearch` returns; a gateway without passes
 * draws nothing. `modelChosen` says a model will read the fetched pictures.
 */
export function OlderPictures({ imageSearch, modelChosen = true }) {
  const [busySource, setBusySource] = useState(null);
  const [asking, setAsking] = useState(null); // the source a whole read is asked about
  const [errors, setErrors] = useState({}); // by source
  const [stopped, setStopped] = useState({}); // pictures added by the pass stopped here, by source
  const [refocus, setRefocus] = useState(null); // the row whose button was pressed
  const list = useRef(null);
  const passes = imageSearch.status?.olderPictures;

  // The pressed button is gone or says something else: stay in its row.
  useEffect(() => {
    if (!refocus) return;
    const row = [...(list.current?.children ?? [])].find((item) => item.dataset.source === refocus);
    (row?.querySelector("button") ?? row?.querySelector("[role=status]"))?.focus();
    setRefocus(null);
  }, [refocus]);

  if (!Array.isArray(passes)) return null;

  const run = async (sourceId, work, errorText) => {
    setBusySource(sourceId);
    setErrors((current) => ({ ...current, [sourceId]: null }));
    try {
      await work();
      await imageSearch.refresh();
    } catch (failure) {
      setErrors((current) => ({ ...current, [sourceId]: failure?.serverMessage ?? errorText }));
    } finally {
      setBusySource(null);
      setRefocus(sourceId);
    }
  };
  const start = (sourceId) => {
    setAsking(null);
    setStopped(({ [sourceId]: _, ...others }) => others);
    return run(
      sourceId,
      () => resyncSource(sourceId, { mode: RESYNC_IN_PLACE, content: PICTURES }),
      t("settings.models.older.startError"),
    );
  };
  const stop = ({ sourceId, added = 0 }) => run(
    sourceId,
    async () => {
      await cancelContentPass(sourceId, PICTURES);
      setStopped((current) => ({ ...current, [sourceId]: added }));
    },
    t("settings.models.older.stopError"),
  );

  return html`<section class="image-search-copies older-pictures">
    <h3>${t("settings.models.older.title")}</h3>
    ${passes.length > 0
      ? html`<p class="cap-detail-desc">${t(modelChosen ? "settings.models.older.intro" : "settings.models.older.introOff")} ${t("settings.models.older.keeps")}</p>
          <ul ref=${list}>
            ${passes.map((pass) => html`<${OlderPicturesRow}
              key=${pass.sourceId}
              pass=${pass}
              busy=${busySource === pass.sourceId}
              error=${errors[pass.sourceId]}
              stoppedAt=${stopped[pass.sourceId]}
              onStart=${() => (readsWhole(pass) ? setAsking(pass.sourceId) : start(pass.sourceId))}
              onStop=${() => stop(pass)}
            />`)}
          </ul>`
      : null}
    <p class="cap-detail-desc">${t("settings.models.older.phones")}</p>
    <${ConfirmModal}
      open=${asking !== null}
      title=${t("settings.models.older.wholeTitle", { source: asking ? fullName(asking) : "" })}
      body=${`${t("settings.models.older.longRead")} ${t("settings.models.older.nothingDeleted")}`}
      confirmLabel=${t("settings.models.image.reembedConfirm")}
      cancelLabel=${t("settings.models.keyForm.cancel")}
      onConfirm=${() => start(asking)}
      onCancel=${() => setAsking(null)}
    />
  </section>`;
}
