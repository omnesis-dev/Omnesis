// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The mark after a provider or model name served by a confidential backend:
 * one whose requests reach the model only through a hardware enclave the
 * gateway verifies first, encrypted to it. A small shield sized to the text,
 * explaining itself on hover or keyboard focus, and to screen readers.
 */

import { html } from "htm/preact";

export const CONFIDENTIAL_EXPLANATION =
  "Confidential inference: requests are encrypted to a hardware enclave that the gateway verifies before sending anything, so the provider can't read your data.";

/**
 * `focusable` makes the shield reachable by keyboard, for places where it is
 * not inside another control (a card button already takes the focus).
 */
export function ConfidentialShield({ focusable = false }) {
  return html`<span
    class="confidential-shield"
    role="img"
    aria-label=${CONFIDENTIAL_EXPLANATION}
    data-tip=${CONFIDENTIAL_EXPLANATION}
    tabindex=${focusable ? 0 : undefined}
  >
    <svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M12 2 4 5v6.1c0 5.05 3.41 9.76 8 10.9 4.59-1.14 8-5.85 8-10.9V5l-8-3Zm-1.2 14.2-3.5-3.5 1.4-1.4 2.1 2.1 4.9-4.9 1.4 1.4-6.3 6.3Z"
      />
    </svg>
  </span>`;
}
