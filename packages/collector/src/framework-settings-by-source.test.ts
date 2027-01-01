// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which of Omnesis's own settings every source this collector can host is
 * offered, as an operator would see them in its settings.
 *
 * The table is written out on purpose. A source that gains or loses a
 * setting — because it starts reading attachments, is pushed rather than
 * synced, or stops being aged out — changes this test, and whoever makes the
 * change has to say that the editor's new list is right. A source added
 * without an entry fails here until someone does.
 */

import { describe, expect, test } from "vitest";
import {
  frameworkSettingsFor,
  isDrivenByHost,
  keepsPictureCopies,
  serializeDescriptor,
} from "@omnesis/source-sdk";
import { allDefinitions, extractDescriptors } from "./source-descriptors.js";

const SCHEDULED = ["syncInterval", "maxAge"];
const ATTACHMENTS = [
  "extractAttachments",
  "attachmentPreviews",
  "attachmentTypes",
  "attachmentMaxSizeBytes",
  "attachmentMaxTextLength",
];

/** A source that keeps small copies of the pictures attached to its items. */
const PICTURES = [
  "extractAttachments",
  "documentPreviews",
  "attachmentPreviews",
  "describePictures",
  "attachmentTypes",
  "attachmentMaxSizeBytes",
  "attachmentMaxTextLength",
];

const EXPECTED: Record<string, string[]> = {
  antigravity: SCHEDULED,
  "apple-calendar": SCHEDULED,
  "apple-call-log": SCHEDULED,
  "apple-contacts": ["syncInterval"],
  // It makes its own previews of its attachments, with a setting of their own.
  "apple-imessage": [...SCHEDULED, ...PICTURES.filter((name) => name !== "attachmentPreviews")],
  "apple-notes": [...SCHEDULED, ...PICTURES],
  "apple-reminders": [...SCHEDULED, ...PICTURES],
  "apple-voicemail": SCHEDULED,
  beeper: [...SCHEDULED, ...PICTURES],
  "browser-history": SCHEDULED,
  "chrome-bookmarks": SCHEDULED,
  "claude-code": SCHEDULED,
  codex: SCHEDULED,
  coinbase: SCHEDULED,
  discord: [...SCHEDULED, ...PICTURES],
  "enable-banking-accounts": SCHEDULED,
  github: SCHEDULED,
  "github-commits": SCHEDULED,
  gmail: [...SCHEDULED, ...PICTURES],
  "google-activity": SCHEDULED,
  "google-calendar": [...SCHEDULED, ...PICTURES],
  "google-contacts": ["syncInterval"],
  "google-drive": [...SCHEDULED, ...PICTURES],
  "granola-meetings": SCHEDULED,
  // Pushed to the gateway by the agent harness: nothing to schedule, but
  // what arrives is still aged out.
  hermes: ["maxAge"],
  imap: [...SCHEDULED, ...PICTURES],
  immich: [...SCHEDULED, "documentPreviews", "describePictures"],
  kondo: SCHEDULED,
  "local-files": [...SCHEDULED, ...ATTACHMENTS],
  "lunchflow-accounts": SCHEDULED,
  maildir: [...SCHEDULED, ...PICTURES],
  "notion-databases": [...SCHEDULED, ...PICTURES],
  "notion-pages": [...SCHEDULED, ...PICTURES],
  "obsidian-notes": [...SCHEDULED, ...PICTURES],
  "omatel-calls": SCHEDULED,
  "omatel-messages": [...SCHEDULED, ...PICTURES],
  onedrive: [...SCHEDULED, ...PICTURES],
  openclaw: ["maxAge"],
  "outlook-calendar": [...SCHEDULED, ...PICTURES],
  "outlook-email": [...SCHEDULED, ...PICTURES],
  "paperless-documents": SCHEDULED,
  pi: SCHEDULED,
  plaid: SCHEDULED,
  "plaud-recordings": SCHEDULED,
  "quo-calls": SCHEDULED,
  "quo-messages": [...SCHEDULED, ...PICTURES],
  "screen-time": SCHEDULED,
  slack: [...SCHEDULED, ...PICTURES],
  "slack-session": [...SCHEDULED, ...PICTURES],
  "strava-activities": SCHEDULED,
  "telegram-messages": [...SCHEDULED, ...PICTURES],
  things: SCHEDULED,
  // Pushed by the browser extension and the Safari extension.
  web: ["maxAge"],
  "whatsapp-messages": [...SCHEDULED, ...PICTURES],
};

const descriptors = allDefinitions.flatMap(extractDescriptors);

describe("Omnesis's settings for every source", () => {
  test("every source has an entry, and every entry is a source", () => {
    expect(descriptors.map((d) => String(d.id)).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  test.each(descriptors.map((d) => [String(d.id), d] as const))("%s", (id, descriptor) => {
    const names = (imageUnderstanding: boolean) =>
      frameworkSettingsFor(serializeDescriptor(descriptor), imageUnderstanding).map((s) => s.name);
    const offered = names(true);
    expect(offered).toEqual(EXPECTED[id]);
    // Without the experiment, only a source that makes previews offers the choice.
    expect(names(false)).toEqual(
      offered.filter(
        (name) =>
          name !== "describePictures" &&
          (name !== "documentPreviews" || descriptor.documentPreviews === true),
      ),
    );
    // Each one offered is one the source acts on: the interval only for a
    // source the collector schedules (the sync engine never arms a timer for
    // any other), attachment limits only for one that reads attachments,
    // previews only for one that makes them.
    expect(offered.includes("syncInterval")).toBe(isDrivenByHost(descriptor));
    expect(offered.includes("extractAttachments")).toBe(descriptor.readsAttachments === true);
    expect(offered.includes("attachmentPreviews")).toBe(
      descriptor.readsAttachments === true && descriptor.documentPreviews !== true,
    );
    expect(offered.includes("documentPreviews")).toBe(keepsPictureCopies(descriptor, true));
    expect(offered.includes("describePictures")).toBe(keepsPictureCopies(descriptor, true));
    expect(offered.includes("maxAge")).toBe(descriptor.maxAgeApplies !== false);
  });
});
