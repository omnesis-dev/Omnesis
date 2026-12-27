// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Kebab (⋯) popover menu for per-row actions in a table.
 *
 * Positioned `fixed` rather than absolutely, so the popover escapes the
 * horizontal-overflow clipping every wide table wrapper sets, and flipped
 * above the trigger when there is no room below. Closes on outside click,
 * Escape, scroll and resize — a popover pinned to a viewport coordinate is
 * wrong the moment the row moves under it.
 *
 * The caller supplies items; this owns only the shell. `label` is what the
 * item reads, `onSelect` is what it does, `danger` tints it, `disabled`
 * greys it out, and `hint` is a short line under the label — the reason a
 * disabled item cannot be chosen, read as part of its name. `title` provides
 * the explanation as a tooltip without a visible hint. `icon` is a small
 * decorative mark drawn before the label.
 *
 * A disabled item with an explanation is marked `aria-disabled` rather than disabled,
 * so it stays focusable and the arrow keys still reach it: a reason the
 * keyboard cannot land on is never read. Choosing it does nothing.
 */

import { html } from "htm/preact";
import { useLayoutEffect, useId, useRef, useState } from "preact/hooks";

/** Approximate rendered height of one item — used only to decide flip. */
const ITEM_HEIGHT_PX = 36;

/** Roving arrow-key navigation inside an open menu. */
export function handleMenuKeyNav(event, onClose) {
  if (event.key === "Escape" || event.key === "Tab") {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
    }
    onClose();
    return;
  }
  const items = Array.from(event.currentTarget.querySelectorAll("[role^='menuitem']:not(:disabled)"));
  if (items.length === 0) return;
  const index = items.indexOf(document.activeElement);
  if (event.key === "ArrowDown") {
    event.preventDefault();
    items[(index + 1) % items.length]?.focus();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    items[index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length]?.focus();
  } else if (event.key === "Home") {
    event.preventDefault();
    items[0]?.focus();
  } else if (event.key === "End") {
    event.preventDefault();
    items[items.length - 1]?.focus();
  }
}

/**
 * @param {object} props
 * @param {Array<{label: string, onSelect: () => void, danger?: boolean, disabled?: boolean, hint?: string, title?: string, checked?: boolean, icon?: import("preact").ComponentChildren}>} props.items
 * @param {string} [props.label="Actions"]  accessible name for the trigger.
 * @param {string} [props.triggerTitle] Optional descriptive tooltip for the trigger.
 * @param {import("preact").ComponentChildren} [props.triggerContent] Content for a labelled toolbar menu.
 */
export function RowActionMenu({
  items, label = "Actions", triggerTitle = label, className = "row-action-menu", onOpenChange, triggerContent,
  triggerClass = "row-action-trigger", popoverClass = "row-action-popover", itemClass = "row-action-item",
}) {
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const menuId = useId();
  const openAtEnd = useRef(false);
  useLayoutEffect(() => { onOpenChange?.(open); }, [open]);

  const close = (restore = true) => {
    if (restore) triggerRef.current?.focus();
    setOpen(false);
  };

  const toggle = () => {
    if (open) {
      close();
      return;
    }
    const rect = triggerRef.current.getBoundingClientRect();
    const menuHeight = items.reduce((height, item) => height + ITEM_HEIGHT_PX + (item.hint ? ITEM_HEIGHT_PX : 0), 8);
    const spaceBelow = window.innerHeight - rect.bottom;
    const flipped = spaceBelow < menuHeight && rect.top > menuHeight;
    const right = window.innerWidth - rect.right;
    setStyle({
      ...(flipped
        ? { bottom: `${window.innerHeight - rect.top + 4}px`, right: `${Math.max(8, right)}px` }
        : { top: `${rect.bottom + 4}px`, right: `${Math.max(8, right)}px` }),
      "max-width": "calc(100vw - 16px)",
      "max-height": "calc(100vh - 16px)",
      "overflow-y": "auto",
    });
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!open) return undefined;
    const bounds = menuRef.current.getBoundingClientRect();
    if (bounds.left < 8 || bounds.bottom > window.innerHeight - 8) {
      setStyle((previous) => {
        const next = { ...previous };
        if (bounds.left < 8) { delete next.right; next.left = "8px"; }
        if (bounds.bottom > window.innerHeight - 8) { delete next.bottom; next.top = `${Math.max(8, window.innerHeight - bounds.height - 8)}px`; }
        return next;
      });
    }
    const choices = [...menuRef.current.querySelectorAll('[role^="menuitem"]:not([disabled])')];
    ((openAtEnd.current ? choices.at(-1) : choices[0]) ?? menuRef.current)?.focus();
    openAtEnd.current = false;
    const onDocMouse = (e) => {
      if (menuRef.current?.contains(e.target)) return;
      if (triggerRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    const onReflow = (event) => {
      if (event.type === "scroll" && menuRef.current?.contains(event.target)) return;
      close();
    };
    document.addEventListener("mousedown", onDocMouse);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onReflow, true);
    window.addEventListener("resize", onReflow);
    return () => {
      document.removeEventListener("mousedown", onDocMouse);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onReflow, true);
      window.removeEventListener("resize", onReflow);
    };
  }, [open]);

  const run = (fn) => () => {
    close();
    fn?.();
  };
  const styleStr = style
    ? Object.entries(style)
        .map(([k, v]) => `${k}:${v}`)
        .join(";")
    : "";

  return html`
    <div class=${className}>
      <button
        ref=${triggerRef}
        type="button"
        class=${`btn-tiny ${triggerClass}`}
        title=${triggerTitle}
        aria-label=${label}
        aria-haspopup="menu"
        aria-expanded=${open}
        aria-controls=${open ? menuId : undefined}
        onKeyDown=${(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            openAtEnd.current = event.key === "ArrowUp";
            if (!open) toggle();
            else {
              const choices = [...menuRef.current.querySelectorAll('[role^="menuitem"]:not([disabled])')];
              ((openAtEnd.current ? choices.at(-1) : choices[0]) ?? menuRef.current)?.focus();
            }
          }
        }}
        onClick=${toggle}
      >
        ${triggerContent ?? html`<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>`}
      </button>
      ${open &&
      html`<div
        ref=${menuRef}
        id=${menuId}
        class=${popoverClass}
        aria-label=${label}
        role="menu"
        tabindex="-1"
        style=${styleStr}
        onKeyDown=${(e) => handleMenuKeyNav(e, close)}
      >
        ${items.map((item) => {
          const explained = Boolean(item.disabled && (item.hint || item.title));
          return html`
            <button
              type="button"
              tabindex="-1"
              class=${`${itemClass}${item.danger ? " danger" : ""}`}
              role=${typeof item.checked === "boolean" ? "menuitemradio" : "menuitem"}
              aria-checked=${typeof item.checked === "boolean" ? item.checked : undefined}
              title=${item.title || item.hint || undefined}
              aria-label=${item.disabled && item.title ? `${item.label}: ${item.title}` : undefined}
              onClick=${item.disabled ? undefined : run(item.onSelect)}
              disabled=${item.disabled && !explained}
              aria-disabled=${explained ? "true" : undefined}
            >
              ${item.icon ? html`<span class="row-action-item-icon" aria-hidden="true">${item.icon}</span>` : null}
              ${item.label}
              ${item.checked ? html`<svg class="row-action-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m5 12 4 4 10-10" /></svg>` : null}
              ${item.hint ? html`<small class="row-action-item-hint">${item.hint}</small>` : null}
            </button>
          `;
        })}
      </div>`}
    </div>
  `;
}
