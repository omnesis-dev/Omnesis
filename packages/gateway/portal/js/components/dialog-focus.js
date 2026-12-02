// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { useLayoutEffect, useRef } from "preact/hooks";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function dialogControls(panel) {
  if (!panel) return [];
  return [...panel.querySelectorAll(FOCUSABLE)].filter(
    (element) =>
      element.getAttribute("tabindex") !== "-1" &&
      !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
      // Layout-less test documents expose no offsetParent property.
      (element.offsetParent !== null ||
        element.getClientRects?.().length ||
        element === document.activeElement),
  );
}

function isTopDialog(panel) {
  const dialogs = [
    ...document.querySelectorAll('[aria-modal="true"], .confirm-modal-backdrop'),
  ].filter(
    (dialog) =>
      !dialog.closest('[hidden], [inert], [aria-hidden="true"]') &&
      (dialog.offsetParent !== null || dialog.getClientRects?.().length),
  );
  const top = dialogs.at(-1);
  return top === panel || top?.contains(panel);
}

/** Shared keyboard ownership, stable initial focus, and connected-opener restoration. */
export function useDialogFocus({
  open = true,
  panelRef,
  initialFocus,
  onClose,
  closeDisabled = false,
}) {
  const current = useRef(null);
  current.current = { initialFocus, onClose, closeDisabled };

  const focusInside = (panel) => {
    const preferred = current.current.initialFocus?.();
    (preferred && !preferred.disabled ? preferred : (dialogControls(panel)[0] ?? panel))?.focus?.();
  };

  useLayoutEffect(() => {
    if (!open) return undefined;
    const panel = panelRef.current;
    const opener = document.activeElement;
    if (panel && isTopDialog(panel)) focusInside(panel);
    const onKey = (event) => {
      if (!panel || !isTopDialog(panel) || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!current.current.closeDisabled) current.current.onClose?.();
      } else if (event.key === "Tab") {
        const items = dialogControls(panel);
        const first = items[0];
        const last = items.at(-1);
        if (!first || !panel.contains(document.activeElement)) {
          event.preventDefault();
          (event.shiftKey ? (last ?? panel) : (first ?? panel)).focus?.();
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (
        opener?.isConnected &&
        !opener.disabled &&
        (!document.activeElement?.isConnected ||
          panel?.contains(document.activeElement) ||
          document.activeElement === document.body)
      )
        opener.focus?.();
    };
  }, [open]);

  // A form may replace its fields with progress/actions while remaining open.
  // Repair focus only when that replacement removed or disabled its control.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (
      open &&
      panel &&
      isTopDialog(panel) &&
      (!document.activeElement?.isConnected ||
        document.activeElement.disabled ||
        document.activeElement === document.body)
    ) {
      focusInside(panel);
    }
  });
}

/** Complete roving radio-button keyboard contract for descriptor choice cards. */
export function handleRadioKey(event) {
  const keys = ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"];
  if (!keys.includes(event.key)) return;
  const items = [...event.currentTarget.querySelectorAll('[role="radio"]:not([disabled])')];
  if (!items.length) return;
  const index = items.indexOf(document.activeElement);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : (index + (event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1) + items.length) %
          items.length;
  event.preventDefault();
  items[next].focus();
  items[next].click();
}
