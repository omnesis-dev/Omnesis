// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { storageBytes, storageReconciliation } from "./storage-data.js";
import { RowActionMenu } from "../components/row-action-menu.js";
import { t, tRich } from "../lib/i18n.js";
import { formatDate, formatNumber, formatTime } from "../lib/locale-format.js";
import { storageCleanupRows, storageCleanupTargetForStore, storageCleanupTarget, storageCleanupActive, storageCleanupStatus, storageCleanupProtectedReasons, visibleStorageCleanupJobs } from "./storage-cleanup-data.js";

/** One file breakdown and one reconciliation, alongside the existing physical pie. */
export function StorageFootprint({ snapshot, slices, active, setHover, setFocus, colors, onOpenCleanup, onCancelCleanup, cleanupBusy, onRetry, retryDisabled }) {
  const data = storageReconciliation(snapshot);
  const cleanupJobs = snapshot.cleanupJobs ?? [];
  const allocation = snapshot.accounting?.allocations;
  return html`<div class="storage-reconciliation">
    <div class="storage-reconciliation-scroll"><table class="storage-reconciliation-table">
      <caption class="sr-only">${t("settings.storage.footprint.caption")}</caption>
      <thead><tr><th scope="col">${t("settings.storage.footprint.colStoredIn")}</th><th scope="col">${t("settings.storage.footprint.colOnDisk")}</th><th scope="col">${t("settings.storage.footprint.colInSources")}</th><th scope="col">${t("settings.storage.footprint.colOther")}</th>${onOpenCleanup && html`<th aria-label=${t("settings.storage.footprint.cleanupActions")}></th>`}</tr></thead>
      <tbody onPointerLeave=${() => setHover(null)}>
        ${storageCleanupRows(data.rows, cleanupJobs).filter((row) => row.bytes !== 0 || row.sourceBytes > 0 || visibleStorageCleanupJobs(cleanupJobs, storageCleanupTargetForStore(row.id)).length).map((row) => {
          const index = slices.findIndex((slice) => slice.id === row.id);
          const target = storageCleanupTargetForStore(row.id);
          const jobs = visibleStorageCleanupJobs(cleanupJobs, target);
          const pending = jobs.some(storageCleanupActive);
          return html`<tr key=${row.id} data-storage-store=${row.id} class=${active === index && index >= 0 ? "storage-legend-active" : ""}
            onPointerEnter=${() => setHover(index < 0 ? null : index)} onFocus=${() => setFocus(index < 0 ? null : index)} onBlur=${() => setFocus(null)}>
            <th scope="row"><div class="storage-store-label">${index >= 0 && html`<span class="storage-swatch" aria-hidden="true" style=${`background:${colors[index % colors.length]}`}></span>`}${row.components?.length ? html`<details class="storage-file-details">
              <summary><span>${row.label}</span></summary>
              <dl>${row.components.map((part) => html`<div key=${part.id}><dt>${part.label}</dt><dd>${storageBytes(part.bytes)}</dd></div>`)}</dl>
            </details>` : html`<span tabindex="0">${row.label}</span>`}</div></th>
            <td>${storageBytes(row.bytes)}</td>
            <td>${row.attributed ? html`${storageBytes(row.sourceBytes)}${row.partial && row.sourceBytes !== null ? html`<small class="storage-note">${t("settings.storage.footprint.partial")}</small>` : ""}` : html`<span title=${t("settings.storage.footprint.outsideTotals")}>—</span>`}</td>
            <td>${row.state === "ready" ? storageBytes(row.remainderBytes) : html`<span class="storage-note">${row.state === "updating" ? t("settings.storage.footprint.updating") : t("settings.storage.footprint.notMeasured")}</span>`}</td>
            ${onOpenCleanup && html`<td>${target && html`<${RowActionMenu} label=${t("settings.storage.footprint.cleanupFor", { label: storageCleanupTarget(target).label })} items=${[
              {label: storageCleanupTarget(target).action, danger: true, disabled: cleanupBusy || pending,
                title: pending ? t("settings.storage.footprint.cleanupActive") : undefined, onSelect: () => onOpenCleanup(target)},
            ]} />`}</td>`}
          </tr>`;
        })}
        ${["brain-transcripts", "conversations", "backups"].flatMap((target) => visibleStorageCleanupJobs(cleanupJobs, target).map((job) => html`<tr key=${job.id} class="storage-cleanup-detail"><td colspan=${onOpenCleanup ? 5 : 4}>
          <div class="storage-cleanup-progress" role="status">
            <strong>${storageCleanupTarget(target).label}</strong>
            <span class=${`storage-trim-status${storageCleanupActive(job) ? " is-active" : ""}`}>${storageCleanupActive(job) && html`<span class="spinner storage-trim-spinner" aria-hidden="true"></span>`}${storageCleanupStatus(job)}</span>
            ${Number.isFinite(job.scanned) && html`<small>${t("settings.storage.footprint.itemsChecked", { count: formatNumber(job.scanned) })}</small>`}
            ${storageCleanupProtectedReasons(job).map((reason, i) => html`<small key=${`${reason.label}-${i}`}>${reason.label}: ${reason.count.toLocaleString()}</small>`)}
            ${storageCleanupActive(job) && onCancelCleanup && html`<button type="button" class="btn-secondary" disabled=${cleanupBusy || job.cancelRequested} onClick=${() => onCancelCleanup(job.id)}>${job.cancelRequested ? t("settings.storage.footprint.stopping") : t("settings.storage.footprint.stopCleanup")}</button>`}
          </div>
        </td></tr>`))}
      </tbody>
      <tfoot><tr><th scope="row">Total</th><td>${storageBytes(data.physicalBytes)}</td><td>${storageBytes(data.sourceBytes)}</td><td colspan=${onOpenCleanup ? 2 : 1}>${storageBytes(data.remainderBytes)}</td></tr></tfoot>
    </table></div>
    <p class="storage-note storage-reconciliation-explanation"><strong>On disk = In sources + Other storage.</strong> Other storage includes shared database space, reusable pages, write logs, search graphs and files outside sources. Estimates update separately, so recent changes can temporarily appear in Other storage. Expand a store to see its files.</p>
    ${allocation?.state === "failed" ? html`<p class="storage-alert" role="alert">File allocation details could not be measured${allocation.error ? `: ${allocation.error}` : "."} Available physical file sizes and source totals remain visible.
      ${onRetry && html`<button class="btn-secondary" disabled=${retryDisabled} onClick=${onRetry}>Try again</button>`}
    </p>` : ["pending", "refreshing"].includes(allocation?.state) ? html`<p class="storage-note" role="status">File allocation details are still being measured.${allocation.state === "refreshing" && Number.isFinite(allocation.progress?.scannedBytes) && allocation.progress.scannedBytes >= 0 ? ` ${storageBytes(allocation.progress.scannedBytes)} examined in the ${allocation.progress.store === "index" ? "search index" : "main database"}.` : ""} Available physical file sizes and source totals remain visible.</p>`
      : data.state !== "ready" && html`<p class="storage-note" role="status">${data.state === "updating" ? t("settings.storage.footprint.updatingMsg") : t("settings.storage.footprint.incompleteMsg")}</p>`}
    ${allocation?.measuredAt && !Number.isNaN(Date.parse(allocation.measuredAt)) && html`<p class="storage-note">${tRich("settings.storage.footprint.asOf", { time: html`<time datetime=${allocation.measuredAt}>${formatDate(allocation.measuredAt)} ${formatTime(allocation.measuredAt)}</time>` })}</p>`}
  </div>`;
}
