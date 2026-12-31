// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { RecordingRestoreReview } from "../components/recording-restore-review.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { getStorage, setStoragePolicy, refreshStorage, cancelStorageCleanup } from "../api.js";
import { sourceIcon, sourceLabel } from "../lib/format.js";
import { t, tRich } from "../lib/i18n.js";
import { formatDate, formatNumber, formatTime } from "../lib/locale-format.js";
import { RowActionMenu } from "../components/row-action-menu.js";
import { StorageFootprint } from "./storage-footprint.js";
import { StorageHistory } from "./storage-history.js";
import { StorageRetentionDialog } from "./storage-retention-dialog.js";
import { StorageHistoryCleanupDialog } from "./storage-history-cleanup-dialog.js";
import { storageCleanupActive } from "./storage-cleanup-data.js";
import { GIB, storageBytes, storageSources, storageMeasurementStages, scheduledStorageCutoff, storageTrimStatus, visibleStorageTrimJobs } from "./storage-data.js";

const PRESSURE_REASON_KEYS = {
  quota: "settings.storage.pressure.quota",
  "disk-used": "settings.storage.pressure.diskUsed",
  "disk-reserve": "settings.storage.pressure.diskReserve",
  measurement: "settings.storage.pressure.measurement",
};
/** One for each kind of file a library keeps, so no two of them look alike. */
const COLORS = ["#58a6ff", "#a78bfa", "#34d399", "#fbbf24", "#fb7185", "#22d3ee", "#e879f9", "#f97316", "#a3e635", "#94a3b8"];

function UsageChart({ entries, label, renderLegend }) {
  const [hover, setHover] = useState(null);
  const [focus, setFocus] = useState(null);
  const active = hover ?? focus;
  const complete = entries.every((item) => Number.isFinite(item.bytes) && item.bytes >= 0);
  const slices = entries.filter((item) => Number.isFinite(item.bytes) && item.bytes > 0);
  const total = slices.reduce((sum, item) => sum + item.bytes, 0);
  let offset = 0;
  return html`<div class="storage-chart-layout">
    <svg class="storage-donut" viewBox="0 0 120 120" role="img" aria-label=${`${label}: ${storageBytes(complete ? total : null)}`} onPointerLeave=${() => setHover(null)}>
      <circle cx="60" cy="60" r="48" class="storage-donut-track" />
      ${complete && slices.map((item, i) => {
        const share = item.bytes / total * 100;
        const start = offset;
        offset += share;
        return html`<circle key=${item.id ?? item.label} cx="60" cy="60" r="48" pathLength="100"
          stroke=${COLORS[i % COLORS.length]} stroke-dasharray=${`${share} 100`} stroke-dashoffset=${-start}
          transform="rotate(-90 60 60)" class=${active !== null && active !== i ? "storage-donut-muted" : ""}
          onPointerEnter=${() => setHover(i)}><title>${item.label}: ${storageBytes(item.bytes)}</title></circle>`;
      })}
      <text x="60" y="60" text-anchor="middle" dominant-baseline="middle">${storageBytes(complete ? (slices[active]?.bytes ?? total) : null)}</text>
    </svg>
    ${renderLegend ? renderLegend({ slices, active, setHover, setFocus, colors: COLORS }) : html`<ul class="storage-legend" onPointerLeave=${() => setHover(null)}>
      ${slices.map((item, i) => html`<li key=${item.id ?? item.label}><span tabindex="0" class=${active === i ? "storage-legend-active" : ""}
        onPointerEnter=${() => setHover(i)} onFocus=${() => setFocus(i)} onBlur=${() => setFocus(null)}>
        <span class="storage-swatch" style=${`background:${COLORS[i % COLORS.length]}`}></span><span>${item.label}</span><strong>${storageBytes(item.bytes)}</strong>
      </span></li>`)}
    </ul>`}
  </div>`;
}

function PressureNotice({ pressure }) {
  if (pressure?.state === "normal") return null;
  const blocked = pressure?.state === "blocked";
  return html`<div class="storage-health" role="status">
    <strong>${t(blocked ? "settings.storage.pressure.blocked" : pressure?.state === "warning" ? "settings.storage.pressure.warning" : "settings.storage.pressure.unavailable")}</strong>
    ${pressure?.reasons?.map((reason) => html`<p key=${reason}>${PRESSURE_REASON_KEYS[reason] ? t(PRESSURE_REASON_KEYS[reason]) : reason}</p>`)}
    ${blocked && pressure.reasons?.includes("quota") && html`<p>${t("settings.storage.pressure.quotaAdvice")}</p>`}
    ${blocked && pressure.volumes?.map((disk, i) => disk.bytesToFree > 0 && html`<p key=${disk.id}>${pressure.volumes.length > 1 ? t("settings.storage.diskPrefix", { n: i + 1 }) : ""}${t("settings.storage.pressure.diskAdvice", { bytes: storageBytes(disk.bytesToFree) })}</p>`)}
    ${blocked && html`<p>${t("settings.storage.pressure.blockedBody")}</p>`}
  </div>`;
}

function SourceStorageRow({ row, retentionDays, jobs = [], now, onOpen }) {
  const [expanded, setExpanded] = useState(false);
  const { sourceId } = row;
  const label = sourceLabel(sourceId);
  const partial = row.lexicalPartial || [row.documentBytes, row.vectorBytes, row.lexicalBytes].some((value) => value === null);
  function toggle() {
    setExpanded(!expanded);
  }
  return html`
    <tr class="source-row-v2 storage-source-row" tabindex="0" aria-expanded=${expanded}
      aria-label=${t("settings.storage.row.aria", { id: sourceId })}
      onClick=${(event) => { if (!event.target.closest(".row-action-menu")) toggle(); }}
      onKeyDown=${(event) => {
        if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        toggle();
      }}>
      <td><span aria-hidden="true" class="storage-chevron"></span></td>
      <td><div class="source-cell-name-v2">
        <span class="source-icon-wrap">${sourceIcon(sourceId)}</span>
        <div class="source-cell-name-text"><span class="source-display-name">${label}</span>
          ${label !== sourceId && html`<span class="source-id-inline"><code>${sourceId}</code></span>`}
          ${retentionDays && html`<small class="storage-note">${t("settings.storage.row.keepsDays", { days: formatNumber(retentionDays) })}</small>`}
          ${visibleStorageTrimJobs(jobs).map((job) => {
            const active = ["queued", "running"].includes(job.state) || (job.state === "completed" && job.cleanupPending);
            return html`<small key=${job.id} class=${`storage-trim-status${active ? " is-active" : ""}`} role="status">${active && html`<span class="spinner storage-trim-spinner" aria-hidden="true"></span>`}${storageTrimStatus(job)}</small>`;
          })}
        </div>
      </div></td>
      <td><strong>${partial && !row.bytes ? t("settings.storage.footprint.notMeasured") : storageBytes(row.bytes)}</strong>
        ${partial && row.bytes > 0 && html`<small class="storage-note">${t("settings.storage.footprint.partial")}</small>`}</td>
      <td>${storageBytes(row.documentBytes)}</td><td>${storageBytes(row.vectorBytes)}</td>
      <td>${storageBytes(row.lexicalBytes)}${row.lexicalPartial && html`<small class="storage-note">${t("settings.storage.row.textOnly")}</small>`}</td>
      <td><${RowActionMenu} label=${t("settings.storage.row.actionsAria", { id: sourceId })} items=${[
        {label: t("settings.storage.retention.trim"), onSelect: () => onOpen("trim", row), danger: true},
        {label: t("settings.storage.retention.titleRolling"), onSelect: () => onOpen("retention", row)},
      ]} /></td>
    </tr>
    ${expanded && html`<tr class="storage-expanded"><td colspan="7"><${StorageHistory} months=${row.months} now=${new Date(now)} scheduledCutoff=${scheduledStorageCutoff(sourceId, retentionDays, jobs, now)} /></td></tr>`}
  `;
}

export function StorageView({ onChange } = {}) {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState("");
  const [message, setMessage] = useState(null);
  const [retry, setRetry] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [cleanupDialog, setCleanupDialog] = useState(null);
  const busyRef = useRef(false);
  const limitInitialized = useRef(false);
  const snapshotRevision = useRef(0);
  const [measuring, setMeasuring] = useState(false);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    let active = true, timer;
    async function poll() {
      const revision = snapshotRevision.current;
      try {
        const result = await getStorage();
        if (!active) return;
        // A read begun before a saved action must not replace its newer result.
        if (revision !== snapshotRevision.current || busyRef.current) {
          timer = setTimeout(poll, 2500);
          return;
        }
        setSnapshot(result); setNow(Date.now()); setError(null);
        if (!limitInitialized.current) {
          setLimit(result.policy?.maxBytes ? String(result.policy.maxBytes / GIB) : "");
          limitInitialized.current = true;
        }
        const sourceMeasurementPending = result.accounting?.logical || result.accounting?.index
          ? [result.accounting.logical, result.accounting.index].some((stage) => stage?.state === "refreshing")
          : result.accounting?.refreshing;
        const pending = sourceMeasurementPending || result.cleanupJobs?.some(storageCleanupActive) || result.trimJobs?.some((job) => job.cleanupPending || ["queued", "running"].includes(job.state));
        timer = setTimeout(poll, pending ? 2500 : 30_000);
      } catch (err) {
        if (!active) return;
        if (revision === snapshotRevision.current && !busyRef.current)
          setError(err.serverMessage || err.message);
        timer = setTimeout(poll, 30_000);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [retry]);

  async function action(run, { preserveMessage = false } = {}) {
    if (busyRef.current) return;
    busyRef.current = true;
    snapshotRevision.current++;
    setBusy(true);
    setError(null);
    if (!preserveMessage) setMessage(null);
    try { await run(); } catch (err) { setError(err.serverMessage || err.message); }
    finally { snapshotRevision.current++; busyRef.current = false; setBusy(false); }
  }

  async function refreshMeasurements() {
    setMeasuring(true);
    try {
      setSnapshot(await refreshStorage());
    } catch (err) {
      // Another measurement may have succeeded before the refresh rejected.
      try { setSnapshot(await getStorage()); } catch { /* Keep the last useful snapshot. */ }
      throw err;
    } finally {
      setMeasuring(false);
    }
  }

  function recordCleanupJob(job) {
    setSnapshot((current) => current ? {...current, cleanupJobs: [job, ...(current.cleanupJobs ?? []).filter((entry) => entry.id !== job.id)]} : current);
  }

  async function stopCleanup(id) {
    await action(async () => {
      const {job} = await cancelStorageCleanup(id);
      recordCleanupJob(job);
      setMessage(t(job.state === "completed" ? "settings.storage.cleanup.completed" : job.state === "cancelled" ? "settings.storage.cleanup.cancelled" : "settings.storage.cleanup.stopping"));
      setRetry((value) => value + 1);
    });
  }

  async function savePolicy(event) {
    event.preventDefault();
    const bytes = limit.trim() ? Math.round(Number(limit) * GIB) : null;
    if (bytes !== null && (!Number.isSafeInteger(bytes) || bytes <= 0)) {
      setError(t("settings.storage.limitInvalid"));
      return;
    }
    await action(async () => {
      await setStoragePolicy({ maxBytes: bytes });
      setMessage(t("settings.storage.limitSaved"));
      setSnapshot(await getStorage());
      await onChange?.();
    });
  }

  const pressure = snapshot?.pressure;
  const filesystems = pressure?.volumes ?? [];
  const rows = snapshot ? storageSources(snapshot) : [];
  const stages = snapshot ? storageMeasurementStages(snapshot) : [];
  const policies = new Map(snapshot?.retention?.map((policy) => [policy.sourceId, policy.maxAgeDays]));
  return html`<section class="storage-view" aria-labelledby="storage-heading">
    <header class="storage-header"><h2 id="storage-heading">${t("settings.storage.title")}</h2></header>
    <${RecordingRestoreReview} variant="settings" />
    ${error && html`<p class="storage-alert" role="alert">${error} ${html`<button class="btn-secondary" disabled=${busy} onClick=${() => snapshot ? action(refreshMeasurements) : setRetry((n) => n + 1)}>${t("settings.storage.tryAgain")}</button>`}</p>`}
    ${message && html`<div class="toast storage-toast" role="status">
      <span>${message}${measuring ? ` ${t("settings.storage.updatingCharts")}` : ""}</span>
      <button type="button" class="btn-tiny" aria-label=${t("settings.storage.dismiss")} onClick=${() => setMessage(null)}>×</button>
    </div>`}
    ${measuring && !message && html`<p role="status">${t("settings.storage.updatingCharts")}</p>`}
    ${!snapshot && !error && html`<p role="status">${t("settings.storage.measuring")}</p>`}
    ${snapshot && html`
      <form class="storage-limit-form" onSubmit=${savePolicy}>
        <label for="storage-limit">${t("settings.storage.limitLabel")}</label>
        <div class="storage-limit-controls"><input id="storage-limit" type="number" min="0.000000001" step="any" placeholder=${t("settings.storage.noCustomLimit")}
          value=${limit} disabled=${busy} onInput=${(event) => setLimit(event.currentTarget.value)} aria-describedby="storage-disk-rule" />
        <button class="btn-primary" disabled=${busy}>${t("settings.storage.save")}</button></div>
        <small class="storage-note" id="storage-disk-rule">
          ${t(limit.trim() ? "settings.storage.limitNoteSet" : "settings.storage.limitNoteUnset")}
          ${t("settings.storage.diskProtection", { percent: pressure?.policy?.maxDiskUsedPercent ?? 95, minFree: pressure?.policy ? t("settings.storage.minFree", { bytes: storageBytes(pressure.policy.minFreeBytes) }) : "" })}

        </small>
      </form>
      <${PressureNotice} pressure=${pressure} />
      <div class="storage-columns">
        <section class="storage-panel">
          <h3>${t("settings.storage.gatewayDisk")}</h3>
          ${filesystems.length === 0 && html`<p>${t("settings.storage.diskUnavailable")}</p>`}
          ${filesystems.map((fs, i) => html`<div key=${fs.id ?? i}>
            <p>${filesystems.length > 1 ? t("settings.storage.diskPrefix", { n: i + 1 }) : ""}${t("settings.storage.diskCapacity", { avail: storageBytes(fs.availableBytes), total: storageBytes(fs.totalBytes) })}</p>
            <${UsageChart} label=${filesystems.length > 1 ? t("settings.storage.diskUsageN", { n: i + 1 }) : t("settings.storage.diskUsage")} entries=${[
              {label:t("settings.storage.usedOnDisk"), bytes: Math.max(0, fs.totalBytes - fs.availableBytes)},
              {label:t("settings.storage.available"), bytes: fs.availableBytes},
            ]} /></div>`)}
        </section>
        <section class="storage-panel"><h3>${t("settings.storage.onDisk")}</h3>
          ${snapshot.physical ? html`<${UsageChart} label=${t("settings.storage.omnesisFiles")} entries=${snapshot.physical.stores ?? []}
            renderLegend=${(chart) => html`<${StorageFootprint} snapshot=${snapshot} ...${chart}
              onRetry=${() => action(refreshMeasurements)} retryDisabled=${busy || measuring}
              cleanupBusy=${busy} onCancelCleanup=${stopCleanup} onOpenCleanup=${(target) => {
                if (busyRef.current || snapshot.cleanupJobs?.some((job) => job.target === target && storageCleanupActive(job))) return;
                setMessage(null); setCleanupDialog(target);
              }} />`} />` : html`<p>${t("settings.storage.fileMeasurementUnavailable")}</p>`}
        </section>
      </div>
      <section class="storage-panel">
        <h3>${t("settings.storage.bySourceTitle")}</h3>
        <p class="storage-note">${t("settings.storage.bySourceNote")}</p>
        <div class="storage-measurement-status">
          ${stages.map((stage) => html`<p key=${stage.key} class=${stage.state === "failed" ? "storage-alert" : "storage-note"} role=${stage.state === "failed" ? "alert" : "status"}>
            ${stage.state === "failed" ? t("settings.storage.stageFailed", { label: stage.label, err: stage.error ? `: ${stage.error}` : "." })
              : stage.state === "refreshing" ? t("settings.storage.stageRefreshing", { label: stage.label.toLowerCase() })
              : stage.state === "pending" ? t("settings.storage.stagePending", { label: stage.label }) : t("settings.storage.stageReady", { label: stage.label })}
            ${stage.hasData && stage.state !== "ready" ? t("settings.storage.stagePrevious") : ""}
            ${stage.measuredAt && !Number.isNaN(Date.parse(stage.measuredAt)) && html`<span>${tRich("settings.storage.stageAsOf", { time: html`<time datetime=${stage.measuredAt}>${formatDate(stage.measuredAt)} ${formatTime(stage.measuredAt)}</time>` })}</span>`}
            ${stage.state === "failed" && html` <button class="btn-secondary" disabled=${busy || measuring} onClick=${() => action(refreshMeasurements)}>${t("settings.storage.tryAgain")}</button>`}
          </p>`)}
          ${snapshot.logical && !snapshot.index && html`<p class="storage-note">${t("settings.storage.indexPending")}</p>`}
          ${snapshot.index && !Number.isFinite(snapshot.index.lexicalBytes) && html`<p class="storage-note">${["pending", "refreshing"].includes(snapshot.accounting?.allocations?.state) ? t("settings.storage.lexicalMeasuring") : t("settings.storage.lexicalUnavailable")}${t("settings.storage.lexicalTail")}</p>`}
        </div>
        ${rows.length ? html`<div class="storage-table-wrap"><table class="portal-table storage-source-table">
          <thead><tr><th aria-label=${t("settings.storage.colHistory")}></th><th scope="col">${t("settings.storage.colSource")}</th><th scope="col">${t("settings.storage.colTotal")}</th><th scope="col">${t("settings.storage.colDocs")}</th><th scope="col">${t("settings.storage.colVectors")}</th><th scope="col">${t("settings.storage.colLexical")}</th><th aria-label=${t("settings.storage.colActions")}></th></tr></thead>
          <tbody>${rows.map((row) => html`<${SourceStorageRow} key=${row.sourceId} row=${row}
            retentionDays=${policies.get(row.sourceId)} jobs=${(snapshot.trimJobs ?? []).filter((job) => job.sourceId === row.sourceId && job.kind !== "rolling")} now=${now}
            onOpen=${(mode, source) => {
              if (busyRef.current) return;
              setMessage(null);
              setDialog({mode, source});
            }} />`)}</tbody>
        </table></div>` : snapshot.logical && html`<p>${t("settings.storage.noSourceDocs")}</p>`}
      </section>
    `}
    ${cleanupDialog && html`<${StorageHistoryCleanupDialog} target=${cleanupDialog} onClose=${() => setCleanupDialog(null)} onSaved=${async (status, job) => {
      snapshotRevision.current++;
      recordCleanupJob(job); setCleanupDialog(null); setMessage(status); setRetry((value) => value + 1);
      await onChange?.();
    }} />`}
    ${dialog && html`<${StorageRetentionDialog} mode=${dialog.mode} source=${rows.find((row) => row.sourceId === dialog.source.sourceId) ?? dialog.source}
      retentionDays=${policies.get(dialog.source.sourceId)} onClose=${() => setDialog(null)}
      onSaved=${async (status, job) => {
        snapshotRevision.current++;
        setDialog(null);
        setMessage(status);
        if (job) setSnapshot((current) => ({ ...current, trimJobs: [job, ...(current.trimJobs ?? []).filter((entry) => entry.id !== job.id)] }));
        setRetry((n) => n + 1);
        await onChange?.();
      }} />`}
  </section>`;
}
