// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { getDeviceForgetImpact, forgetDevice } from "../api.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { t } from "../lib/i18n.js";
import { sourceIcon, sourceLabel } from "../lib/format.js";
import { errorMessage } from "./access/shared.js";

/** One device's current source impact is reviewed before its identity is forgotten. */
export function DeviceForgetDialog({ device, onClose, onForgotten }) {
  const [impact, setImpact] = useState(null);
  const [data, setData] = useState("keep");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);
  const [revision, setRevision] = useState(0);
  const submitting = useRef(false);

  useEffect(() => {
    let active = true;
    setImpact(null);
    setData("keep");
    setConfirmDelete(false);
    getDeviceForgetImpact(device.id).then(
      (result) => { if (active) setImpact(result); },
      (err) => { if (active) setError(errorMessage(err, t("access.forget.checkError"))); },
    );
    return () => { active = false; };
  }, [device.id, revision]);

  const sources = impact?.sources ?? [];
  const deleting = sources.length > 0 && data === "delete";
  async function confirm() {
    if (submitting.current) return;
    if (!impact) {
      setError(null);
      setRevision((value) => value + 1);
      return;
    }
    if (deleting && !confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      await forgetDevice(device.id, { data, impactFingerprint: impact.fingerprint });
      await onForgotten();
    } catch (err) {
      const changed = err?.code === "DEVICE_FORGET_IMPACT_CHANGED" || err?.code === "DEVICE_STILL_HOSTS_SOURCES";
      setError(changed ? t("access.forget.sourcesChanged") : errorMessage(err, t("access.forget.failed")));
      if (err?.code === "DEVICE_FORGET_IMPACT_CHANGED" || err?.code === "DEVICE_STILL_HOSTS_SOURCES") {
        setRevision((value) => value + 1);
      }
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return html`<${ConfirmModal}
    open=${true}
    title=${confirmDelete ? t("access.forget.titleDelete", { name: device.name }) : t("access.forget.titleForget", { name: device.name })}
    body=${html`
      <p>${t("access.forget.intro")}</p>
      ${!impact && !error && html`<p>${t("access.forget.checking")}</p>`}
      ${impact && sources.length === 0 && html`<p>${t("access.forget.noSources")}</p>`}
      ${sources.length > 0 && html`
        <p>${t(sources.length === 1 ? "access.forget.sourcesAffectedOne" : "access.forget.sourcesAffectedMany", { count: sources.length })}</p>
        <ul class="device-forget-sources" role="list">
          ${sources.map((source) => html`<li key=${source.id}>
            <span class="source-icon-wrap" aria-hidden="true">${sourceIcon(source.id)}</span>
            <span class="device-forget-source-name">${sourceLabel(source.id)}
              ${source.deleteScope === "none" && html`<span class="text-muted">${t("access.forget.sharedHistoryStays")}</span>`}
            </span>
          </li>`)}
        </ul>
        ${confirmDelete ? html`
          <p>${t("access.forget.confirmDeleteBody")}</p>
        ` : html`
          <fieldset class="device-forget-options" disabled=${pending}>
            <legend>${t("access.forget.dataLegend")}</legend>
            <label><input type="radio" name="forget-device-data" value="keep" checked=${data === "keep"} onChange=${() => setData("keep")} /> ${t("access.forget.keepLabel")}</label>
            <p>${t("access.forget.keepDesc")}</p>
            <label><input type="radio" name="forget-device-data" value="delete" checked=${data === "delete"} onChange=${() => setData("delete")} /> ${t("access.forget.deleteLabel")}</label>
            <p>${t("access.forget.deleteDesc")}</p>
          </fieldset>
        `}
      `}
      ${error && html`<div class="devices-banner error" role="alert">${error}</div>`}
    `}
    confirmLabel=${pending ? t("access.forget.working") : !impact ? t("access.forget.retry") : confirmDelete ? t("access.forget.forgetAndDelete") : deleting ? t("access.forget.continue") : t("access.forget.forgetDevice")}
    confirmDisabled=${pending || (!impact && !error)}
    cancelDisabled=${pending}
    destructive=${confirmDelete}
    onCancel=${() => { if (!submitting.current) onClose(); }}
    onConfirm=${confirm}
  />`;
}
