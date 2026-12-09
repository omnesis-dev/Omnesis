// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Pick one device from a short list, then confirm. Used by the Sources page
// to join a device to a source and to detach one from it. Renders inside the
// same `.confirm-modal-*` chrome as `ConfirmModal`, with a device list between
// the title and the buttons; the body text and the confirm button's danger
// colour may depend on the selected entry, so a confirmation can name what it
// is about to do and paint red only for the choices that delete something.
//
// An entry need not be a device: a caller may list a synthetic choice with
// its own `icon` in place of the device-kind glyph.
//
// Escape and click-outside cancel; the confirm button stays disabled until a
// device is selected. An empty list renders `emptyText` instead of the list.
// Mounted only while open: the caller renders it under a condition and gives
// it a key per subject, so every opening starts from a fresh selection.

import { html } from "htm/preact";
import { useId, useRef, useState } from "preact/hooks";
import { handleRadioKey, useDialogFocus } from "./dialog-focus.js";
import { t } from "../lib/i18n.js";
import { KindIcon } from "../lib/device-kind-icon.js";

/**
 * @param {object} props
 * @param {string} props.title
 * @param {string | ((device: object) => string)} [props.body] — a sentence, or
 *   one derived from the selected device (rendered only once one is selected).
 * @param {Array<{id: string, name: string, kind: string|null, hint?: string, icon?: unknown}>} props.devices —
 *   `icon` is a vnode drawn instead of the device-kind glyph.
 * @param {string} [props.emptyText]
 * @param {string} [props.confirmLabel]
 * @param {boolean | ((device: object) => boolean)} [props.destructive] — paints
 *   the confirm button red; a function decides per selected entry.
 * @param {(deviceId: string) => void} props.onConfirm
 * @param {() => void} props.onCancel
 */
export function MemberPickerModal({
  title,
  body,
  devices,
  emptyText,
  confirmLabel,
  destructive = false,
  onConfirm,
  onCancel,
}) {
  const resolvedEmptyText = emptyText ?? t("content.memberPicker.emptyDefault");
  const resolvedConfirmLabel = confirmLabel ?? t("content.memberPicker.confirmDefault");
  // The only device is preselected; the selection is dropped if the list
  // stops holding it (a member detached elsewhere while the modal was open).
  const [selectedId, setSelectedId] = useState(devices.length === 1 ? devices[0].id : null);

  const panelRef = useRef(null);
  const cancelRef = useRef(null);
  const titleId = useId();
  useDialogFocus({ panelRef, initialFocus: () => cancelRef.current, onClose: onCancel });

  const selected = devices.find((d) => d.id === selectedId) ?? null;
  const bodyText = typeof body === "function" ? (selected ? body(selected) : null) : body;
  const danger = typeof destructive === "function" ? !!selected && destructive(selected) : destructive;

  return html`
    <div
      class="confirm-modal-backdrop"
      onClick=${(event) => { event.stopPropagation(); onCancel?.(); }}
    >
      <div ref=${panelRef} tabindex="-1" role="dialog" aria-modal="true" aria-labelledby=${titleId} class="confirm-modal" onClick=${(e) => e.stopPropagation()}>
        <div id=${titleId} class="confirm-modal-title">${title}</div>
        ${devices.length === 0
          ? html`<div class="confirm-modal-body">${resolvedEmptyText}</div>`
          : html`
              <div class="member-picker-list" role="radiogroup" aria-label=${title} onKeyDown=${handleRadioKey}>
                ${devices.map(
                  (d) => html`
                    <button
                      type="button"
                      role="radio"
                      aria-checked=${d.id === selectedId}
                      tabindex=${d.id === selected?.id || (!selected && d.id === devices[0]?.id) ? 0 : -1}
                      class=${`member-picker-item${d.id === selectedId ? " selected" : ""}`}
                      onClick=${() => setSelectedId(d.id)}
                    >
                      ${d.icon ?? html`<${KindIcon} kind=${d.kind} size=${14} class="member-picker-item-icon" />`}
                      <span class="member-picker-item-name">${d.name}</span>
                      ${d.hint && html`<span class="member-picker-item-hint">${d.hint}</span>`}
                    </button>
                  `,
                )}
              </div>
            `}
        ${bodyText && html`<div class="confirm-modal-body">${bodyText}</div>`}
        <div class="confirm-modal-actions">
          <button type="button" ref=${cancelRef} class="btn-ghost" onClick=${onCancel}>${t("content.memberPicker.cancel")}</button>
          <button
            type="button"
            class="btn-primary ${danger ? "danger" : ""}"
            disabled=${!selected}
            onClick=${() => selected && onConfirm?.(selected.id)}
          >
            ${resolvedConfirmLabel}
          </button>
        </div>
      </div>
    </div>
  `;
}
