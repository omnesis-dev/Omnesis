// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Journey } from "../journey.js";

export const assistantsJourneys: readonly Journey[] = [
  {
    id: "access-level",
    title: "Create an access level that may only save notes, then remove it",
    areas: ["assistants"],
    starts: "library",
    async run(stage) {
      // The name must not be taken by an earlier run that stopped halfway.
      const name = `Notes only ${Date.now() % 100_000}`;
      await stage.click("sidebar-place-assistants");
      await stage.click("access-level-create");
      await stage.fill("access-level-name", name);
      await stage.click("assistant-access-notes");
      await stage.click("assistant-access-answer");
      await stage.gone("assistant-access-answer-options");
      await stage.picture("rules");
      await stage.click("access-level-save");
      await stage.gone("access-level-save");
      await stage.click("sidebar-place-assistants");
      const level = await stage.titled("level-", name);
      await stage.picture("created");
      const menu = level.replace("level-", "level-menu-");
      await stage.click(menu);
      await stage.click(menu, { part: "delete" });
      await stage.click("level-delete-confirm", { part: "confirm" });
      await stage.gone(level);
    },
  },
  {
    id: "assistant-connect",
    title: "Follow the guide that connects an assistant",
    areas: ["assistants"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-assistants");
      // Without an assistant yet, the page itself asks for the first one.
      await stage.click(await stage.first("assistant-connect"));
      await stage.picture("assistants");
      await stage.click("connect-assistant-claudeCode");
      await stage.gone("connect-assistant-chatgpt");
      await stage.picture("guide");
    },
  },
  {
    id: "policy",
    title: "Read the privacy policy answers are checked against",
    areas: ["assistants"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-assistants");
      await stage.click("assistant-policies");
      await stage.click(await stage.titled("policy-row-", "Default policy"));
      await stage.gone("policies-new");
      await stage.picture("policy");
    },
  },
];
