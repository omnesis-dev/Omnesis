// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useRef, useState } from "preact/hooks";
import { startStorageTrim, setStorageRetention } from "../api.js";
import { Modal } from "../components/modal.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { sourceLabel } from "../lib/format.js";
import { bytesBeforeMonthCutoff, DAY_MS, MAX_RETENTION_DAYS, storageBytes } from "./storage-data.js";
import { StorageHistory } from "./storage-history.js";

function rollingCutoff(now, days) {
  return Number.isInteger(days) && days > 0 && days <= MAX_RETENTION_DAYS
    ? new Date(now - days * DAY_MS).toISOString()
    : "";
}

export function StorageRetentionDialog({ mode, source, retentionDays, onClose, onSaved }) {
  const rolling = mode === "retention";
  const [openedAt] = useState(Date.now);
  const [before, setBefore] = useState("");
  const [days, setDays] = useState(String(retentionDays ?? ""));
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const lock = useRef(false);
  const cutoffInstant = rolling ? rollingCutoff(openedAt, Number(days)) : "";
  const cutoff = rolling ? cutoffInstant.slice(0, 10) : before;

  function resetApproval() {
    setConfirmed(false);
    setError(null);
  }

  function selectDate(date) {
    if (lock.current) return;
    resetApproval();
    setBefore(date);
  }

  function changeDays(value) {
    if (lock.current) return;
    resetApproval();
    setDays(value);
  }

  function stepDays(delta) {
    const current = Number(days);
    const start = Number.isInteger(current) ? current : 0;
    changeDays(String(Math.min(MAX_RETENTION_DAYS, Math.max(1, start + delta))));
  }

  async function run(operation) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setError(null);
    try { await operation(); } catch (err) { setError(err.serverMessage || err.message); }
    finally { lock.current = false; setBusy(false); }
  }

  function submit(event) {
    event.preventDefault();
    if (rolling) {
      if (days !== "" && (!cutoff || !confirmed)) return;
      void run(async () => {
        await setStorageRetention(source.sourceId, days === "" ? null : Number(days));
        await onSaved(days === "" ? t("settings.storage.retention.disabledMsg") : t("settings.storage.retention.savedMsg"));
      });
    } else if (cutoff && confirmed) {
      void run(async () => {
        const job = await startStorageTrim(source.sourceId, new Date(`${cutoff}T00:00:00Z`).toISOString());
        await onSaved(t("settings.storage.retention.trimScheduledMsg"), job);
      });
    }
  }

  return html`<${Modal} open size="lg" title=${rolling ? t("settings.storage.retention.titleRolling") : t("settings.storage.retention.titleTrim")}
    subtitle=${sourceLabel(source.sourceId)} onClose=${() => { if (!lock.current) onClose(); }}>
    <div class="storage-dialog">
      ${rolling && html`<p>${t("settings.storage.retention.rollingIntro")}</p>`}
      <form onSubmit=${submit}>
        <div class="storage-dialog-fields">
          ${rolling ? html`
            <label for="storage-retention-days">${t("settings.storage.retention.daysToKeep")}</label>
            <div class="storage-days-controls">
              <input id="storage-retention-days" type="number" min="1" max=${MAX_RETENTION_DAYS} step="1"
                value=${days} placeholder=${t("settings.storage.retention.keepAll")} disabled=${busy}
                onInput=${(event) => changeDays(event.currentTarget.value)} />
              <button type="button" class="btn-secondary" aria-label=${t("settings.storage.retention.decreaseDays")}
                disabled=${busy || Number(days) <= 1} onClick=${() => stepDays(-1)}>−</button>
              <button type="button" class="btn-secondary" aria-label=${t("settings.storage.retention.increaseDays")}
                disabled=${busy || Number(days) >= MAX_RETENTION_DAYS} onClick=${() => stepDays(1)}>+</button>
            </div>
          ` : html`
            <label for="storage-before">${t("settings.storage.cleanup.removeBefore")}</label>
            <input id="storage-before" type="date" required value=${before} disabled=${busy}
              onInput=${(event) => selectDate(event.currentTarget.value)} />
          `}
        </div>
        <${StorageHistory} months=${source.months} selectedCutoff=${cutoff}
          cutoffInstant=${cutoffInstant}  />
        ${cutoff && html`<p><strong>${storageBytes(bytesBeforeMonthCutoff(source.months, cutoff))}</strong>${t("settings.storage.retention.estimate")}</p>`}
        ${rolling && cutoff && html`<p>${t("settings.storage.retention.windowNote", { days: formatNumber(Number(days)), instant: cutoffInstant.slice(0, 16).replace("T", " ") })}</p>`}
        ${rolling ? html`
          ${days !== "" && html`<label class="storage-consent"><input id="storage-retention-confirm" type="checkbox"
            checked=${confirmed} disabled=${busy} onChange=${(event) => setConfirmed(event.currentTarget.checked)} />
            ${t("settings.storage.retention.confirmRolling")}
          </label>`}
          <button class="btn-primary" disabled=${busy || (days !== "" && (!cutoff || !confirmed))}>${t("settings.storage.retention.saveRolling")}</button>
        ` : html`
          <label class="storage-consent"><input type="checkbox" checked=${confirmed} disabled=${busy}
            onChange=${(event) => setConfirmed(event.currentTarget.checked)} />
            ${t("settings.storage.retention.confirmTrim")}
          </label>
          <button class="btn-primary danger" disabled=${busy || !cutoff || !confirmed}>${busy ? t("settings.storage.cleanup.scheduling") : t("settings.storage.retention.trim")}</button>
        `}
      </form>
      ${error && html`<p class="storage-alert" role="alert">${error}</p>`}
    </div>
  <//>`;
}
