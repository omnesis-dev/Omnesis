// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are authored JavaScript.
import { readCaptureDraft, writeCaptureDraft, clearCaptureDraft } from "./capture-draft.js";

describe("tab-local capture recovery", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  test("restores unsent text and the same failed-attempt receipt after remount", () => {
    const pending = { id: "fictional-receipt", text: "An invented reminder", capturedAt: "2026-01-01T12:00:00Z" };
    writeCaptureDraft("  An invented reminder  ", pending);
    expect(readCaptureDraft()).toEqual({ text: "  An invented reminder  ", pending });
    clearCaptureDraft(pending);
    expect(readCaptureDraft()).toBeNull();
  });
  test("a late success cannot erase a different draft written after navigation", () => {
    const previous = { id: "old", text: "Earlier invented note" };
    writeCaptureDraft("New invented note", { id: "new", text: "New invented note" });
    clearCaptureDraft(previous);
    expect(readCaptureDraft()?.text).toBe("New invented note");
  });
  test("editing after a failed attempt invalidates its retry receipt", () => {
    writeCaptureDraft("Revised note", { id: "old", text: "Original note" });
    expect(readCaptureDraft()?.pending).toBeNull();
  });
  test("keeps an over-limit draft available for editing rather than losing the words", () => {
    const text = "a".repeat(8200);
    writeCaptureDraft(text);
    expect(readCaptureDraft()?.text).toBe(text);
  });
  test("logout clears the tab-local draft", () => {
    writeCaptureDraft("Private fictional note");
    clearCaptureDraft();
    expect(readCaptureDraft()).toBeNull();
  });
  test("storage refusal and malformed data never break capture", () => {
    vi.stubGlobal("sessionStorage", { getItem: () => "{", setItem: () => { throw new Error("blocked"); } });
    expect(readCaptureDraft()).toBeNull();
    expect(writeCaptureDraft("Still editable")).toBe(false);
    expect(() => clearCaptureDraft()).not.toThrow();
  });
});
