// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { AiPanel } from "./ai-panel.js";
import { AiSettings } from "./ai-settings.js";
import { BackupsPanel } from "./backups.js";
import { ClosedSettingsScreen } from "./closed.js";
import { ConnectionScreen } from "./connection.js";
import { GeneralPanel } from "./general.js";
import { PerformancePanel } from "./performance.js";
import { PrivacyPanel } from "./privacy.js";
import { libraryName, sectionTabs, UpdatesPanel, type Section } from "./sections.js";
import { StoragePanel } from "./storage.js";
import type { App } from "../../app/app.js";
import type { Panel } from "./shared.js";

/** What a link into Settings can name: one of its sections, or the page behind General. */
export type SettingsSection = Section | "connection";

/** Every setting of the library and of this application, one section at a time. */
class SettingsScreen extends Screen {
  readonly #app: App;
  /** A section keeps what it read and what was typed in it while others are looked at. */
  readonly #panels = new Map<Section, Panel>();
  #ai: AiSettings | undefined;
  #section: Section;
  /** Whether a link named the page about the connection, until that is open. */
  #connection: boolean;

  constructor(app: App, section: SettingsSection = "general") {
    super();
    this.#app = app;
    this.#connection = section === "connection";
    this.#section = section === "connection" ? "general" : section;
    this.own(app.session.subscribe(() => this.changed()));
    this.#open();
  }

  override shown(): void {
    this.#panels.get(this.#section)!.shown();
    if (!this.#connection) return;
    this.#connection = false;
    // The page is still being put on the stack here.
    queueMicrotask(() => {
      if (!this.disposed) this.#app.nav.push(new ConnectionScreen(this.#app));
    });
  }

  render(): UiNode {
    return ui.page(
      { title: "Settings", width: "reading", actions: libraryName(this.#app) },
      sectionTabs(this.#section, (section) => this.#show(section)),
      ui.stack({ key: this.#section, gap: "loose" }, this.#panels.get(this.#section)!.render()),
    );
  }

  #show(section: Section): void {
    this.#section = section;
    this.#open();
    this.#panels.get(section)!.shown();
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
        return new AiPanel(
          this.#app,
          ai(),
          () => this.#section === "ai" && this.#app.nav.top === this,
        );
      case "backups":
        return new BackupsPanel(this.#app);
      case "storage":
        return new StoragePanel(this.#app);
      case "updates":
        return new UpdatesPanel(
          this.#app,
          () => this.#section === "updates" && this.#app.nav.top === this,
        );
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
