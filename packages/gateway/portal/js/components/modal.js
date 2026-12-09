// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Generic overlay modal — a backdrop + centred panel that the caller fills
 * with arbitrary children (a form, a picker, anything). It owns only the
 * shell behaviour every modal in the portal needs:
 *
 *   - Escape closes (calls `onClose`).
 *   - Click on the backdrop closes; clicks inside the panel don't bubble out.
 *   - On open, focus moves to the first focusable control in the body — the
 *     ✕ Close button is chrome, and landing on it announces the way out
 *     before the thing being opened — falling back to the panel itself when
 *     the body has none. Tab is kept inside the panel (a lightweight focus
 *     trap) so focus can't wander to the page behind the overlay.
 *   - On close, focus returns to whatever held it when the modal opened, so
 *     dismissing a dialog opened from a button leaves the keyboard where the
 *     reader left it rather than at the top of the document.
 *
 * It's the render-prop sibling of `ConfirmModal` (which bakes in title +
 * confirm/cancel buttons). Reach for `Modal` when the body is custom — e.g.
 * the add-backend form or the model picker.
 */

import { html } from "htm/preact";
import { useId, useRef } from "preact/hooks";
import { dialogControls, useDialogFocus } from "./dialog-focus.js";
import { t } from "../lib/i18n.js";

/**
 * @param {object} props
 * @param {boolean} props.open
 * @param {() => void} props.onClose      fired on Esc / backdrop click / ✕.
 * @param {string} [props.title]          rendered in the header when set.
 * @param {string} [props.ariaLabel]      accessible name for a dialog without a header.
 * @param {string} [props.subtitle]       muted line under the title.
 * @param {string} [props.size="md"]      "sm" | "md" | "lg" → panel width.
 * @param {() => HTMLElement | null} [props.initialFocus]  the element focused on open, in place of the
 *                                        body's first control: one whose focus starts something.
 * @param {*} props.children              the modal body.
 */
export function Modal({ open, onClose, title, ariaLabel, subtitle, size = "md", initialFocus, children }) {
  const panelRef = useRef(null);
  const bodyRef = useRef(null);

  const titleId = useId();
  const subtitleId = useId();
  useDialogFocus({
    open,
    panelRef,
    initialFocus: () => initialFocus?.() ?? dialogControls(bodyRef.current)[0] ?? panelRef.current,
    onClose,
  });

  if (!open) return null;

  return html`
    <div class="modal-backdrop" onClick=${(event) => { event.stopPropagation(); onClose?.(); }}>
      <div
        class="modal-panel modal-panel--${size}"
        role="dialog"
        aria-modal="true"
        aria-label=${ariaLabel ?? title ?? t("content.modal.defaultAria")}
        aria-labelledby=${title && !ariaLabel ? titleId : undefined}
        aria-describedby=${subtitle ? subtitleId : undefined}
        tabindex="-1"
        ref=${panelRef}
        onClick=${(e) => e.stopPropagation()}
      >
        ${title
          ? html`<div class="modal-head">
              <div>
                <div id=${titleId} class="modal-title">${title}</div>
                ${subtitle ? html`<div id=${subtitleId} class="modal-subtitle">${subtitle}</div>` : null}
              </div>
              <button type="button" class="modal-close" aria-label=${t("content.modal.closeAria")} onClick=${onClose}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
            </div>`
          : null}
        <div class="modal-body" ref=${bodyRef}>${children}</div>
      </div>
    </div>
  `;
}
