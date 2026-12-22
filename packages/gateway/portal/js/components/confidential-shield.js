// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The mark after a provider or model name served by a confidential backend:
 * one whose requests reach the model only through a hardware enclave the
 * gateway verifies first, encrypted to it. A small shield sized to the text,
 * explaining itself on hover or keyboard focus, and to screen readers.
 */

import { html } from "htm/preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

export const CONFIDENTIAL_EXPLANATION =
  "Confidential inference: requests are encrypted to a hardware enclave that the gateway verifies before sending anything, so the provider can't read your data.";

const TIP_WIDTH = 280;
/** The height the explanation wraps to at that width, with some to spare. */
const TIP_ROOM = 120;
const GAP = 6;
const EDGE = 12;

/** Above the shield when the explanation fits there, else below; centred on it, within the viewport. */
export function shieldTipPlacement(rect, viewport) {
  const width = Math.min(TIP_WIDTH, viewport.width - EDGE * 2);
  const centred = (rect.left + rect.right - width) / 2;
  const left = Math.max(EDGE, Math.min(centred, viewport.width - width - EDGE));
  return rect.top - GAP - EDGE >= TIP_ROOM
    ? { left, width, bottom: viewport.height - rect.top + GAP }
    : { left, width, top: rect.bottom + GAP };
}

/**
 * `focusable` makes the shield reachable by keyboard, for places where it is
 * not inside another control (a card button already takes the focus).
 *
 * The explanation is a manual popover, so it shows in the browser's top layer
 * and no scrolling panel or dialog around the shield can clip it.
 */
export function ConfidentialShield({ focusable = false }) {
  const [placement, setPlacement] = useState(null);
  const shieldRef = useRef(null);
  const tipRef = useRef(null);
  const open = placement !== null;

  const show = () =>
    setPlacement(
      shieldTipPlacement(shieldRef.current.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      }),
    );
  const hide = () => setPlacement(null);

  useLayoutEffect(() => {
    if (open) tipRef.current?.showPopover?.();
  }, [open]);

  // The explanation is placed once, so it closes rather than drift from its shield.
  useEffect(() => {
    if (!open) return undefined;
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [open]);

  return html`<span
    ref=${shieldRef}
    class="confidential-shield"
    role="img"
    aria-label=${CONFIDENTIAL_EXPLANATION}
    tabindex=${focusable ? 0 : undefined}
    onMouseEnter=${show}
    onMouseLeave=${hide}
    onFocus=${show}
    onBlur=${hide}
  >
    <svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M12 2 4 5v6.1c0 5.05 3.41 9.76 8 10.9 4.59-1.14 8-5.85 8-10.9V5l-8-3Zm-1.2 14.2-3.5-3.5 1.4-1.4 2.1 2.1 4.9-4.9 1.4 1.4-6.3 6.3Z"
      />
    </svg>
    ${
      open
        ? html`<span
            ref=${tipRef}
            class="confidential-shield-tip"
            popover="manual"
            aria-hidden="true"
            style=${{
              left: `${placement.left}px`,
              width: `${placement.width}px`,
              top: placement.top === undefined ? "auto" : `${placement.top}px`,
              bottom: placement.bottom === undefined ? "auto" : `${placement.bottom}px`,
            }}
            >${CONFIDENTIAL_EXPLANATION}</span
          >`
        : null
    }
  </span>`;
}
