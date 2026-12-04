// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Modal that drives a source's one-time history import from the portal.
// The portal is just another execution engine for the generic `historyImport`
// descriptor capability — the same one the CLI's `sources import-history`
// command consumes. This component knows nothing source-specific: it renders a
// form from `spec.fields`, POSTs the collected values, and streams progress
// from the import SSE endpoint, exactly like the CLI does.
//
// Note on field types: `file`/`directory` are *server-side paths* on the
// machine running the collector (the import reads the artifact off that
// filesystem), so they render as text inputs — not a browser file upload.

import { html } from "htm/preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { useDialogFocus } from "./dialog-focus.js";
import { t, tRich } from "../lib/i18n.js";
import { startSourceHistoryImport, cancelSourceHistoryImport } from "../api.js";
import { hasMissingRequired, importValues, visibleImportFields } from "./import-history-fields.js";

function FieldInput({ field, value, onInput, id }) {
  const metadata = { id, required: Boolean(field.required), "aria-describedby": field.help ? `${id}-help` : undefined };
  if (field.type === "select") {
    return html`
      <select ...${metadata} value=${value} onChange=${(e) => onInput(e.target.value)}>
        <option value="" disabled selected=${!value}>${t("content.importHistory.choose")}</option>
        ${(field.options || []).map(
          (o) => html`<option value=${o.value} selected=${o.value === value}>${o.label}</option>`,
        )}
      </select>
    `;
  }
  const type = field.type === "secret" ? "password" : "text";
  return html`
    <input
      ...${metadata}
      type=${type}
      value=${value}
      autocomplete=${field.type === "secret" ? "off" : undefined}
      onInput=${(e) => onInput(e.target.value)}
    />
  `;
}

export function ImportHistoryModal({ sourceId, spec, onClose, onComplete }) {
  // phase: "form" → "running" → "done" | "error"
  const [phase, setPhase] = useState("form");
  const [values, setValues] = useState(() =>
    Object.fromEntries((spec.fields || []).map((f) => [f.key, ""])),
  );
  const [progress, setProgress] = useState(null);
  const [summary, setSummary] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const esRef = useRef(null);
  const flowRef = useRef(null);
  const doneRef = useRef(false);

  // Tear down the event stream on unmount.
  useEffect(() => () => esRef.current?.close(), []);

  const modalRef = useRef(null);
  const titleId = useId();
  const descriptionId = useId();
  const fieldsId = useId();
  useDialogFocus({ panelRef: modalRef, onClose, closeDisabled: phase === "running" });

  const missingRequired = hasMissingRequired(spec.fields, values);

  function setField(key, v) {
    setValues((prev) => ({ ...prev, [key]: v }));
  }

  async function start() {
    setPhase("running");
    setProgress(null);
    setErrorMsg(null);
    doneRef.current = false;
    let flowId;
    try {
      const res = await startSourceHistoryImport(sourceId, importValues(spec.fields, values));
      flowId = res.flowId;
      flowRef.current = flowId;
    } catch (e) {
      setErrorMsg(String(e.message || e));
      setPhase("error");
      return;
    }
    if (!flowId) {
      setErrorMsg(t("content.importHistory.didNotStart"));
      setPhase("error");
      return;
    }

    const url = `/admin/sources/${encodeURIComponent(sourceId)}/import-history/events?flowId=${encodeURIComponent(flowId)}`;
    const es = new EventSource(url);
    esRef.current = es;
    es.addEventListener("import", (ev) => {
      let payload;
      try {
        payload = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (payload.type === "progress") {
        setProgress({
          phase: payload.phase,
          processed: payload.processed,
          total: payload.total,
          detail: payload.detail,
        });
      } else if (payload.type === "complete") {
        doneRef.current = true;
        es.close();
        if (payload.ok) {
          setSummary({
            imported: payload.imported ?? 0,
            merged: payload.merged ?? 0,
            skipped: payload.skipped ?? 0,
          });
          setPhase("done");
          onComplete?.();
        } else {
          setErrorMsg(payload.error || "Import failed.");
          setPhase("error");
        }
      }
    });
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED && !doneRef.current) {
        es.close();
        setErrorMsg("Lost connection to the import stream.");
        setPhase("error");
      }
    };
  }

  async function cancel() {
    esRef.current?.close();
    const flowId = flowRef.current;
    if (flowId) {
      try {
        await cancelSourceHistoryImport(sourceId, flowId);
      } catch {
        /* collector may already be gone */
      }
    }
    setErrorMsg(t("content.importHistory.cancelled"));
    setPhase("error");
  }

  const pct =
    progress?.total != null && progress.total > 0
      ? Math.max(0, Math.min(100, (progress.processed / progress.total) * 100))
      : null;
  const tone = pct == null ? "zero" : pct >= 100 ? "ok" : pct > 0 ? "partial" : "zero";

  return html`
    <div
      class="confirm-modal-backdrop"
      onClick=${(event) => { event.stopPropagation(); if (phase !== "running") onClose?.(); }}
    >
      <div ref=${modalRef} tabindex="-1" role="dialog" aria-modal="true" aria-labelledby=${titleId} aria-describedby=${descriptionId} class="confirm-modal import-modal" onClick=${(e) => e.stopPropagation()}>
        <div id=${titleId} class="confirm-modal-title">${spec.label}</div>
        <div id=${descriptionId} class="confirm-modal-body">${spec.description}</div>

        ${phase === "form" &&
        html`
          <div class="import-form">
            ${visibleImportFields(spec.fields, values).map(
              (f) => html`
                <div class="form-group" key=${f.key}>
                  <label for=${`${fieldsId}-${f.key}`}>${f.label}${f.required ? "" : html` <span class="dim">${t("content.importHistory.optional")}</span>`}</label>
                  <${FieldInput} field=${f} id=${`${fieldsId}-${f.key}`} value=${values[f.key]} onInput=${(v) => setField(f.key, v)} />
                  ${f.help && html`<div id=${`${fieldsId}-${f.key}-help`} class="form-hint">${f.help}</div>`}
                </div>
              `,
            )}
            <div class="form-hint import-path-note">
              ${t("content.importHistory.pathNote")}
            </div>
          </div>
        `}

        ${phase === "running" &&
        html`
          <div class="import-progress" role="status" aria-live="polite">
            <div class="import-progress-phase">
              ${progress?.phase ? `${progress.phase}…` : t("content.importHistory.starting")}
            </div>
            ${pct != null
              ? html`
                  <div class="index-pctbar ${tone}" role="progressbar" aria-label=${t("content.importHistory.progressAria")} aria-valuemin="0" aria-valuemax="100" aria-valuenow=${Math.round(pct)} title=${`${Math.round(pct)}%`}>
                    <div class="index-pctbar-fill" style=${`width:${pct}%`}></div>
                  </div>
                  <div class="import-progress-text">${progress.processed} / ${progress.total}</div>
                `
              : progress?.processed != null
                ? html`<div class="import-progress-text">${t("content.importHistory.processedCount", { count: progress.processed })}</div>`
                : html`<div class="import-progress-text dim">${t("content.importHistory.working")}</div>`}
            ${progress?.detail && html`<div class="form-hint">${progress.detail}</div>`}
          </div>
        `}

        ${phase === "done" &&
        html`
          <div class="import-result ok" role="status">
            <div class="import-result-headline">${t("content.importHistory.complete")}</div>
            <div class="import-result-stats">
              <span>${tRich("content.importHistory.statImported", { count: html`<strong>${summary.imported}</strong>` })}</span>
              <span>${tRich("content.importHistory.statMerged", { count: html`<strong>${summary.merged}</strong>` })}</span>
              <span>${tRich("content.importHistory.statSkipped", { count: html`<strong>${summary.skipped}</strong>` })}</span>
            </div>
          </div>
        `}

        ${phase === "error" &&
        html`<div class="sources-banner-v2 error import-result-error" role="alert">${errorMsg}</div>`}

        <div class="confirm-modal-actions">
          ${phase === "form" &&
          html`
            <button class="btn-ghost" onClick=${onClose}>${t("content.importHistory.cancel")}</button>
            <button class="btn-primary" disabled=${missingRequired} onClick=${start}>${t("content.importHistory.importBtn")}</button>
          `}
          ${phase === "running" &&
          html`<button class="btn-ghost" onClick=${cancel}>${t("content.importHistory.cancelImport")}</button>`}
          ${(phase === "done" || phase === "error") &&
          html`<button class="btn-primary" onClick=${onClose}>${t("content.importHistory.close")}</button>`}
        </div>
      </div>
    </div>
  `;
}
