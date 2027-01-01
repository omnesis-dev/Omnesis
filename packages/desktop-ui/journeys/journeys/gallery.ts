// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { nodes, type NodeDefinition } from "../../src/protocol/nodes.js";
import type { Journey } from "../journey.js";
import type { Stage } from "../stage.js";

/** Events the pointer and the keyboard cannot cause inside the window. */
const ELSEWHERE: Readonly<Record<string, string>> = {
  "tray.activate": "the tray journeys use the real icon",
  "tray.choose": "the tray journeys use the real icon",
  "composer.files": "files come from another application, dropped or pasted",
};
/** A side pane opens and closes only where it does not fit beside the page. */
const NARROW: Readonly<Record<string, string>> = {
  "split.toggle": "the window is wide enough for both panes",
};

/** Opens a page from the sidebar, which a narrow window shows on its own. */
async function visit(stage: Stage, page: string): Promise<void> {
  const item = `gallery-nav-${page}`;
  const { nodes: seen } = await stage.look();
  if (!seen.some((node) => node.name === item && node.visible)) await stage.back();
  await stage.click(item);
  await stage.see(`gallery-${page}`);
}

async function waitFor(stage: Stage, event: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await stage.heard()).has(event)) {
    if (Date.now() > deadline) throw new Error(`"${event}" was not reported.`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Waits until the page itself has scrolled to a control, which `click` would do for it. */
async function onScreen(stage: Stage, name: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const { nodes: seen } = await stage.look();
    if (seen.some((node) => node.name === name && node.visible)) return;
    if (Date.now() > deadline) throw new Error(`The page did not scroll to "${name}".`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function chooseFrom(stage: Stage, name: string, id: string): Promise<void> {
  await stage.click(name, { part: "menu" });
  await stage.click(name, { part: id });
}

export const galleryJourneys: readonly Journey[] = [
  {
    id: "gallery-events",
    title: "Draw every control and cause every event",
    areas: ["desktop-controls"],
    starts: "gallery",
    async run(stage) {
      const conversations = "gallery-conversations";
      await stage.see("gallery-nav-controls");
      await stage.click("gallery-conversation-1");
      const { nodes: opened } = await stage.look();
      if (!opened.some((node) => node.name === "gallery-status" && node.visible))
        await stage.back();
      // A desktop may give the first field the keyboard by itself, and then a click changes nothing.
      const searched = (await stage.look()).nodes.find((node) => node.name === conversations);
      if (!searched?.parts.some((part) => part.id === "search" && part.selected))
        await stage.click(conversations, { part: "search" });
      await stage.type("race");
      await waitFor(stage, "navSection.search");
      await chooseFrom(stage, "gallery-conversation-1", "pin");
      await stage.click("gallery-status");

      await visit(stage, "controls");
      await stage.click("gallery-strip", { part: "close" });
      await stage.click("gallery-row");
      await chooseFrom(stage, "gallery-row", "remove");
      await stage.click("gallery-linked-row", { part: "link:person:1" });
      await stage.click("gallery-thumbnails", { part: "form" });
      await stage.click("gallery-expander", { part: "toggle" });
      await stage.click("gallery-expander", { part: "check" });
      await stage.click("gallery-switch");
      await stage.click("gallery-check");
      await stage.click("gallery-select");
      await stage.click("gallery-select", { part: "b" });
      await stage.click("gallery-select");
      await stage.click("gallery-select", { part: "a" });
      await stage.read(/select = "a"/u);
      await stage.click("gallery-slider", { part: "slider" });
      await stage.picture("controls");
      await stage.click("gallery-radio", { part: "b" });
      await stage.fill("gallery-text", "Maya");
      await stage.press("Return");
      await stage.press("Tab");
      await waitFor(stage, "textRow.blur");
      await stage.click("gallery-menu");
      await stage.click("gallery-menu", { part: "one" });
      await stage.fill("gallery-search", "race");
      await stage.press("Return");
      await stage.click("gallery-chips", { part: "notes" });
      await stage.click("gallery-chips", { part: "remove:mail" });
      await stage.click("gallery-tabs", { part: "waiting" });
      await stage.picture("controls-end");

      await visit(stage, "content");
      await stage.click("gallery-text-link", { part: "link:https://example.com" });
      await stage.click("gallery-rich-text", { part: "link:document:race" });
      await stage.picture("content");
      await stage.click("gallery-image");
      await stage.click("gallery-code", { part: "copy" });
      await stage.picture("content-end");

      await visit(stage, "status");
      await stage.click("gallery-details", { part: "toggle" });
      await stage.picture("status");
      await stage.click("gallery-fail");
      await onScreen(stage, "gallery-failure");

      await visit(stage, "data");
      await stage.click("gallery-table", { part: "Mail" });
      await stage.click("gallery-table", { part: "link:Notes" });
      await stage.click("gallery-table", { part: "sort:count" });
      await stage.click("gallery-table", { part: "Mail:menu" });
      await stage.click("gallery-table", { part: "Mail:sync" });
      await stage.picture("data");
      await stage.click("gallery-tile-1");
      await chooseFrom(stage, "gallery-tile-1", "open");
      const { nodes: data } = await stage.look();
      const split = data.find((node) => node.name === "gallery-split");
      const folded = split?.parts.some((part) => part.id === "open") === true;
      if (folded) await stage.click("gallery-split", { part: "open" });
      await stage.click("gallery-card");
      if (folded) await stage.click("gallery-split", { part: "close" });
      await stage.click("gallery-meter", { part: "files" });
      await stage.click("gallery-trail-item", { part: "activate" });
      await stage.click("gallery-remark", { part: "link:https://example.com" });
      await stage.click("gallery-quotation", { part: "link:https://example.com/race" });
      await stage.click("gallery-quotation", { part: "link:https://example.com" });
      await stage.click("gallery-timeline-item", { part: "activate" });
      await stage.click("gallery-timeline-item", { part: "toggle" });
      await stage.picture("data-end");

      await visit(stage, "conversation");
      await stage.click("gallery-message", { part: "attachment:map" });
      await chooseFrom(stage, "gallery-message", "copy");
      await stage.click("gallery-activity", { part: "toggle" });
      await stage.click("gallery-answer", { part: "link:document:race" });
      await stage.picture("conversation");
      const composer = "gallery-composer";
      await stage.click(composer, { part: "remove:b" });
      await stage.click(composer, { part: "attach" });
      await stage.click(composer, { part: "record" });
      await stage.picture("recording");
      await stage.click(composer, { part: "record" });
      await stage.fill(composer, "Which gate?");
      await stage.press("Return");
      await stage.click(composer, { part: "stop" });

      await visit(stage, "controls");
      await stage.click("gallery-open-page");
      await stage.see("gallery-pushed");
      await stage.picture("pushed");
      await stage.back();
      await stage.gone("gallery-pushed");
      await stage.click("gallery-open-dialog");
      await stage.see("gallery-dialog");
      await stage.picture("dialog");
      await stage.press("Escape");
      await stage.gone("gallery-dialog");
      await stage.click("gallery-open-alert");
      await stage.picture("alert");
      await stage.click("gallery-alert", { part: "delete" });
      await stage.gone("gallery-alert");

      const heard = await stage.heard();
      const silent = Object.entries<NodeDefinition>(nodes)
        .flatMap(([kind, { events }]) => Object.keys(events).map((event) => `${kind}.${event}`))
        .filter(
          (event) => !heard.has(event) && !(event in ELSEWHERE) && (folded || !(event in NARROW)),
        );
      if (silent.length > 0) throw new Error(`Nothing caused ${silent.join(", ")}.`);
    },
  },
];
