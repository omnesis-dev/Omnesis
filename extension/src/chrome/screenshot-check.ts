// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The page's own answer to "may the worker shoot you now, as this capture?",
 * asked just before a screenshot. Only the page can see its DOM, so this is
 * where the screenshot honours what the text capture honours and more: the
 * page must still be at the address and on the capture the worker is about to
 * illustrate, focused and visible, with no detected sensitive field or typing
 * in its DOM and open shadow roots. This is best-effort screening: closed
 * shadow roots and embedded frame contents are not inspected, and the page
 * can change between the check and the shot. Pixels are not redacted.
 */

import { hasSensitiveField, isSensitiveInput } from "../capture/sensitive-fields.js";

export const SCREENSHOT_CHECK_TYPE = "screenshot-check";

/** Worker → page: may the page be shot as the capture of `contentHash` at `url`? */
export interface ScreenshotCheckMessage {
  type: typeof SCREENSHOT_CHECK_TYPE;
  url: string;
  contentHash: string;
}

/**
 * Page → worker: this page is visible and focused again after a capture, so a
 * screenshot its tab missed may be tried now. Carries nothing: the worker
 * knows the tab from the sender, and asks the page again before any shot.
 */
export const SCREENSHOT_IN_VIEW_TYPE = "screenshot-in-view";

export function isScreenshotInViewMessage(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === SCREENSHOT_IN_VIEW_TYPE
  );
}

export type ScreenshotCheckRefusal =
  "navigated" | "other-capture" | "not-focused" | "sensitive-field" | "typing";

export type ScreenshotCheckResult = { ok: true } | { ok: false; reason: ScreenshotCheckRefusal };

export function isScreenshotCheckMessage(value: unknown): value is ScreenshotCheckMessage {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Partial<ScreenshotCheckMessage>;
  return (
    message.type === SCREENSHOT_CHECK_TYPE &&
    typeof message.url === "string" &&
    typeof message.contentHash === "string"
  );
}

/** Input types that hold no typed text. */
const UNTYPED_INPUTS = new Set([
  "button",
  "submit",
  "reset",
  "image",
  "checkbox",
  "radio",
  "file",
  "hidden",
  "range",
  "color",
]);

function isEditable(element: Element | null): boolean {
  if (!element) return false;
  const tag = element.tagName.toLowerCase();
  if (tag === "textarea" || tag === "select") return true;
  if (tag === "input") {
    return !UNTYPED_INPUTS.has(((element as HTMLInputElement).type || "text").toLowerCase());
  }
  for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
    const editable = ancestor.getAttribute("contenteditable")?.toLowerCase();
    if (editable === "false") return false;
    if (editable === "" || editable === "true" || editable === "plaintext-only") return true;
  }
  return (element as HTMLElement).isContentEditable === true;
}

/** Native focus is retargeted to a host; inspect each accessible root itself. */
function* openRoots(root: Document | ShadowRoot): Generator<Document | ShadowRoot> {
  yield root;
  for (const element of root.querySelectorAll("*")) {
    if (element.shadowRoot) yield* openRoots(element.shadowRoot);
  }
}

function holdsTypedValue(root: Document | ShadowRoot): boolean {
  for (const element of root.querySelectorAll("input, textarea")) {
    const control = element as HTMLInputElement | HTMLTextAreaElement;
    if (element.tagName.toLowerCase() === "input" && UNTYPED_INPUTS.has(control.type)) continue;
    if ((control.value ?? "") !== (control.defaultValue ?? "")) return true;
  }
  return false;
}

export function checkScreenshot(
  page: {
    document: Document;
    location: Pick<Location, "href">;
    /** The content hash of the last capture this page emitted and the address it was of, if any. */
    lastEmitted: { hash: string; url: string } | null;
  },
  request: ScreenshotCheckMessage,
): ScreenshotCheckResult {
  const { document } = page;
  if (page.location.href !== request.url) return { ok: false, reason: "navigated" };
  // An in-page navigation keeps the document: until the new address is captured,
  // the last capture is still of the one before it.
  if (page.lastEmitted?.hash !== request.contentHash || page.lastEmitted.url !== request.url) {
    return { ok: false, reason: "other-capture" };
  }
  if (document.visibilityState !== "visible" || !document.hasFocus()) {
    return { ok: false, reason: "not-focused" };
  }
  if (hasSensitiveField(document)) {
    return { ok: false, reason: "sensitive-field" };
  }
  for (const root of openRoots(document)) {
    // Screenshot pixels also include sensitive select/textarea controls;
    // the shared text-capture detector intentionally only inspects inputs.
    for (const control of root.querySelectorAll("select, textarea")) {
      if (isSensitiveInput(control)) return { ok: false, reason: "sensitive-field" };
    }
    if (isEditable(root.activeElement) || holdsTypedValue(root)) {
      return { ok: false, reason: "typing" };
    }
  }
  return { ok: true };
}
