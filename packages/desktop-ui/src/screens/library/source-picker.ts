// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { sourceIdentity } from "../../library/catalog.js";
import { ui, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";

/** The types of source the library has, by name. Undefined until they are known. */
export function sourceTypes(app: App): { type: string; name: string }[] | undefined {
  const types = app.library.sources && new Set(app.library.sources.map((source) => source.type));
  return (
    types &&
    [...types]
      .map((type) => ({ type, name: sourceIdentity(app, type).name }))
      .sort((left, right) => left.name.localeCompare(right.name))
  );
}

/** Chooses the sources a search looks in. Every choice applies at once. */
export class SourcePicker extends Screen {
  #query = "";

  constructor(
    private readonly app: App,
    private readonly selected: () => ReadonlySet<string>,
    private readonly toggle: (type: string) => void,
  ) {
    super();
    this.own(app.library.subscribe(() => this.changed()));
  }

  #matching(): { type: string; name: string }[] | undefined {
    const wanted = this.#query.trim().toLowerCase();
    return sourceTypes(this.app)?.filter(({ name }) => name.toLowerCase().includes(wanted));
  }

  #choose(type: string): void {
    this.toggle(type);
    this.changed();
  }

  render(): UiNode {
    const types = this.#matching();
    return ui.dialog(
      {
        name: "source-picker",
        title: "Search in",
        size: "small",
        onClose: () => this.app.nav.leave(this),
        actions: ui.button({
          name: "source-picker-done",
          title: "Done",
          style: "suggested",
          onActivate: () => this.app.nav.leave(this),
        }),
      },
      ui.searchField({
        name: "search-source-filter",
        value: this.#query,
        placeholder: "Find a source",
        focus: true,
        onChange: (value) => {
          this.#query = value;
          this.changed();
        },
        onSubmit: () => {
          const only = this.#matching();
          if (only?.length === 1) this.#choose(only[0]!.type);
        },
      }),
      !types && ui.skeleton({ shape: "rows", count: 5 }),
      types?.length === 0 && ui.text({ tone: "secondary", text: "No matching sources" }),
      types &&
        types.length > 0 &&
        ui.group(
          {},
          types.map(({ type, name }) =>
            ui.checkRow({
              name: `search-source-option-${type}`,
              title: name,
              icon: sourceIdentity(this.app, type).icon,
              value: this.selected().has(type),
              onChange: () => this.#choose(type),
            }),
          ),
        ),
    );
  }
}
