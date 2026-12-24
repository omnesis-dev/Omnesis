// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Journey } from "../journey.js";

export const setupJourneys: readonly Journey[] = [
  {
    id: "setup-choices",
    title: "Look at both ways to start and come back from each",
    areas: ["setup"],
    starts: "fresh",
    async run(stage) {
      await stage.see("setup-welcome", 60_000);
      await stage.picture("welcome");
      await stage.click("create-library");
      await stage.see("home-choice");
      await stage.read(/ free$/u);
      await stage.picture("home");
      await stage.click("home-choice", { part: "elsewhere" });
      await stage.see("home-elsewhere-guide");
      await stage.gone("library-location");
      await stage.picture("elsewhere");
      await stage.click("home-elsewhere-sign-in");
      await stage.see("join-choice");
      await stage.click("join-choice", { part: "use" });
      await stage.read(/turn on collection later/u);
      await stage.picture("use-only");
      await stage.click("onboarding-back");
      await stage.click("onboarding-back");
      await stage.see("setup-welcome");
      await stage.click("find-library");
      await stage.see("join-sign-in");
    },
  },
  {
    id: "setup-create-library",
    title: "Prepare a library up to the account page",
    areas: ["setup"],
    starts: "fresh",
    async run(stage) {
      await stage.see("setup-welcome", 60_000);
      await stage.click("create-library");
      await stage.see("library-location");
      await stage.click("use-this-computer");
      await stage.gone("home-choice");
      await stage.picture("preparing");
      await stage.see("account-terms", 5 * 60_000);
      await stage.picture("account");
    },
  },
  {
    id: "checklist",
    title: "Follow each optional step of Setup and come back",
    areas: ["checklist"],
    starts: "library",
    async run(stage) {
      for (const [step, opened] of Object.entries({
        "setup-models": "settings-tabs",
        "setup-iphone": "connect-device",
        "setup-browser-extension": undefined,
      })) {
        await stage.click("sidebar-place-setup");
        await stage.see("setup-sources");
        await stage.click(step);
        if (opened) await stage.see(opened);
        await stage.gone("setup-sources");
        await stage.picture(step);
      }
    },
  },
];
