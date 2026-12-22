// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { updatesScreen } from "../lifecycle/index.js";
import { AiPanel } from "./ai-panel.js";
import { AiSettings } from "./ai-settings.js";
import { BackupsPanel } from "./backups.js";
import { ClosedSettingsScreen } from "./closed.js";
import { ConnectionScreen } from "./connection.js";
import { GeneralPanel } from "./general.js";
import { PerformancePanel } from "./performance.js";
import { PrivacyPanel } from "./privacy.js";
import { StoragePanel } from "./storage.js";
import type { App } from "../../app/app.js";
import type { Panel } from "./shared.js";

const sections = [
  { id: "general", title: "General", icon: { symbol: "settings" } },
  { id: "ai", title: "AI", icon: { symbol: "sparkle" } },
  { id: "backups", title: "Backups", icon: { symbol: "backup" } },
  { id: "storage", title: "Storage", icon: { symbol: "storage" } },
  { id: "privacy", title: "Privacy", icon: { symbol: "privacy" } },
  { id: "memory", title: "Performance", icon: { symbol: "performance" } },
] as const;
type Section = (typeof sections)[number]["id"];
/** The pages behind General that a link into Settings can open directly. */
const pages = {
  updates: updatesScreen,
  connection: (app: App): Screen => new ConnectionScreen(app),
};
/** What a link into Settings can name: one of its sections, or one of those pages. */
export type SettingsSection = Section | keyof typeof pages;

/** Every setting of the library and of this application, one section at a time. */
class SettingsScreen extends Screen {
  readonly #app: App;
  /** A section keeps what it read and what was typed in it while others are looked at. */
  readonly #panels = new Map<Section, Panel>();
  #ai: AiSettings | undefined;
  #section: Section;
  /** The page a link named, until it is open. */
  #page: keyof typeof pages | undefined;

  constructor(app: App, section: SettingsSection = "general") {
    super();
    this.#app = app;
    if (section === "updates" || section === "connection") {
      this.#section = "general";
      this.#page = section;
    } else this.#section = section;
    this.own(app.session.subscribe(() => this.changed()));
    this.#open();
  }

  override shown(): void {
    const page = this.#page;
    if (!page) return;
    this.#page = undefined;
    // The page is still being put on the stack here.
    queueMicrotask(() => {
      if (!this.disposed) this.#app.nav.push(pages[page](this.#app));
    });
  }

  render(): UiNode {
    return ui.page(
      { title: "Settings", width: "reading" },
      ui.tabs({
        name: "settings-tabs",
        selected: this.#section,
        items: sections,
        onSelect: (id) => this.#show(id as Section),
      }),
      ui.stack({ key: this.#section, gap: "loose" }, this.#panels.get(this.#section)!.render()),
    );
  }

  #show(section: Section): void {
    this.#section = section;
    this.#open();
    this.changed();
  }

  #open(): void {
    if (this.#panels.has(this.#section)) return;
    this.#panels.set(this.#section, this.adopt(this.#create(this.#section)));
  }

  #create(section: Section): Panel {
    const ai = (): AiSettings => (this.#ai ??= this.adopt(new AiSettings(this.#app)));
    switch (section) {
      case "general":
        return new GeneralPanel(this.#app, () => this.#show("storage"));
      case "ai":
        return new AiPanel(this.#app, ai());
      case "backups":
        return new BackupsPanel(this.#app);
      case "storage":
        return new StoragePanel(this.#app);
      case "privacy":
        return new PrivacyPanel(this.#app, ai());
      case "memory":
        return new PerformancePanel(this.#app);
    }
  }
}

/** What Settings offers while no library is open. */
export const closedSettingsScreen = (app: App): Screen => new ClosedSettingsScreen(app);
/** Settings, at one section when it is named. */
export const settingsScreen = (app: App, section?: SettingsSection): Screen =>
  new SettingsScreen(app, section);
