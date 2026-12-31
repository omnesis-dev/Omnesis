// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Image search on its capability page, under the model that serves it: what
// turning it on does, how far the kept copies are embedded, and the copies
// themselves by source, with the ways to delete them or embed them again.

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { deleteSourcePreviews, getAdminSources, reembedImages } from "../api.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { sourceAccountLabel, sourceFullLabel, sourceIcon, sourceLabel } from "../lib/format.js";
import { imageSearchProgressText } from "../lib/image-search.js";
import { t } from "../lib/i18n.js";
import { formatByteSize, formatNumber } from "../lib/locale-format.js";
import { modelReasonText, needsOwner } from "../lib/model-reason.js";
import { isWaiting } from "../lib/model-pending.js";
import { ModelProgressBar, WaitingWork } from "./model-pending.js";
import { OlderPictures } from "./older-pictures.js";

const SETUP_DOCS_URL = "https://omnesis.dev/docs/experimental#image-search";

/** What image search needs, and how to get there from nothing. */
export function ImageModelSteps() {
  return html`<div class="image-search-steps">
    <p>${t("settings.models.image.needs")}</p>
    <ol>
      <li>${t("settings.models.image.stepStart")}</li>
      <li>${t("settings.models.image.stepAdd")}</li>
      <li>${t("settings.models.image.stepChoose")}</li>
    </ol>
    <a href=${SETUP_DOCS_URL} target="_blank" rel="noreferrer">${t("settings.models.image.showHow")}</a>
  </div>`;
}

function Explanation() {
  return html`<div class="cap-detail-hint image-search-about">
    <${ImageModelSteps} />
  </div>`;
}

/**
 * The state of the assigned model: the work waiting for it (`pending`) or its
 * progress, and why it cannot run.
 */
function Status({ status, pending, assignmentReason, busy, onReembed }) {
  const { state } = status;
  if (state === "unavailable") {
    // The card above already gives the assignment's own reason.
    const text = modelReasonText(status);
    const reason = text !== assignmentReason ? text : null;
    return html`
      ${reason ? html`<div class="cap-detail-warn" role="status">${reason}</div>` : null}
      ${isWaiting(pending) ? html`<div class="image-search-status"><${WaitingWork} entry=${pending} title=${t("settings.models.image.title")} goesOn=${!needsOwner(status)} /></div>` : null}
    `;
  }
  const reembed = status.images > 0
    ? html`<button type="button" class="btn-tiny" disabled=${busy} onClick=${onReembed}>${t("settings.models.image.reembed")}</button>`
    : null;
  return html`<div class="image-search-status">
    ${isWaiting(pending)
      ? html`<${WaitingWork} entry=${pending} title=${t("settings.models.image.title")}>${reembed}<//>`
      : html`<div class="image-search-line">
            <strong role="status">${imageSearchProgressText(status)}</strong>
            ${reembed}
          </div>
          ${state === "indexing" ? html`<${ModelProgressBar} label=${t("settings.models.image.title")} done=${status.embedded} total=${status.images} />` : null}`}
    ${status.servingPrevious ? html`<p>${t("settings.models.image.servingPrevious")}</p>` : null}
    ${status.failed > 0 ? html`<p>${t("settings.models.image.failed", { count: status.failed, images: formatNumber(status.failed) })}</p>` : null}
    ${status.remote ? html`<p>${t("settings.models.image.remoteNote", { recipient: status.recipient ?? status.model, model: status.model })}</p>` : null}
  </div>`;
}

function Copies({ status, busy, onDelete, headingRef }) {
  const sources = (status.sources ?? []).filter((source) => source.images > 0);
  if (sources.length === 0) return null;
  return html`<section class="image-search-copies">
    <div class="image-search-line">
      <h3 ref=${headingRef} tabindex="-1">${t("settings.models.image.copiesTitle")}</h3>
      <span class="image-search-size">${formatByteSize(status.bytes)}</span>
    </div>
    <p class="cap-detail-desc">${t("settings.models.image.copiesDesc")}</p>
    <ul>
      ${sources.map((source) => {
        const name = sourceLabel(source.sourceId);
        const account = sourceAccountLabel(source.sourceId);
        return html`<li key=${source.sourceId}>
          <span class="image-search-source-icon">${sourceIcon(source.sourceId)}</span>
          <span class="image-search-source">
            <span>${name}</span>
            ${account ? html`<small>${account}</small>` : null}
          </span>
          <span class="image-search-count">
            ${t("settings.models.image.count", { count: source.images, images: formatNumber(source.images) })} · ${formatByteSize(source.bytes)}
          </span>
          <button
            type="button"
            class="btn-tiny danger"
            aria-label=${t("settings.models.image.deleteAria", { source: sourceFullLabel(source.sourceId) })}
            disabled=${busy}
            onClick=${() => onDelete(source)}
          >${t("settings.models.image.delete")}</button>
        </li>`;
      })}
    </ul>
  </section>`;
}

/** Sources a phone or browser sends; whether new copies are made is decided there. */
function usePushedSources() {
  const [ids, setIds] = useState(() => new Set());
  useEffect(() => {
    let live = true;
    getAdminSources().then(
      ({ items }) => { if (live) setIds(new Set((items ?? []).filter((s) => s.pushBased).map((s) => s.id))); },
      () => {},
    );
    return () => { live = false; };
  }, []);
  return ids;
}

/**
 * `keepsDescriptions` says the gateway writes descriptions, which outlive the
 * copies they came from; `describes` that a model is chosen for them.
 */
export function ImageSearchSection({ imageSearch, pending = null, assignmentReason = null, keepsDescriptions = false, describes = false, imageCaptions = null }) {
  const { status, failed, refresh } = imageSearch;
  const [asking, setAsking] = useState(null); // null | { kind: "reembed" } | { kind: "delete", source }
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null); // { error: boolean, text, whileState? }
  const pushed = usePushedSources();
  const copiesHeading = useRef(null);
  const page = useRef(null);

  if (!status) {
    return html`<${Explanation} />
      ${failed ? html`<div class="cap-detail-warn" role="alert">${t("settings.models.image.loadError")}</div>` : null}`;
  }

  /** `whileState` is the only state in which what `work` says is still true. */
  const run = async (work, errorText, whileState) => {
    setAsking(null);
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ error: false, text: await work(), whileState });
      await refresh();
    } catch (error) {
      setMessage({ error: true, text: error?.serverMessage ?? errorText });
    } finally {
      setBusy(false);
    }
  };
  const reembed = () => run(async () => {
    await reembedImages();
    return t("settings.models.image.reembedStarted");
  }, t("settings.models.image.reembedError"), "indexing");
  const deleteCopies = async (source) => {
    await run(async () => {
      const { deleted } = await deleteSourcePreviews(source.sourceId);
      return t("settings.models.image.deleted", { count: deleted, images: formatNumber(deleted) });
    }, t("settings.models.image.deleteError"));
    // The pressed row is gone, and with the last one the whole list.
    (copiesHeading.current ?? page.current)?.focus();
  };

  const deleting = asking?.kind === "delete" ? asking.source : null;
  return html`<div class="image-search" ref=${page} tabindex="-1">
    ${status.state === "off"
      ? html`<${Explanation} />`
      : html`<${Status} status=${status} pending=${pending} assignmentReason=${assignmentReason} busy=${busy} onReembed=${() => setAsking({ kind: "reembed" })} />`}
    ${message && (!message.whileState || message.whileState === status?.state) ? html`<div class=${message.error ? "cap-detail-warn" : "cap-detail-hint"} role=${message.error ? "alert" : "status"}>${message.text}</div>` : null}
    <${Copies} status=${status} busy=${busy} headingRef=${copiesHeading} onDelete=${(source) => setAsking({ kind: "delete", source })} />
    <${OlderPictures} imageSearch=${imageSearch} imageCaptions=${imageCaptions?.status} modelChosen=${status.state !== "off" || describes} />
    ${status.olderPictures ? null : html`<p class="cap-detail-hint">${t("settings.models.image.phonePhotos")}</p>`}
    <${ConfirmModal}
      open=${asking !== null}
      title=${deleting ? t("settings.models.image.deleteTitle", { source: sourceFullLabel(deleting.sourceId) }) : t("settings.models.image.reembedTitle")}
      body=${deleting
        ? [
            t(pushed.has(deleting.sourceId) ? "settings.models.image.deleteBodyDevice" : "settings.models.image.deleteBody"),
            keepsDescriptions ? t("settings.models.caption.deleteKeeps") : null,
          ].filter(Boolean).join(" ")
        : html`<p>${t("settings.models.image.reembedBody")}</p>
            ${status.remote ? html`<p>${t("settings.models.image.charges")}</p>` : null}`}
      confirmLabel=${deleting ? t("settings.models.image.delete") : t("settings.models.image.reembedConfirm")}
      cancelLabel=${t("settings.models.keyForm.cancel")}
      destructive=${deleting !== null}
      onConfirm=${() => (deleting ? deleteCopies(deleting) : reembed())}
      onCancel=${() => setAsking(null)}
    />
  </div>`;
}

/** Asked before a model outside the gateway's machine is given the copies. */
export function remoteImageConfirmation({ recipient, allowsRemote }) {
  return {
    title: t("settings.models.image.remoteTitle", { recipient }),
    body: html`
      <p>${t("settings.models.image.remoteBody", { recipient })}</p>
      <p>${t("settings.models.image.charges")}</p>
      ${allowsRemote ? null : html`<p>${t("settings.models.image.remotePermission")}</p>`}
    `,
    confirmLabel: t("settings.models.image.remoteConfirm"),
  };
}
