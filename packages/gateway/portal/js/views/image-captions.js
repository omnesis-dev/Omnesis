// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Image descriptions on their capability page, under the model that writes
// them: what turning them on does, how many pictures are described, and the
// question asked before a model is given the pictures.

import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { patchAdminConfig, redescribeImages } from "../api.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { imageCaptionsProgress, imageCaptionsProgressText } from "../lib/image-search.js";
import { t } from "../lib/i18n.js";
import { sourceLabel } from "../lib/format.js";
import { formatList, formatNumber } from "../lib/locale-format.js";
import { modelReasonText, needsOwner } from "../lib/model-reason.js";
import { isWaiting, waitingText } from "../lib/model-pending.js";
import { ModelProgressBar, WaitingWork } from "./model-pending.js";
import { OlderPictures } from "./older-pictures.js";

const describeExistingPatch = (describeExisting) => ({ inference: { imageCaptions: { describeExisting } } });

function Explanation({ status }) {
  return html`<div class="cap-detail-hint image-search-about">
    <p>${t("settings.models.caption.needs")}</p>
    <p>${t("settings.models.caption.byAi")}</p>
    ${status?.images > 0
      ? html`<p>${t("settings.models.caption.existing", { count: status.images, images: formatNumber(status.images) })} ${t("settings.models.caption.existingChoice")}</p>`
      : null}
  </div>`;
}

/**
 * The state of the assigned model: the work waiting for it (`pending`) or its
 * progress, and that it cannot run now.
 * The card above gives the assignment's own reason, so it is not said twice.
 */
function Status({ status, pending, assignmentReason, busy, onRedescribe, onRetryFailed, onDescribeExisting }) {
  if (status.state === "unavailable") {
    const described = status.described ?? 0;
    const reason = modelReasonText(status);
    return html`<div class="image-search-status" role="status">
      <strong>${t(needsOwner(status) ? "settings.models.caption.stopped" : "settings.models.caption.unavailable")}</strong>
      ${isWaiting(pending) ? html`<p>${waitingText(pending)}</p>` : null}
      ${described > 0 ? html`<p>${t("settings.models.caption.ready", { count: described, images: formatNumber(described) })}</p>` : null}
      ${status.again > 0 ? html`<p>${t("settings.models.caption.againKeeps")}</p>` : null}
      ${reason && reason !== assignmentReason ? html`<p class="cap-detail-desc">${reason}</p>` : null}
    </div>`;
  }
  return html`<div class="image-search-status">
    ${isWaiting(pending)
      ? html`<${WaitingWork} entry=${pending} title=${t("settings.models.caption.title")} />`
      : html`<div class="image-search-line">
            <strong role="status">${imageCaptionsProgressText(status)}</strong>
            ${status.state === "ready" && status.images > 0
              ? html`<button type="button" class="btn-tiny" disabled=${busy} onClick=${onRedescribe}>${t("settings.models.caption.redescribe")}</button>`
              : null}
          </div>
          ${status.state === "describing" ? html`<${ModelProgressBar} label=${t("settings.models.caption.title")} ...${imageCaptionsProgress(status)} />` : null}`}
    ${status.again > 0 ? html`<p>${t("settings.models.caption.againKeeps")}</p>` : null}
    ${status.describeExisting === false
      ? html`<div class="image-search-line">
          <p>${t("settings.models.caption.newOnly")}</p>
          <button type="button" class="btn-tiny" disabled=${busy} onClick=${onDescribeExisting}>${t("settings.models.caption.describeExisting")}</button>
        </div>`
      : null}
    ${status.nothing > 0 ? html`<p>${t("settings.models.caption.nothing", { count: status.nothing, images: formatNumber(status.nothing) })}</p>` : null}
    ${status.failed > 0
      ? html`<div class="image-search-line">
          <p>${t("settings.models.caption.failed", { count: status.failed, images: formatNumber(status.failed) })}</p>
          ${status.state === "ready" && status.retriesFailed === true
            ? html`<button type="button" class="btn-tiny" disabled=${busy} onClick=${onRetryFailed}>${t("settings.models.caption.retryFailed")}</button>`
            : null}
        </div>`
      : null}
    ${status.recipient && status.model ? html`<p>${t("settings.models.image.remoteNote", { recipient: status.recipient, model: status.model })}</p>` : null}
    <p>${t("settings.models.caption.byAi")}</p>
  </div>`;
}

export function ImageCaptionsSection({ imageCaptions, imageSearch, pending = null, assignmentReason = null }) {
  const { status, failed, refresh } = imageCaptions;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null); // { error: boolean, text, whileState? }

  /** `whileState` is the only state in which what `work` says is still true. */
  const run = async (work, errorText, whileState) => {
    setAsking(false);
    setBusy(true);
    setMessage(null);
    try {
      const text = await work();
      if (text) setMessage({ error: false, text, whileState });
      await refresh();
    } catch (error) {
      setMessage({ error: true, text: error?.serverMessage ?? errorText });
    } finally {
      setBusy(false);
    }
  };
  const redescribe = () => run(async () => {
    await redescribeImages();
    return t("settings.models.caption.redescribeStarted");
  }, t("settings.models.image.reembedError"), "describing");
  const retryFailed = () => run(async () => {
    await redescribeImages({ onlyFailed: true });
    return null;
  }, t("settings.models.image.reembedError"));
  const describeExisting = () => run(async () => {
    const res = await patchAdminConfig(describeExistingPatch(true));
    if (!res.ok) throw new Error(t("settings.models.caption.newOnlyError"));
    return null;
  }, t("settings.models.caption.newOnlyError"));

  return html`<div class="image-search">
    ${!status || status.state === "off"
      ? html`<${Explanation} status=${status} />`
      : html`<${Status}
          status=${status}
          pending=${pending}
          assignmentReason=${assignmentReason}
          busy=${busy}
          onRedescribe=${() => setAsking(true)}
          onRetryFailed=${retryFailed}
          onDescribeExisting=${describeExisting}
        />`}
    ${!status && failed ? html`<div class="cap-detail-warn" role="alert">${t("settings.models.caption.loadError")}</div>` : null}
    ${message && (!message.whileState || message.whileState === status?.state) ? html`<div class=${message.error ? "cap-detail-warn" : "cap-detail-hint"} role=${message.error ? "alert" : "status"}>${message.text}</div>` : null}
    ${!status || status.state === "off" ? null : html`<${OlderPictures} imageSearch=${imageSearch} imageCaptions=${status} />`}
    <${ConfirmModal}
      open=${asking}
      title=${t("settings.models.caption.redescribeTitle")}
      body=${t("settings.models.caption.redescribeBody")}
      confirmLabel=${t("settings.models.caption.redescribeConfirm")}
      cancelLabel=${t("settings.models.keyForm.cancel")}
      onConfirm=${redescribe}
      onCancel=${() => setAsking(false)}
    />
  </div>`;
}

function ExistingPictures({ images, sources = [], initial, charges, onChange }) {
  const [checked, setChecked] = useState(initial);
  return html`<div class="caption-existing">
    <label class="caption-existing-choice">
      <input
        type="checkbox"
        checked=${checked}
        onChange=${(event) => { setChecked(event.currentTarget.checked); onChange(event.currentTarget.checked); }}
      />
      <span>${t("settings.models.caption.describeExistingCount", { count: images, images: formatNumber(images) })}${sources.length > 0
        ? html`<small>${t("settings.models.caption.existingSources", { sources: formatList([...new Set(sources.map(sourceLabel))]) })}</small>`
        : null}<small>${t("settings.models.caption.describeExistingHint")}</small></span>
    </label>
    ${charges ? html`<p>${t("settings.models.image.charges")}</p>` : null}
  </div>`;
}

/**
 * Asked before any model writes descriptions: who receives the small copies
 * when it runs elsewhere, and whether the pictures already here are described
 * too. `recipient` is null for a model on the gateway's own machine.
 * `configPatch` is what the answer adds to the assignment.
 */
export function captionAssignment({ status, model, recipient, allowsRemote }) {
  const images = status?.images ?? 0;
  let describeExisting = status?.describeExisting ?? true;
  return {
    question: {
      title: recipient
        ? t("settings.models.image.remoteTitle", { recipient })
        : t("settings.models.caption.assignTitle", { model }),
      body: html`
        ${recipient ? html`<p>${t("settings.models.caption.remoteBody", { recipient })}</p>` : null}
        <p>${t("settings.models.caption.assignBody")} ${t("settings.models.caption.byAi")}</p>
        ${images > 0
          ? html`<${ExistingPictures} images=${images} sources=${status?.sources} initial=${describeExisting} charges=${Boolean(recipient)} onChange=${(value) => { describeExisting = value; }} />`
          : recipient ? html`<p>${t("settings.models.image.charges")}</p>` : null}
        ${recipient && !allowsRemote ? html`<p>${t("settings.models.image.remotePermission")}</p>` : null}
      `,
      confirmLabel: t(recipient ? "settings.models.image.remoteConfirm" : "settings.models.caption.assignConfirm"),
    },
    configPatch: () => (images > 0 ? describeExistingPatch(describeExisting).inference : {}),
  };
}
