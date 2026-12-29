// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { CollectingScreen } from "../devices/collecting.js";
import { collectorRefused } from "../devices/kinds.js";
import { policyOf } from "./actions.js";
import {
  addedOf,
  choiceGroups,
  groupOf,
  matchesQuery,
  nextSetup,
  nextSetupTitles,
  sourceChoices,
} from "./choices.js";
import { shownStatus, sourceStatus } from "./health.js";
import { accountLabel, sourceIcon, sourceName } from "./identity.js";
import { collectedBy } from "./problems.js";
import { SourceSetupScreen } from "./setup.js";
import { SourceScreen } from "./source.js";
import type { App } from "../../app/app.js";
import type { SourceDescriptor } from "../../library/descriptors.js";
import type { SourceRow } from "../../library/library.js";

export const TILE_WIDTH = 140;

/** How much of one kind there is, or nothing when there is none. */
function addedLabel(app: App, added: readonly SourceRow[]): string {
  if (added.length === 0) return "Add";
  if (added.every(({ enabled }) => !enabled)) return "Paused";
  return added.length === 1 ? "Added" : `${app.formats.number(added.length)} accounts added`;
}

/** One kind of source: to connect it, or to open what there is of it. */
export function choiceTile(
  app: App,
  { id: type, provider }: SourceDescriptor,
  name: string,
  /** One of the few to start with, which says whose it is instead of whether it is there. */
  first = false,
  /** The page the choice is made on, when it is done with once the source is connected. */
  catalogue?: Screen,
): UiNode {
  const added = addedOf(app.library.sources ?? [], type);
  const named = { type, accountId: "" };
  return ui.tile({
    key: type,
    name,
    title: sourceName(app, named),
    icon: sourceIcon(app, named),
    ...(first
      ? { detail: provider?.name === sourceName(app, named) ? undefined : provider?.name }
      : { square: true, detail: addedLabel(app, added) }),
    onActivate: () =>
      app.nav.push(
        added.length === 0
          ? new SourceSetupScreen(app, type, undefined, catalogue)
          : added.length === 1
            ? new SourceScreen(app, added[0]!.id)
            : new AddedSourcesScreen(app, type),
      ),
  });
}

/** The sources of one kind that has several, each opening its page. */
class AddedSourcesScreen extends Screen {
  readonly #app: App;
  readonly #type: string;

  constructor(app: App, type: string) {
    super();
    this.#app = app;
    this.#type = type;
  }

  render(): UiNode {
    const app = this.#app;
    const named = { type: this.#type, accountId: "" };
    const next = nextSetup(app, this.#type);
    return ui.page(
      {
        name: "added-sources",
        title: sourceName(app, named),
        icon: sourceIcon(app, named),
        width: "reading",
      },
      ui.group(
        { title: "Accounts" },
        addedOf(app.library.sources ?? [], this.#type).map((source) => this.#row(source)),
      ),
      next &&
        ui.stack(
          { direction: "horizontal", justify: "start" },
          ui.button({
            name: "added-sources-another",
            symbol: "add",
            title: nextSetupTitles[next],
            onActivate: () => app.nav.push(new SourceSetupScreen(app, this.#type)),
          }),
        ),
    );
  }

  #row(source: SourceRow): UiNode {
    const app = this.#app;
    const { members, historical } = policyOf(app, source);
    const name = sourceName(app, source);
    // An account may have a name of its own, such as the bank behind a connection.
    const named = name !== sourceName(app, { type: source.type, accountId: "" });
    return ui.row({
      key: source.id,
      name: `added-source-${source.id}`,
      icon: sourceIcon(app, source),
      title: named ? name : (accountLabel(app, source) ?? name),
      subtitle: collectedBy(app, source, members),
      status: shownStatus(sourceStatus(app, source, historical, app.library.health.get(source.id))),
      onActivate: () => app.nav.push(new SourceScreen(app, source.id)),
    });
  }
}

/** Shown while no computer has said yet what it can collect. */
export const findingSources = (app: App, name: string): UiNode =>
  collectorRefused(app)
    ? ui.statusCard({
        name: `${name}-refused`,
        kind: "attention",
        title: `${app.words.ThisComputer} needs to reconnect`,
        message: "Your library no longer accepts what it collects, so its sources can’t be added.",
        actions: ui.button({
          name: `${name}-reconnect`,
          title: "Reconnect…",
          style: "suggested",
          onActivate: () => app.nav.push(new CollectingScreen(app)),
        }),
      })
    : ui.statusCard({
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
      return [
        findingSources(app, "add-source-loading"),
        ui.skeleton({ shape: "tiles", count: 12 }),
      ];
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
      waiting && findingSources(app, "add-source-loading"),
      choiceGroups.map(([id, title]) => {
        const members = visible.filter((choice) => groupOf(choice) === id);
        return (
          members.length > 0 &&
          ui.group(
            { key: id, title },
            ui.grid(
              { minTileWidth: TILE_WIDTH },
              members.map((choice) =>
                choiceTile(app, choice, `add-source-${choice.id}`, false, this),
              ),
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
