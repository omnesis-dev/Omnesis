// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { VisitingAssistant } from "../assistant.js";
import type { Journey } from "../journey.js";

export const assistantsJourneys: readonly Journey[] = [
  {
    id: "access-level",
    title: "Create an access level that may only save notes, then remove it",
    areas: ["assistants/levels"],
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
    areas: ["assistants/policies"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-assistants");
      await stage.click("assistant-policies");
      await stage.click(await stage.titled("policy-row-", "Default policy"));
      await stage.gone("policies-new");
      await stage.picture("policy");
    },
  },
  {
    id: "policy-change",
    title: "Write a privacy policy, change it, compare both versions and delete it",
    areas: ["assistants/policies"],
    starts: "library",
    async run(stage) {
      const name = `Family ${Date.now() % 100_000}`;
      await stage.click("sidebar-place-assistants");
      await stage.click("assistant-policies");
      await stage.click("policies-new");
      await stage.fill("policy-create-name", name);
      await stage.click("policy-template-balanced");
      await stage.picture("new");
      await stage.click("policy-create");
      await stage.gone("policy-create");
      await stage.click("policy-rule-0");
      await stage.see("policy-rule-summary");
      await stage.picture("rule");
      await stage.back();
      await stage.click("policy-section-0");
      await stage.see("policy-section-text");
      await stage.picture("section");
      await stage.back();
      await stage.click("policy-editing");
      await stage.fill("policy-editor", "Share calendar titles. Ask before anything else.");
      await stage.click("policy-review");
      await stage.see("policy-diff");
      await stage.picture("comparison");
      await stage.click("policy-save");
      await stage.gone("policy-save");
      await stage.click("policy-actions");
      await stage.click("policy-actions", { part: "delete" });
      await stage.click("policy-delete-confirm", { part: "confirm" });
      await stage.see("policies-new");
    },
  },
  {
    id: "assistant-allowed",
    title: "Let an assistant that asks use the library, then disconnect it",
    areas: ["assistants"],
    starts: "library",
    async run(stage) {
      const name = `Helper ${Date.now() % 100_000}`;
      await stage.see("sidebar-place-assistants");
      const assistant = await VisitingAssistant.asks(name);
      // The owner started this in the assistant a moment ago, so its page opens by itself.
      await stage.front(`${name} wants to use your library`);
      await stage.see("connection-code");
      await stage.read(new RegExp(`^${assistant.code}$`, "u"));
      await stage.picture("asked");
      await stage.click("assistant-access-sources");
      await stage.click("assistant-access-sources-allow-all");
      await stage.picture("sources");
      await stage.back();
      await stage.front(`${name} wants to use your library`);
      await stage.click("assistant-allow");
      await stage.front(`${name} may use your library`);
      if (!(await assistant.mayUseLibrary())) throw new Error("The assistant was not let in.");
      await stage.picture("allowed");
      await stage.click("connection-request-done");
      await stage.click("sidebar-place-assistants");
      await stage.click(await stage.titled("connection-", name));
      await stage.see("assistant-disconnect");
      await stage.picture("connection");
      await stage.click("assistant-disconnect");
      await stage.click("assistant-disconnect-confirm", { part: "delete" });
      await stage.gone("assistant-disconnect");
    },
  },
  {
    id: "assistant-refused",
    title: "Refuse an assistant that asks to use the library",
    areas: ["assistants"],
    starts: "library",
    async run(stage) {
      const name = `Stranger ${Date.now() % 100_000}`;
      await stage.see("sidebar-place-assistants");
      const assistant = await VisitingAssistant.asks(name);
      await stage.front(`${name} wants to use your library`);
      await stage.click("assistant-deny");
      await stage.gone("assistant-deny");
      if (await assistant.mayUseLibrary()) throw new Error("A refused assistant was let in.");
      await stage.click("sidebar-place-assistants");
      await stage.see("access-level-create");
      await stage.picture("refused");
    },
  },
];
