// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { remoteLibrary } from "../library-status.js";
import { updatesScreen } from "../lifecycle/index.js";
import { Panel } from "./shared.js";
import type { App } from "../../app/app.js";

const sections = [
  { id: "general", title: "General", icon: { symbol: "settings" } },
  { id: "ai", title: "AI", icon: { symbol: "sparkle" } },
  { id: "backups", title: "Backups", icon: { symbol: "backup" } },
  { id: "storage", title: "Storage", icon: { symbol: "storage" } },
  { id: "updates", title: "Updates", icon: { symbol: "update" } },
  { id: "memory", title: "Performance", icon: { symbol: "performance" } },
  { id: "privacy", title: "Privacy", icon: { symbol: "privacy" } },
] as const;
export type Section = (typeof sections)[number]["id"];

/** The parts of Settings, above whichever of them is open. */
export const sectionTabs = (selected: Section, onSelect: (section: Section) => void): UiNode =>
  ui.tabs({
    name: "settings-tabs",
    style: "places",
    selected,
    items: sections,
    onSelect: (id) => onSelect(id as Section),
  });

/** Beside the title, whose library these settings are about when another computer keeps it. */
export function libraryName(app: App): UiNode | undefined {
  const text = remoteLibrary(app);
  return text === undefined
    ? undefined
    : ui.text({ name: "settings-remote-library", text, tone: "secondary", maxLines: 1 });
}

/** The page about new versions, as a section of Settings. */
export class UpdatesPanel extends Panel {
  readonly #page;

  /** @param inFront Whether the owner is looking at this section. */
  constructor(app: App, inFront: () => boolean) {
    super();
    this.#page = this.adopt(updatesScreen(app));
    // Seeing the section is being told about the version it shows.
    this.own(
      app.updates.subscribe(() => {
        if (inFront()) app.updates.acknowledge();
      }),
    );
  }

  /** The section was opened, or came back to the front. */
  override shown(): void {
    this.#page.shown();
  }

  render(): Children {
    return this.#page.render().slots["children"] ?? [];
  }
}
