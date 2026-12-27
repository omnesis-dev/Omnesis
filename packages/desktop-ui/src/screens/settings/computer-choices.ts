// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  chooseOpenAtLogin,
  chooseTheme,
  chosenTheme,
  opensAtLogin,
  type Theme,
} from "../../app/desktop-choices.js";
import { Model } from "../../runtime/model.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { Work } from "./shared.js";
import type { App } from "../../app/app.js";

const themes: readonly { value: Theme; title: string }[] = [
  { value: "system", title: "Same as the system" },
  { value: "light", title: "Light" },
  { value: "dark", title: "Dark" },
];

/** What the owner chooses for the application on this computer, with or without a library open. */
export class ComputerChoices extends Model {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  /** Choices shown while the application applies them. */
  #theme: Theme | undefined;
  #login: boolean | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.own(app.readiness.subscribe(() => this.changed()));
  }

  /** Why the last choice was not applied. */
  card(): UiNode | undefined {
    return this.#work.card();
  }

  /** @param otherwise What starts at sign-in whatever the choice is. */
  startup(otherwise?: string): UiNode {
    return ui.switchRow({
      name: "settings-startup",
      title: "Open Omnesis when you sign in",
      subtitle: ["For requests and notifications.", otherwise].filter(Boolean).join(" "),
      icon: { symbol: "power" },
      value: this.#login ?? opensAtLogin(this.#app),
      onChange: (enabled) => this.#setOpenAtLogin(enabled),
    });
  }

  appearance(): UiNode {
    return ui.group(
      { title: "Appearance" },
      ui.selectRow({
        name: "desktop-appearance",
        title: "Colors",
        icon: { symbol: "eye" },
        value: this.#theme ?? chosenTheme(this.#app),
        options: themes,
        onChange: (value) => this.#setTheme(value as Theme),
      }),
    );
  }

  #setTheme(theme: Theme): void {
    this.#theme = theme;
    void this.#work
      .run("theme", "The appearance didn’t change. Try again.", () => chooseTheme(this.#app, theme))
      .finally(() => {
        this.#theme = undefined;
        this.changed();
      });
  }

  #setOpenAtLogin(enabled: boolean): void {
    this.#login = enabled;
    void this.#work
      .run(
        "login",
        `Omnesis couldn’t turn this ${enabled ? "on" : "off"}. Check the apps your system starts when you sign in.`,
        () => chooseOpenAtLogin(this.#app, enabled),
      )
      .finally(() => {
        this.#login = undefined;
        this.changed();
      });
  }
}
