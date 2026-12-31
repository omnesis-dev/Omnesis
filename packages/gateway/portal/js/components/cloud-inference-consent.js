// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { ConfirmModal } from "./confirm-modal.js";
import { t } from "../lib/i18n.js";
import { formatList } from "../lib/locale-format.js";

/**
 * What allowing cloud inference sends, and to whom. `services` names every chosen service when the question is about all
 * of them at once; `modelName` and `providerLabel` name the one being chosen.
 */
export function cloudInferenceConsentBody({ modelName, providerLabel, services = [] } = {}) {
  if (services.length > 0) {
    return html`
      <p>${t("access.cloudConsent.services", { count: services.length, names: formatList(services) })}</p>
      <p>${t("access.cloudConsent.servicesDetail")}</p>
    `;
  }
  return html`
    <p>${t("access.cloudConsent.body1", {
       subject: modelName ? t("access.cloudConsent.usingModel", { modelName }) : t("access.cloudConsent.cloudInference"),
       target: providerLabel ? t("access.cloudConsent.toProvider", { providerLabel }) : t("access.cloudConsent.toConfigured"),
     })}</p>
    <p>${t("access.cloudConsent.body2", { model: modelName ?? t("access.cloudConsent.oneModel") })}</p>
  `;
}

export function CloudInferenceConsentModal({ open, modelName, providerLabel, services, busy = false, error, onConfirm, onCancel }) {
  return html`<${ConfirmModal}
    open=${open}
    title=${t("access.cloudConsent.title")}
    body=${html`${cloudInferenceConsentBody({ modelName, providerLabel, services })}${error ? html`<p role="alert">${error}</p>` : null}`}
    confirmLabel=${busy ? t("access.cloudConsent.enabling") : t("access.cloudConsent.enable")}
    confirmDisabled=${busy}
    cancelDisabled=${busy}
    onConfirm=${onConfirm}
    onCancel=${onCancel}
  />`;
}
