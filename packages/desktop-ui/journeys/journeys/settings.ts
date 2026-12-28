// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { library } from "../library.js";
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
        updates: "update-status",
        memory: "memory-usage",
        privacy: "privacy-summary",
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
    title: "Switch to the dark appearance and to the light one while a question is half written",
    areas: ["settings", "shell/window"],
    starts: "library",
    async run(stage) {
      const question = "Who booked the";
      const appear = async (id: string): Promise<number> => {
        await stage.click("sidebar-place-settings");
        await stage.click("desktop-appearance");
        await stage.click("desktop-appearance", { part: id });
        await stage.picture(id);
        return stage.brightness();
      };
      await stage.click("sidebar-place-ask");
      await stage.fill("chat-input", question);
      const light = await appear("light");
      const dark = await appear("dark");
      if (light < 0.7 || dark > 0.35)
        throw new Error(`The light window is ${light} bright and the dark one ${dark}.`);
      await stage.click("sidebar-place-ask");
      const { props } = await stage.see("chat-input");
      if (String(props?.["value"]).trimEnd() !== question)
        throw new Error("The question was lost with the colours.");
      await stage.picture("dark-question");
      const again = await appear("light");
      if (Math.abs(again - light) > 0.05) throw new Error(`Light again is ${again}, not ${light}.`);
      await appear("system");
    },
  },
  {
    id: "update-found",
    title: "Look for a new version, install it, then go back to the one before",
    areas: ["lifecycle/updates"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-settings");
      await stage.click("settings-tabs", { part: "updates" });
      await stage.click("update-check");
      await stage.reads("Omnesis 1.5.0 is available");
      await stage.read(/^Last checked /u);
      await stage.picture("available");
      await stage.click("update-primary");
      await stage.read(/^Downloaded [1-9]\S* MB of 20 MB$/u);
      await stage.picture("downloading");
      await stage.reads("Updated to 1.5.0");
      await stage.gone("update-primary");
      await stage.picture("updated");
      await stage.click("update-actions");
      await stage.click("update-actions", { part: "back" });
      await stage.click("update-go-back", { part: "confirm" });
      await stage.read(/^You went back to this version\./u);
      await stage.reads("Omnesis 1.4.0");

      // The choice outlives the page that made it.
      const looks = (value: boolean): Promise<true> =>
        stage.until(`Looking for new versions is not ${value ? "on" : "off"}.`, async () =>
          (await stage.see("update-check-automatically")).props?.["value"] === value
            ? true
            : undefined,
        );
      await looks(true);
      await stage.click("update-check-automatically");
      await stage.click("sidebar-place-settings");
      await stage.click("settings-tabs", { part: "updates" });
      await looks(false);
      await stage.picture("by-hand");
    },
  },
  {
    id: "memory-limit",
    title: "Limit the memory of the library, then let Omnesis decide again",
    areas: ["lifecycle/performance"],
    starts: "library",
    async run(stage) {
      const kept = async (): Promise<number | undefined> => {
        const { config } = await library.get<{
          config: { gateway?: { memoryLimitMb?: number | null } };
        }>("/admin/config");
        return config.gateway?.memoryLimitMb ?? undefined;
      };
      await stage.click("sidebar-place-settings");
      await stage.click("settings-tabs", { part: "memory" });
      await stage.read(/^Your library is using \d/u);
      await stage.click("memory-library", { part: "custom" });
      await stage.fill("memory-library-size", "100");
      await stage.read(/^Enter a whole number of at least 256\.$/u);
      await stage.picture("too-small");
      await stage.fill("memory-library-size", "3072");
      await stage.click("memory-save");
      await stage.see("memory-restart-needed");
      await stage.picture("saved");
      if ((await kept()) !== 3072) throw new Error("The library does not have the new limit.");
      await stage.click("memory-library", { part: "automatic" });
      await stage.gone("memory-library-size");
      await stage.click("memory-save");
      await stage.until("The library still has a limit.", async () =>
        (await kept()) === undefined ? true : undefined,
      );
    },
  },
  {
    id: "privacy-choice",
    title: "Decide whether AI services elsewhere may be used, and see that nothing is reported",
    areas: ["settings/privacy"],
    starts: "library",
    async run(stage) {
      const allowed = async (): Promise<boolean> => {
        const { config } = await library.get<{
          config: { inference?: { allowRemoteInference?: boolean } };
        }>("/admin/config");
        return config.inference?.allowRemoteInference === true;
      };
      const becomes = (wanted: boolean): Promise<true> =>
        stage.until(`The library does not have the choice "${wanted}".`, async () =>
          (await allowed()) === wanted ? true : undefined,
        );
      await stage.click("sidebar-place-settings");
      await stage.click("settings-tabs", { part: "privacy" });
      // A library with invented records never reports itself.
      await stage.see("reports-off");
      await stage.gone("reports-toggle");
      const before = (await stage.see("privacy-remote")).props?.["value"] === true;
      if (before !== (await allowed())) throw new Error("The switch differs from the library.");
      const says = {
        true: /^No external AI services are listed/u,
        false: /^Nothing is sent to an AI/u,
      };
      for (const wanted of [!before, before]) {
        await stage.click("privacy-remote");
        await becomes(wanted);
        await stage.read(says[`${wanted}`]);
        await stage.picture(wanted ? "allowed" : "refused");
      }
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
      await stage.click("storage-limit", { part: "limit" });
      await stage.fill("storage-limit-size", "75");
      await stage.picture("limit");
      await stage.click("storage-save-limit");
      await stage.click("storage-limit", { part: "none" });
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
