// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { plainFailure } from "../../app/plain-failure.js";
import { isAbort } from "../../library/api.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { choosePerson, peopleSearch, type PersonSummary } from "./person-row.js";
import type { App } from "../../app/app.js";
import type { PagedSearch } from "./paged-search.js";

/** Picks who else a person is. The two become one after a confirmation. */
export class MergePicker extends Screen {
  readonly #app: App;
  readonly #people: PagedSearch<PersonSummary>;
  #merging = false;
  #failure: string | undefined;

  constructor(
    app: App,
    private readonly person: { readonly id: string; readonly name: string },
    /** Called with the other person once the merge is saved. */
    private readonly merged: (other: string) => void,
  ) {
    super();
    this.#app = app;
    this.#people = this.adopt(peopleSearch(app));
    this.own(app.library.subscribe(() => this.changed()));
    void this.#people.reload();
  }

  async #merge(other: PersonSummary): Promise<void> {
    if (this.#merging) return;
    const agreed = await this.#app.nav.confirm({
      name: "merge-confirm",
      title: `Merge ${other.canonicalName} into ${this.person.name}?`,
      message: "They become one person with every name, address and document of both.",
      action: "Merge",
    });
    if (!agreed || this.disposed || this.#merging) return;
    this.#merging = true;
    this.#failure = undefined;
    this.changed();
    try {
      await this.#app.library.api.send("POST", "/people/merge-candidates/merge-cluster", {
        body: { personIds: [this.person.id, other.id] },
      });
      if (this.disposed) return;
      this.#app.nav.leave(this);
      this.merged(other.id);
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#merging = false;
      this.#failure = plainFailure(error, "These two could not be merged. Try again.");
      this.changed();
    }
  }

  render(): UiNode {
    return ui.page(
      {
        title: `Merge ${this.person.name} with…`,
        subtitle: "Choose the same person under another name or address.",
        onReachEnd: () => void this.#people.more(),
      },
      ui.searchField({
        name: "merge-search",
        value: this.#people.query,
        placeholder: "Search people",
        focus: true,
        onChange: (value) => this.#people.type(value),
      }),
      this.#merging &&
        ui.statusCard({
          key: "merging",
          name: "merge-working",
          kind: "working",
          title: "Merging…",
        }),
      this.#failure &&
        ui.statusCard({
          key: "failed",
          name: "merge-failed",
          kind: "failed",
          title: this.#failure,
        }),
      choosePerson(this.#app, this.#people, {
        name: "merge-with",
        except: this.person.id,
        nobody: { title: "No one to merge with", message: "Try another name or address." },
        onChoose: (other) => this.#app.run(this.#merge(other)),
      }),
    );
  }
}
