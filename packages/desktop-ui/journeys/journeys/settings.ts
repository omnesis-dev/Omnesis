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
    areas: ["settings"],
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
];
