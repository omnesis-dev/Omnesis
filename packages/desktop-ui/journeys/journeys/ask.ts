// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Journey } from "../journey.js";

export const askJourneys: readonly Journey[] = [
  {
    id: "ask",
    title: "Ask a question, read the answer and its sources, and come back to it",
    areas: ["ask"],
    starts: "library",
    async run(stage) {
      const question = "am i on track for the marathon";
      await stage.click("sidebar-place-ask");
      await stage.fill("chat-input", question);
      await stage.press("Return");
      const conversation = await stage.titled("sidebar-conversation-", question);
      const sources = await stage.first("chat-citations-", 60_000);
      await stage.picture("answer");
      await stage.click(sources);
      await stage.first("chat-document-");
      await stage.picture("sources");
      // In a narrow window the sources lie over the conversation until they are closed.
      const { nodes } = await stage.look();
      const panes = nodes.find((node) => node.name === "chat-panes");
      if (panes?.parts.some(({ id }) => id === "close"))
        await stage.click("chat-panes", { part: "close" });
      await stage.click("chat-new");
      await stage.see("chat-empty-title");
      await stage.click(conversation);
      await stage.first("chat-citations-");
    },
  },
  {
    id: "conversation-delete",
    title: "Pin a conversation, change your mind about deleting it, then delete it",
    areas: ["ask"],
    starts: "library",
    async run(stage) {
      const question = `what happened on day ${Date.now() % 100_000}`;
      await stage.click("sidebar-place-ask");
      await stage.fill("chat-input", question);
      await stage.press("Return");
      const conversation = await stage.titled("sidebar-conversation-", question);
      await stage.click(conversation, { part: "menu" });
      await stage.click(conversation, { part: "pin" });
      await stage.picture("pinned");
      const remove = async (answer: string): Promise<void> => {
        await stage.click(conversation, { part: "menu" });
        await stage.click(conversation, { part: "delete" });
        await stage.click("sidebar-conversation-delete-confirm", { part: answer });
        await stage.gone("sidebar-conversation-delete-confirm");
      };
      await remove("cancel");
      await stage.see(conversation);
      await remove("confirm");
      await stage.gone(conversation);
    },
  },
];
