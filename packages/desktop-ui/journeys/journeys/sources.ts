// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { PlainJourney } from "../journey.js";

export const sourcesJourneys: readonly PlainJourney[] = [
  {
    id: "source",
    title: "Open a source from the table and look at its settings",
    areas: ["sources"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-sources");
      await stage.see("sources-table");
      await stage.picture("sources");
      await stage.click("sources-table", {
        part: await stage.part("sources-table", "Apple Calendar"),
      });
      await stage.read(/^Recently collected$/u);
      await stage.picture("source");
      await stage.back();
      await stage.see("sources-table");
    },
  },
  {
    id: "source-add",
    title: "Open a source from the catalogue, then the setup of one not added yet",
    areas: ["sources/add"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-sources");
      await stage.click("add-source");
      await stage.fill("add-source-search", "notion");
      await stage.gone("add-source-gmail");
      await stage.picture("found");
      await stage.click(await stage.first("add-source-notion"));
      await stage.read(/^Recently collected$/u);
      await stage.picture("added");
      await stage.click("sidebar-place-sources");
      await stage.click("add-source");
      await stage.click("add-source-web");
      await stage.gone("add-source-page");
      await stage.picture("setup");
    },
  },
  {
    id: "phone",
    title: "Show the code that connects an iPhone",
    areas: ["devices"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-devices");
      await stage.first("device-row-");
      await stage.picture("devices");
      await stage.click("devices-connect");
      await stage.picture("kinds");
      await stage.click("connect-device-ios");
      await stage.gone("connect-device-android");
      await stage.picture("iphone");
    },
  },
  {
    id: "source-pause",
    title: "Pause a source, then resume it",
    areas: ["sources"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-sources");
      await stage.click("sources-table", {
        part: await stage.part("sources-table", "Apple Calendar"),
      });
      await stage.click("source-settings-pause");
      await stage.see("source-settings-paused");
      await stage.picture("paused");
      await stage.click("source-settings-resume");
      await stage.gone("source-settings-paused");
    },
  },
  {
    id: "source-settings",
    title: "Change how often a source is checked, save it and put it back",
    areas: ["sources/settings"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-sources");
      const interval = "source-setting-syncInterval";
      const openInterval = async (): Promise<string> => {
        await stage.click("sources-table", {
          part: await stage.part("sources-table", "Apple Calendar"),
        });
        // The recent events load separately, pushing the editor down when they arrive.
        await stage.read(/^Recently collected$/u);
        const { props } = await stage.see(interval);
        return String(props?.["value"] ?? "").replace(/\n$/, "");
      };
      const saveAndCheck = async (expected: string): Promise<void> => {
        await stage.click("source-settings-omnesis-save");
        await stage.gone("source-settings-omnesis-banner");
        await stage.see("source-settings-omnesis-notice");
        // Saving moves the fields as the notice appears and the footer leaves. Reopen
        // the source to check the persisted value before targeting the editor again.
        await stage.click("sidebar-place-search");
        await stage.see("library-search-input");
        await stage.click("sidebar-place-sources");
        if ((await openInterval()) !== expected) {
          throw new Error("The saved sync interval was not retained when reopening the source.");
        }
      };
      const before = await openInterval();
      const changed = before === "25m" ? "30m" : "25m";
      await stage.fill(interval, changed);
      await stage.picture("changed");
      await saveAndCheck(changed);
      await stage.fill(interval, before);
      await saveAndCheck(before);
    },
  },
  {
    id: "history-import",
    title: "Try to bring in the older history of a source from a backup that is not there",
    areas: ["sources/history"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-sources");
      await stage.click("sources-table", {
        part: await stage.part("sources-table", "WhatsApp Messages"),
      });
      await stage.read(/^Recently collected$/u);
      await stage.click("source-settings-history");
      await stage.click("history-backupKind");
      await stage.click("history-backupKind", { part: "android" });
      await stage.gone("history-backupPath");
      await stage.fill("history-androidBackupPath", "/nowhere/msgstore.db.crypt15");
      await stage.fill("history-androidKeySecret", "0".repeat(64));
      await stage.picture("details");
      await stage.click("history-import-start");
      // Nothing was imported, and the owner learns that instead of waiting.
      await stage.see("history-import-again", 30_000);
      await stage.picture("stopped");
      await stage.click("history-import-again");
      const { props } = await stage.see("history-androidBackupPath");
      if (props?.["value"] !== "/nowhere/msgstore.db.crypt15")
        throw new Error("The details have to be entered again.");
      const secret = await stage.see("history-androidKeySecret");
      if (secret.props?.["value"]) throw new Error("The key was kept after it was sent.");
    },
  },
  {
    id: "device-rename",
    title: "Give this computer another name, then its own name again",
    areas: ["devices"],
    starts: "library",
    async run(stage) {
      const rename = async (row: string, name: string): Promise<string> => {
        await stage.click(row, { part: "menu" });
        await stage.click(row, { part: "rename" });
        await stage.fill("device-rename-name", name);
        await stage.picture("rename");
        await stage.click("device-rename-save");
        await stage.gone("device-rename-name");
        return stage.titled("device-row-", name);
      };
      await stage.click("sidebar-place-devices");
      const row = await stage.first("device-row-");
      const name = String((await stage.see(row)).props?.["title"]);
      await rename(await rename(row, "Study computer"), name);
    },
  },
];
