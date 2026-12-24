// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Journey } from "../journey.js";

export const sourcesJourneys: readonly Journey[] = [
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
    title: "Look for a source to add and open its setup",
    areas: ["sources"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-sources");
      await stage.click("add-source");
      await stage.fill("add-source-search", "notion");
      await stage.gone("add-source-gmail");
      await stage.picture("found");
      await stage.click(await stage.first("add-source-notion"));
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
];
