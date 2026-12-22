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
      await stage.click("chat-new");
      await stage.see("chat-empty-title");
      await stage.click(conversation);
      await stage.first("chat-citations-");
    },
  },
];
