// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Journey } from "../journey.js";

export const settingsJourneys: readonly Journey[] = [
  {
    id: "settings-sections",
    title: "Visit every section of Settings",
    areas: ["settings"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-settings");
      const expected = {
        ai: "ai-instructions",
        backups: "backup-status",
        storage: "storage-picture",
        privacy: "privacy-summary",
        memory: "settings-tabs",
        general: "settings-library-status",
      };
      for (const [section, control] of Object.entries(expected)) {
        await stage.click("settings-tabs", { part: section });
        await stage.see(control);
        await stage.picture(section);
      }
    },
  },
  {
    id: "appearance",
    title: "Switch to the dark appearance and back",
    areas: ["settings"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-settings");
      await stage.click("desktop-appearance");
      await stage.click("desktop-appearance", { part: "dark" });
      await stage.picture("dark");
      await stage.click("desktop-appearance");
      await stage.click("desktop-appearance", { part: "system" });
      await stage.picture("system");
    },
  },
  {
    id: "backup",
    title: "Back the library up and see it in the list",
    areas: ["lifecycle/backups"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-settings");
      await stage.click("settings-tabs", { part: "backups" });
      await stage.click("backup-create");
      // The button makes way for the progress and comes back with the result.
      await stage.gone("backup-create");
      await stage.see("backup-create", 120_000);
      await stage.read(/^Backed up /);
      await stage.picture("backed-up");
    },
  },
  {
    id: "removal-considered",
    title: "Consider removing Omnesis and leave without doing it",
    areas: ["lifecycle"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-settings");
      await stage.click("settings-remove");
      await stage.click("removal-choice", { part: "erase" });
      await stage.picture("erase");
      await stage.click("removal-choice", { part: "keep" });
      await stage.back();
      await stage.see("settings-remove");
    },
  },
  {
    id: "instructions",
    title: "Tell Omnesis how to write answers, then clear it",
    areas: ["settings/instructions"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-settings");
      await stage.click("settings-tabs", { part: "ai" });
      await stage.click("ai-instructions");
      for (const text of ["Keep answers short.", ""]) {
        await stage.fill("instructions-editor", text);
        await stage.click("instructions-save");
        await stage.see("instructions-saved");
        await stage.picture(text ? "written" : "cleared");
      }
    },
  },
  {
    id: "ai-service",
    title: "Look for an AI service to connect and leave without giving it a key",
    areas: ["models"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-settings");
      await stage.click("settings-tabs", { part: "ai" });
      await stage.click("ai-provider-more");
      await stage.fill("ai-services-search", "mistral");
      await stage.gone("ai-provider-preset-openai");
      await stage.click("ai-provider-preset-mistral");
      await stage.gone("ai-services-search");
      await stage.picture("key");
      await stage.back();
      await stage.see("ai-services-search");
    },
  },
  {
    id: "storage-limit",
    title: "Limit the size of the library, then lift the limit",
    areas: ["settings/storage"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-settings");
      await stage.click("settings-tabs", { part: "storage" });
      await stage.click("storage-limit");
      await stage.fill("storage-limit-size", "75");
      await stage.picture("limit");
      await stage.click("storage-save-limit");
      await stage.click("storage-limit");
      await stage.gone("storage-limit-size");
    },
  },
  {
    id: "restore-considered",
    title: "Look at how a backup is restored and leave without doing it",
    areas: ["lifecycle"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-settings");
      await stage.click("settings-tabs", { part: "backups" });
      // The list of backups pushes the rest of the page down as it arrives.
      await stage.see("backup-status");
      await stage.click("backup-restore");
      await stage.gone("backup-create");
      await stage.picture("restore");
      await stage.back();
      await stage.see("backup-create");
    },
  },
  {
    id: "connection",
    title: "See how other devices reach the library, and follow it to Setup",
    areas: ["away"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-settings");
      await stage.click("settings-connection");
      await stage.see("connection-steps");
      await stage.picture("connection");
      await stage.click("connection-open-setup");
      await stage.selected("navItem", "sidebar-place-setup");
    },
  },
];
