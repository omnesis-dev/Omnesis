// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { places } from "../../src/app/navigator.js";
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
        await stage.front(String(props?.["title"]));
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
];
