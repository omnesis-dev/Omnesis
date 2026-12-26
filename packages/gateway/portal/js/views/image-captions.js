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
import { formatNumber } from "../lib/locale-format.js";
import { OlderPictures } from "./older-pictures.js";

const describeExistingPatch = (describeExisting) => ({ inference: { imageCaptions: { describeExisting } } });

function Explanation({ status }) {
  return html`<div class="cap-detail-hint image-search-about">
    <p>${t("settings.models.caption.about")}</p>
    <p>${t("settings.models.caption.needs")}</p>
    <p>${t("settings.models.caption.byAi")}</p>
    ${status?.images > 0
      ? html`<p>${t("settings.models.caption.existing", { count: status.images, images: formatNumber(status.images) })} ${t("settings.models.caption.existingChoice")}</p>`
      : null}
  </div>`;
}

function ProgressBar({ status }) {
  const { done, total } = imageCaptionsProgress(status);
  const percent = total > 0 ? Math.min(100, (done / total) * 100) : 0;
  return html`<div
    class="image-search-bar"
    role="progressbar"
    aria-label=${t("settings.models.caption.title")}
    aria-valuemin="0"
    aria-valuemax=${total}
    aria-valuenow=${done}
  ><span style=${`width: ${percent}%`}></span></div>`;
}

/** The state of the assigned model: its progress, or why it cannot run. */
function Status({ status, assignmentReason, busy, onRedescribe, onDescribeExisting }) {
  if (status.state === "unavailable") {
    // The card above already gives the assignment's own reason.
    return status.reason && status.reason !== assignmentReason
      ? html`<div class="cap-detail-warn" role="status">${status.reason}</div>`
      : null;
  }
  return html`<div class="image-search-status">
    <div class="image-search-line">
      <strong role="status">${imageCaptionsProgressText(status)}</strong>
      ${status.images > 0
        ? html`<button type="button" class="btn-tiny" disabled=${busy} onClick=${onRedescribe}>${t("settings.models.caption.redescribe")}</button>`
        : null}
    </div>
    ${status.state === "describing" ? html`<${ProgressBar} status=${status} />` : null}
    ${status.again > 0 ? html`<p>${t("settings.models.caption.againKeeps")}</p>` : null}
    ${status.describeExisting === false
      ? html`<div class="image-search-line">
          <p>${t("settings.models.caption.newOnly")}</p>
          <button type="button" class="btn-tiny" disabled=${busy} onClick=${onDescribeExisting}>${t("settings.models.caption.describeExisting")}</button>
        </div>`
      : null}
    ${status.nothing > 0 ? html`<p>${t("settings.models.caption.nothing", { count: status.nothing, images: formatNumber(status.nothing) })}</p>` : null}
    ${status.failed > 0 ? html`<p>${t("settings.models.caption.failed", { count: status.failed, images: formatNumber(status.failed) })}</p>` : null}
    ${status.recipient && status.model ? html`<p>${t("settings.models.image.remoteNote", { recipient: status.recipient, model: status.model })}</p>` : null}
    <p>${t("settings.models.caption.byAi")}</p>
  </div>`;
}

export function ImageCaptionsSection({ imageCaptions, imageSearch, assignmentReason = null }) {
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
          assignmentReason=${assignmentReason}
          busy=${busy}
          onRedescribe=${() => setAsking(true)}
          onDescribeExisting=${describeExisting}
        />`}
    ${!status && failed ? html`<div class="cap-detail-warn" role="alert">${t("settings.models.caption.loadError")}</div>` : null}
    ${message && (!message.whileState || message.whileState === status?.state) ? html`<div class=${message.error ? "cap-detail-warn" : "cap-detail-hint"} role=${message.error ? "alert" : "status"}>${message.text}</div>` : null}
    <${OlderPictures} imageSearch=${imageSearch} />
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

function ExistingPictures({ images, initial, onChange }) {
  const [checked, setChecked] = useState(initial);
  return html`<div class="caption-existing">
    <p>${t("settings.models.caption.existing", { count: images, images: formatNumber(images) })}</p>
    <label class="caption-existing-choice">
      <input
        type="checkbox"
        checked=${checked}
        onChange=${(event) => { setChecked(event.currentTarget.checked); onChange(event.currentTarget.checked); }}
      />
      <span>${t("settings.models.caption.describeExisting")}<small>${t("settings.models.caption.describeExistingHint")}</small></span>
    </label>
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
          ? html`<${ExistingPictures} images=${images} initial=${describeExisting} onChange=${(value) => { describeExisting = value; }} />`
          : null}
        ${recipient && !allowsRemote ? html`<p>${t("settings.models.image.remotePermission")}</p>` : null}
      `,
      confirmLabel: t(recipient ? "settings.models.image.remoteConfirm" : "settings.models.caption.assignConfirm"),
    },
    configPatch: () => (images > 0 ? describeExistingPatch(describeExisting).inference : {}),
  };
}
