// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { checkScreenshot, isScreenshotCheckMessage } from "./screenshot-check.js";

const URL_SHOWN = "https://shop.example.com/products/invented-lamp";
const HASH = "c".repeat(64);
const REQUEST = { type: "screenshot-check" as const, url: URL_SHOWN, contentHash: HASH };

function page(
  body: string,
  options: {
    focused?: boolean;
    href?: string;
    lastEmitted?: { hash: string; url: string } | null;
  } = {},
) {
  const { document } = parseHTML(`<!doctype html><html><body>${body}</body></html>`);
  const focused = options.focused ?? true;
  Object.assign(document, {
    visibilityState: focused ? "visible" : "hidden",
    hasFocus: () => focused,
  });
  return {
    document: document as unknown as Document,
    location: { href: options.href ?? URL_SHOWN },
    lastEmitted:
      options.lastEmitted === undefined ? { hash: HASH, url: URL_SHOWN } : options.lastEmitted,
  };
}

function nestedWidget(document: Document) {
  const outer = document.createElement("div");
  document.body.append(outer);
  const outerRoot = outer.attachShadow({ mode: "open" });
  const inner = document.createElement("div");
  outerRoot.append(inner);
  const root = inner.attachShadow({ mode: "open" });
  return {
    root,
    focus(element: Element) {
      // Browser focus is retargeted to each shadow host at its parent root.
      Object.defineProperty(document, "activeElement", { value: outer });
      Object.defineProperty(outerRoot, "activeElement", { value: inner });
      Object.defineProperty(root, "activeElement", { value: element });
    },
  };
}

describe("checkScreenshot", () => {
  it("confirms a focused page still showing the capture, with nothing sensitive on it", () => {
    expect(checkScreenshot(page("<main><h1>An invented lamp</h1></main>"), REQUEST)).toEqual({
      ok: true,
    });
  });

  it("refuses a page that moved to another address on the same site", () => {
    const moved = page("<main>Sign in</main>", { href: "https://shop.example.com/signin" });
    expect(checkScreenshot(moved, REQUEST)).toEqual({ ok: false, reason: "navigated" });
  });

  it("refuses when the page is on another capture, or emitted none", () => {
    const other = { hash: "d".repeat(64), url: URL_SHOWN };
    for (const lastEmitted of [other, null]) {
      expect(checkScreenshot(page("<p>x</p>", { lastEmitted }), REQUEST)).toEqual({
        ok: false,
        reason: "other-capture",
      });
    }
  });

  it("refuses when the last capture was of the address before an in-page navigation", () => {
    const lastEmitted = { hash: HASH, url: "https://shop.example.com/products" };
    expect(checkScreenshot(page("<p>x</p>", { lastEmitted }), REQUEST)).toEqual({
      ok: false,
      reason: "other-capture",
    });
  });

  it("refuses a hidden or unfocused page", () => {
    expect(checkScreenshot(page("<p>x</p>", { focused: false }), REQUEST)).toEqual({
      ok: false,
      reason: "not-focused",
    });
  });

  it.each([
    ['<input type="password">'],
    ['<input autocomplete="one-time-code">'],
    ['<input autocomplete="cc-number">'],
    ['<input name="cardNumber">'],
    ['<input name="cvc">'],
    ['<input name="otp">'],
    ['<input id="verificationCode">'],
    ['<input name="pin_code" inputmode="numeric">'],
    ['<input id="creditCardNumber">'],
    ['<input autocomplete="section-login current-password">'],
  ])("refuses a page carrying %s", (field) => {
    expect(checkScreenshot(page(`<form>${field}</form>`), REQUEST)).toEqual({
      ok: false,
      reason: "sensitive-field",
    });
  });

  it.each([
    '<input type="password">',
    '<input name="otp">',
    '<input id="pinNumber" type="tel">',
    '<input autocomplete="section-billing cc-csc">',
  ])("rechecks a nested widget added after the last capture: %s", (field) => {
    const shown = page("<main>An invented public article.</main>");
    expect(checkScreenshot(shown, REQUEST)).toEqual({ ok: true });
    const widget = nestedWidget(shown.document);
    widget.root.innerHTML = `<form>${field}</form>`;
    expect(checkScreenshot(shown, REQUEST)).toEqual({ ok: false, reason: "sensitive-field" });
  });

  it.each(["textarea", "input", "select", "div"])(
    "refuses a focused %s inside nested shadow roots",
    (tag) => {
      const shown = page("<main>An invented public article.</main>");
      const widget = nestedWidget(shown.document);
      const field = shown.document.createElement(tag);
      if (tag === "div") field.setAttribute("contenteditable", "true");
      widget.root.append(field);
      widget.focus(field);
      expect(checkScreenshot(shown, REQUEST)).toEqual({ ok: false, reason: "typing" });
    },
  );

  it.each(["input", "textarea"])(
    "refuses an unfocused modified %s inside nested shadow roots",
    (tag) => {
      const shown = page("<main>An invented public article.</main>");
      const widget = nestedWidget(shown.document);
      const field = shown.document.createElement(tag) as HTMLInputElement | HTMLTextAreaElement;
      field.defaultValue = "";
      field.value = "An invented private draft";
      widget.root.append(field);
      expect(checkScreenshot(shown, REQUEST)).toEqual({ ok: false, reason: "typing" });
    },
  );

  it("allows an ordinary nested widget without sensitive fields or typing", () => {
    const shown = page("<main>An invented public article.</main>");
    const widget = nestedWidget(shown.document);
    widget.root.innerHTML = '<button>Open article tools</button><input value="">';
    expect(checkScreenshot(shown, REQUEST)).toEqual({ ok: true });
  });

  it.each([
    '<select autocomplete="cc-exp-month"><option>January</option></select>',
    '<textarea autocomplete="one-time-code"></textarea>',
  ])("refuses a sensitive non-input control in the page or nested roots: %s", (field) => {
    expect(checkScreenshot(page(field), REQUEST)).toEqual({
      ok: false,
      reason: "sensitive-field",
    });
    const shown = page("<main>An invented public article.</main>");
    const widget = nestedWidget(shown.document);
    widget.root.innerHTML = field;
    expect(checkScreenshot(shown, REQUEST)).toEqual({ ok: false, reason: "sensitive-field" });
  });

  it.each([
    '<div contenteditable="true"><span tabindex="0">Draft</span></div>',
    '<div contenteditable="plaintext-only"><span tabindex="0">Draft</span></div>',
    '<div contenteditable="true"><div contenteditable="invalid"><span tabindex="0">Draft</span></div></div>',
    '<div contenteditable="false"><div contenteditable="true"><span tabindex="0">Draft</span></div></div>',
  ])("refuses inherited editing at the focused descendant: %s", (markup) => {
    const shown = page("<main>An invented public article.</main>");
    const widget = nestedWidget(shown.document);
    widget.root.innerHTML = markup;
    widget.focus(widget.root.querySelector("span")!);
    expect(checkScreenshot(shown, REQUEST)).toEqual({ ok: false, reason: "typing" });
  });

  it("honors a noneditable boundary inside an editable ancestor", () => {
    const shown = page("<main>An invented public article.</main>");
    const widget = nestedWidget(shown.document);
    widget.root.innerHTML =
      '<div contenteditable="true"><div contenteditable="false"><span tabindex="0">Article tools</span></div></div>';
    widget.focus(widget.root.querySelector("span")!);
    expect(checkScreenshot(shown, REQUEST)).toEqual({ ok: true });
  });

  it("refuses while an editable element is focused", () => {
    const shown = page('<textarea id="note"></textarea>');
    (shown.document.getElementById("note") as unknown as { focus(): void }).focus?.();
    Object.defineProperty(shown.document, "activeElement", {
      value: shown.document.getElementById("note"),
    });
    expect(checkScreenshot(shown, REQUEST)).toEqual({ ok: false, reason: "typing" });
  });

  it("refuses while a form control holds a typed value", () => {
    const shown = page('<input id="q" type="text" value="">');
    (shown.document.getElementById("q") as HTMLInputElement).value = "an invented query";
    expect(checkScreenshot(shown, REQUEST)).toEqual({ ok: false, reason: "typing" });
  });

  it("recognises only a well-formed check message", () => {
    expect(isScreenshotCheckMessage(REQUEST)).toBe(true);
    expect(isScreenshotCheckMessage({ type: "screenshot-check", url: URL_SHOWN })).toBe(false);
    expect(isScreenshotCheckMessage(null)).toBe(false);
  });
});
