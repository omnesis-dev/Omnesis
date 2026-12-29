// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { places } from "../../src/app/navigator.js";
import { library } from "../library.js";
import type { Journey } from "../journey.js";

export const shellJourneys: readonly Journey[] = [
  {
    id: "shell-places",
    title: "Visit every place in the sidebar",
    areas: ["shell"],
    starts: "library",
    async run(stage) {
      for (const place of places) {
        await stage.click(`sidebar-place-${place}`);
        await stage.selected("navItem", `sidebar-place-${place}`);
        const { props } = await stage.see(`sidebar-place-${place}`);
        // The place to ask is where a conversation starts, and its page says so.
        await stage.front(place === "ask" ? "Ask Omnesis" : String(props?.["title"]));
        const { nodes } = await stage.look();
        if (nodes.some((node) => node.name === "runtime-error"))
          throw new Error(`Opening ${place} failed.`);
        await stage.picture(place);
      }
    },
  },
  {
    id: "shell-keyboard",
    title: "Reach a new conversation, search and Settings from the keyboard alone",
    areas: ["shell"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-people");
      await stage.selected("navItem", "sidebar-place-people");
      await stage.press("ctrl+n");
      await stage.see("chat-empty-title");
      // With the cursor in the question, where a text box has shortcuts of its own.
      await stage.type("When");
      await stage.press("ctrl+comma");
      await stage.see("settings-tabs");
      await stage.press("ctrl+f");
      await stage.see("library-search-submit");
      await stage.picture("search");
    },
  },
  {
    id: "keyboard-only",
    title: "Search, read a document, come back and save a note without the pointer",
    areas: ["shell", "library", "notes"],
    starts: "library",
    async run(stage) {
      const text = `The ladder is at Jamie's ${Date.now() % 100_000}`;
      await stage.see("sidebar-place-search");
      await stage.press("ctrl+f");
      await stage.see("library-search-input");
      await stage.tabTo("library-search-input");
      await stage.type("budget");
      await stage.press("Return");
      const result = await stage.first("search-document-");
      await stage.tabTo(result);
      await stage.picture("result");
      await stage.press("Return");
      await stage.read(/^Details$/u);
      await stage.picture("document");
      await stage.back();
      await stage.see(result);
      await stage.tabTo("sidebar-place-notes");
      await stage.press("Return");
      await stage.selected("navItem", "sidebar-place-notes");
      await stage.tabTo("notes-composer");
      await stage.type(text);
      await stage.press("Tab");
      await stage.tabTo("notes-save");
      await stage.press("space");
      await stage.titled("notes-note-", text);
      await stage.picture("saved");
      const { entries } = await library.get<{ entries: unknown[] }>("/notes/history");
      if (!JSON.stringify(entries).includes(text))
        throw new Error("The library does not have the note.");
    },
  },
];
