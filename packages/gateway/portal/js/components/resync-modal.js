// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The Resync dialog of the Sources page: what to resync, when the source has
// several devices on their own cursors, and how — in place or from scratch —
// with what each does in plain words. Renders inside the same
// `.confirm-modal-*` chrome as `ConfirmModal`; the scope list reuses the
// member picker's rows.
//
// The whole source and "In place" are selected on opening, so confirming
// without choosing anything deletes nothing. The confirm button paints red
// only while "From scratch" is selected. Escape and click-outside cancel.
// Mounted only while open: the caller renders it under a condition and gives
// it a key per source, so every opening starts from that default.

import { html } from "htm/preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { useDialogFocus, handleRadioKey } from "./dialog-focus.js";
import { KindIcon } from "../lib/device-kind-icon.js";
import { RESYNC_FROM_SCRATCH, RESYNC_IN_PLACE, defaultResyncMode } from "../lib/resync-options.js";
import { t } from "../lib/i18n.js";

/**
 * @param {object} props
 * @param {string} props.title
 * @param {Array<{id: string, name: string, kind: string|null, hint?: string, icon?: unknown}>} props.scopes —
 *   what can be resynced, the whole source first. A single entry is not drawn.
 * @param {(scope: object) => {modes: Array<{id: string, title: string, body: string, note: string|null}>, footnote: string|null}} props.optionsFor —
 *   the modes one scope offers (`resyncOptions`).
 * @param {(choice: {scopeId: string, mode: string, content?: string}) => void} props.onConfirm —
 *   `content` when only the pictures or PDFs are read again, always in place.
 * @param {() => void} props.onCancel
 */
export function ResyncModal({ title, scopes, optionsFor, onConfirm, onCancel }) {
  const [scopeId, setScopeId] = useState(scopes[0]?.id ?? null);
  // Never transfer a device's destructive choice to the entire source when
  // polling removes that device. Disable confirmation immediately and close.
  const scope = scopes.find((s) => s.id === scopeId);
  const { modes, footnote } = scope ? optionsFor(scope) : { modes: [], footnote: null };
  const [chosenMode, setChosenMode] = useState(() => defaultResyncMode(modes));
  // A changed list may fall back to an in-place read, never to a wipe.
  const mode = modes.some((m) => m.id === chosenMode)
    ? chosenMode
    : modes.find((m) => m.id === RESYNC_IN_PLACE)?.id;
  const invalidated = !scope || (modes.length > 0 && !mode);
  useEffect(() => {
    if (invalidated) onCancel?.();
    else if (chosenMode === RESYNC_FROM_SCRATCH && mode !== chosenMode) setChosenMode(null);
  }, [invalidated, onCancel, chosenMode, mode]);
  const confirm = () => {
    if (!scope || !mode) return;
    const { content } = modes.find((m) => m.id === mode);
    onConfirm?.({ scopeId: scope.id, ...(content ? { mode: RESYNC_IN_PLACE, content } : { mode }) });
  };
  const cancelRef = useRef(null);

  const modalRef = useRef(null);
  const titleId = useId();
  const scopeLabelId = useId();
  useDialogFocus({ panelRef: modalRef, initialFocus: () => cancelRef.current, onClose: onCancel });

  return html`
    <div
      class="confirm-modal-backdrop"
      onClick=${(event) => { event.stopPropagation(); onCancel?.(); }}
    >
      <div ref=${modalRef} tabindex="-1" role="dialog" aria-modal="true" aria-labelledby=${titleId} class="confirm-modal resync-modal" onClick=${(e) => e.stopPropagation()}>
        <div id=${titleId} class="confirm-modal-title">${title}</div>
        ${scopes.length > 1 &&
        html`
          <div class="resync-section-label" id=${scopeLabelId}>${t("sources.resync.what")}</div>
          <div class="member-picker-list" role="radiogroup" aria-labelledby=${scopeLabelId} onKeyDown=${handleRadioKey}>
            ${scopes.map(
              (s) => html`
                <button
                  type="button"
                  role="radio"
                  aria-checked=${s.id === scope?.id}
                  tabindex=${s.id === scope?.id ? 0 : -1}
                  class=${`member-picker-item${s.id === scope?.id ? " selected" : ""}`}
                  onClick=${() => {
                    if (s.id !== scopeId) {
                      setChosenMode(null);
                      setScopeId(s.id);
                    }
                  }}
                >
                  ${s.icon ?? html`<${KindIcon} kind=${s.kind} size=${14} class="member-picker-item-icon" />`}
                  <span class="member-picker-item-name">${s.name}</span>
                  ${s.hint && html`<span class="member-picker-item-hint">${s.hint}</span>`}
                </button>
              `,
            )}
          </div>
          <div class="resync-section-label" >${t("sources.resync.how")}</div>
        `}
        ${modes.length === 1
          ? html`<div class="confirm-modal-body resync-single-mode">${modes[0].body}</div>`
          : html`
              <div
                class="resync-mode-list"
                role="radiogroup"
                aria-label=${t("sources.resync.howLabel")}
                onKeyDown=${handleRadioKey}
              >
                ${modes.map(
                  (m) => html`
                    <button
                      type="button"
                      role="radio"
                      aria-checked=${m.id === mode}
                      tabindex=${m.id === mode ? 0 : -1}
                      data-mode=${m.id}
                      class=${`resync-mode${m.id === mode ? " selected" : ""}`}
                      onClick=${() => setChosenMode(m.id)}
                    >
                      <span class="resync-mode-dot" aria-hidden="true"></span>
                      <span class="resync-mode-text">
                        <span class="resync-mode-title">${m.title}</span>
                        <span class="resync-mode-body">${m.body}</span>
                        ${m.note && html`<span class="resync-mode-note">${m.note}</span>`}
                      </span>
                    </button>
                  `,
                )}
              </div>
            `}
        ${footnote && html`<div class="resync-footnote">${footnote}</div>`}
        <div class="confirm-modal-actions">
          <button type="button" class="btn-ghost" ref=${cancelRef} onClick=${onCancel}>${t("sources.resync.cancel")}</button>
          <button
            type="button"
            class="btn-primary ${mode === RESYNC_FROM_SCRATCH ? "danger" : ""}"
            disabled=${!scope || !mode}
            onClick=${confirm}
          >
            ${mode === RESYNC_FROM_SCRATCH ? t("sources.resync.confirmDelete") : t("sources.resync.confirm")}
          </button>
        </div>
      </div>
    </div>
  `;
}
