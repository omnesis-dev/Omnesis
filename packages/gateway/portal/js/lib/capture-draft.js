// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Tab-scoped drafts stay on this gateway's origin and are removed on logout.
const KEY = "omnesis.capture-draft";

export function readCaptureDraft() {
  try {
    const draft = JSON.parse(sessionStorage.getItem(KEY) || "null");
    if (!draft || typeof draft.text !== "string") return null;
    return { text: draft.text, pending: draft.pending?.text === draft.text.trim() ? draft.pending : null };
  } catch { return null; }
}

export function writeCaptureDraft(text, pending = null) {
  try {
    if (!text) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, JSON.stringify({ text, pending }));
    return true;
  } catch { return false; }
}

export function clearCaptureDraft(expected) {
  try {
    if (expected) {
      const current = readCaptureDraft();
      if (current?.pending?.id !== expected.id || current?.text.trim() !== expected.text) return;
    }
    sessionStorage.removeItem(KEY);
  } catch { /* Storage may be unavailable. */ }
}
