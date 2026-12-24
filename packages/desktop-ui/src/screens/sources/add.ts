// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { alreadyAdded, choiceGroups, groupOf, matchesQuery, sourceChoices } from "./choices.js";
import { sourceIcon, sourceName } from "./identity.js";
import { SourceSetupScreen } from "./setup.js";
import type { App } from "../../app/app.js";
import type { SourceDescriptor } from "../../library/descriptors.js";

export const TILE_WIDTH = 140;

/** One kind of source, to connect it or one more account of it. */
export function choiceTile(app: App, { id: type }: SourceDescriptor, name: string): UiNode {
  const added = alreadyAdded(app.library.sources ?? [], type);
  const named = { type, accountId: "" };
  return ui.tile({
    key: type,
    name,
    title: sourceName(app, named),
    icon: sourceIcon(app, named),
    square: true,
    detail:
      added === 0
        ? undefined
        : added === 1
          ? "Added"
          : `${app.formats.number(added)} accounts added`,
    onActivate: () => app.nav.push(new SourceSetupScreen(app, type)),
  });
}

/** Shown while no computer has said yet what it can collect. */
export const findingSources = (name: string): UiNode =>
  ui.statusCard({
    name,
    kind: "working",
    title: "Finding available sources",
    message: "They appear here as soon as a computer that collects is on.",
  });

/** Every kind of source that the library's devices can collect. */
export class AddSourceScreen extends Screen {
  readonly #app: App;
  #query = "";

  constructor(app: App) {
    super();
    this.#app = app;
    void app.library.descriptors.refresh();
  }

  render(): UiNode {
    return ui.page(
      {
        name: "add-source-page",
        title: "Add a source",
        subtitle: "Choose what Omnesis should collect. Your originals stay where they are.",
        width: "wide",
      },
      ui.searchField({
        name: "add-source-search",
        value: this.#query,
        placeholder: "Search sources",
        focus: true,
        onChange: (query) => {
          this.#query = query;
          this.changed();
        },
      }),
      this.#content(),
    );
  }

  #content(): Children {
    const app = this.#app;
    const { items, waiting } = app.library.descriptors;
    if (items === undefined)
      return [findingSources("add-source-loading"), ui.skeleton({ shape: "tiles", count: 12 })];
    const query = this.#query.trim();
    const visible = sourceChoices(items).filter((choice) => matchesQuery(choice, query));
    if (visible.length === 0 && !waiting) {
      return [
        ui.empty({
          symbol: "search",
          title: `No source matches “${query}”`,
          message: "Try another name.",
        }),
        this.#more(),
      ];
    }
    return [
      waiting && findingSources("add-source-loading"),
      choiceGroups.map(([id, title]) => {
        const members = visible.filter((choice) => groupOf(choice) === id);
        return (
          members.length > 0 &&
          ui.group(
            { key: id, title },
            ui.grid(
              { minTileWidth: TILE_WIDTH },
              members.map((choice) => choiceTile(app, choice, `add-source-${choice.id}`)),
            ),
          )
        );
      }),
      this.#more(),
    ];
  }

  /** Some kinds live on systems this library has no device of. */
  #more(): UiNode {
    return ui.row({
      name: "add-source-devices",
      icon: { symbol: "devices" },
      title: "Looking for something else?",
      subtitle:
        "Some sources are only on a Mac, an iPhone or an Android phone. Connect one, and what it can collect appears here.",
      onActivate: () => this.#app.show("devices"),
    });
  }
}
