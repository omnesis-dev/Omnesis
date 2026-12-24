// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { Trouble } from "./shared.js";
import type { App } from "../../app/app.js";

export interface NameQuestion {
  /** Prefix of the names of its controls. */
  readonly name: string;
  readonly title: string;
  readonly message?: string;
  readonly value: string;
  readonly action: string;
  /** Why a trimmed, non-empty name cannot be used, or nothing. */
  readonly problem?: (name: string) => string | undefined;
  /** The dialog closes once this resolves, and says what went wrong when it does not. */
  readonly save: (name: string) => Promise<void>;
  readonly fallback: string;
}

export const MAX_NAME = 120;

/** Asks for a name and keeps what was typed until it has been saved. */
export class NameDialog extends Screen {
  readonly #trouble: Trouble;
  #value: string;
  #saving = false;

  constructor(
    private readonly app: App,
    private readonly question: NameQuestion,
  ) {
    super();
    this.#value = question.value;
    this.#trouble = this.adopt(new Trouble(`${question.name}-failure`));
  }

  get #problem(): string | undefined {
    const name = this.#value.trim();
    if (!name) return "Enter a name.";
    if (name.length > MAX_NAME) {
      return `A name can be at most ${this.app.formats.number(MAX_NAME)} characters.`;
    }
    return this.question.problem?.(name);
  }

  async #save(): Promise<void> {
    if (this.#saving || this.#problem) return;
    this.#saving = true;
    this.#trouble.clear();
    this.changed();
    try {
      await this.question.save(this.#value.trim());
      this.app.nav.leave(this);
    } catch (error) {
      this.#saving = false;
      if (!this.disposed) this.#trouble.show(error, this.question.fallback);
    }
  }

  render(): UiNode {
    const { name, title, message, action, value } = this.question;
    const problem = this.#problem;
    return ui.dialog(
      {
        name: `${name}-dialog`,
        title,
        size: "small",
        onClose: () => this.app.nav.leave(this),
        actions: [
          ui.button({
            name: `${name}-cancel`,
            title: "Cancel",
            onActivate: () => this.app.nav.leave(this),
          }),
          ui.button({
            name: `${name}-save`,
            title: action,
            style: "suggested",
            isDefault: true,
            busy: this.#saving,
            disabled: problem !== undefined,
            onActivate: () => void this.#save(),
          }),
        ],
      },
      this.#trouble.render(),
      message && ui.text({ text: message, tone: "secondary" }),
      ui.textRow({
        name: `${name}-name`,
        label: "Name",
        value: this.#value,
        focus: true,
        disabled: this.#saving,
        ...(problem && this.#value !== value ? { error: problem } : {}),
        onChange: (text) => {
          this.#value = text;
          this.changed();
        },
        onSubmit: (text) => {
          this.#value = text;
          void this.#save();
        },
      }),
    );
  }
}

export const askName = (app: App, question: NameQuestion): void =>
  app.nav.present(new NameDialog(app, question));
