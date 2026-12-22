// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { isAbort } from "../../library/api.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { openPerson, showAddSource } from "../links.js";
import { MergeCandidates } from "./merge-candidates.js";
import { MergeRules } from "./merge-rules.js";
import { OwnerChooser, OwnerQuestion, ownerCard, peopleStats, type PeopleStats } from "./owner.js";
import { listEnd, listFailure, peopleSearch, personRow, type PersonSummary } from "./person-row.js";
import type { App } from "../../app/app.js";
import type { PagedSearch } from "./paged-search.js";

/** Everyone the sources mention, with a search field and the possible duplicates to review. */
export class PeopleScreen extends Screen {
  readonly #app: App;
  readonly #people: PagedSearch<PersonSummary>;
  readonly #owner: OwnerQuestion;
  #stats: PeopleStats | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#people = this.adopt(peopleSearch(app));
    this.#owner = this.adopt(new OwnerQuestion(app));
    this.own(app.library.subscribe(() => this.changed()));
  }

  /** A person's page or a review may have changed who is who. */
  override shown(): void {
    void this.#people.reload();
    void this.#readStats();
  }

  async #readStats(): Promise<void> {
    try {
      const stats = await this.#app.library.api.json("GET", "/people/stats", peopleStats);
      if (this.disposed) return;
      this.#stats = stats;
      this.changed();
      await this.#owner.load(stats);
    } catch (error) {
      // The list says for itself when the library cannot be read.
      if (!isAbort(error)) return;
    }
  }

  get #subtitle(): string | undefined {
    const total = this.#stats?.totalPeople ?? 0;
    if (total === 0) return undefined;
    return total === 1
      ? "1 person across your sources"
      : `${this.#app.formats.number(total)} people across your sources`;
  }

  #chooseOwner(): void {
    this.#app.nav.push(new OwnerChooser(this.#app, this.#owner, undefined, () => {}));
  }

  render(): UiNode {
    const app = this.#app;
    const list = this.#people;
    return ui.page(
      {
        title: "People",
        subtitle: this.#subtitle,
        onReachEnd: () => void list.more(),
        actions: ui.menuButton({
          name: "people-merges",
          title: "Merges",
          items: [
            { id: "candidates", title: "Review Possible Duplicates…", symbol: "people" },
            { id: "rules", title: "Merge Decisions…", symbol: "history" },
          ],
          onChoose: (choice) =>
            app.nav.push(choice === "rules" ? new MergeRules(app) : new MergeCandidates(app)),
        }),
      },
      ui.searchField({
        name: "people-search",
        value: list.query,
        placeholder: "Search people",
        focus: true,
        onChange: (value) => list.type(value),
        trailing:
          this.#owner.isDeferred &&
          ui.button({
            name: "people-choose-owner",
            title: "Who Are You?",
            onActivate: () => this.#chooseOwner(),
          }),
      }),
      list.query === "" && [
        ownerCard(this.#owner, {
          choose: () => this.#chooseOwner(),
          answer: (choice) =>
            app.run(this.#owner.answer(choice).then((id) => (id ? list.reload() : undefined))),
          open: (id) => openPerson(app, id),
        }),
        this.#duplicates(),
      ],
      this.#list(),
    );
  }

  #duplicates(): Children {
    const pending = this.#stats?.pendingMergeCandidates ?? 0;
    if (pending === 0) return null;
    return ui.statusCard({
      key: "duplicates",
      name: "people-duplicates",
      kind: "attention",
      title:
        pending === 1
          ? "1 possible duplicate"
          : `${this.#app.formats.number(pending)} possible duplicates`,
      message: "Some people may appear twice under different names or addresses.",
      actions: ui.button({
        name: "people-review-duplicates",
        title: "Review",
        onActivate: () => this.#app.nav.push(new MergeCandidates(this.#app)),
      }),
    });
  }

  #list(): Children {
    const app = this.#app;
    const list = this.#people;
    const failure = listFailure(list, "people");
    if (!list.items) return failure ?? ui.skeleton({ key: "loading", shape: "rows", count: 8 });
    if (list.items.length === 0) {
      if (list.query.trim()) {
        return ui.empty({
          key: "nobody",
          name: "people-nobody",
          title: `No one matches “${list.query.trim()}”`,
          message: "Try part of a name, an email address or a phone number.",
          symbol: "search",
        });
      }
      return ui.empty(
        {
          key: "empty",
          name: "people-empty",
          title: "No people yet",
          message:
            "People appear here as your sources are read: whoever writes to you, meets you or is mentioned.",
          symbol: "people",
        },
        app.library.sources?.length === 0 &&
          ui.button({
            name: "people-add-source",
            title: "Add a Source",
            style: "suggested",
            onActivate: () => showAddSource(app),
          }),
      );
    }
    return [
      failure,
      ui.group(
        { key: "people", name: "people-list" },
        list.items.map((person) =>
          personRow(app, person, `person-${person.id}`, () => openPerson(app, person.id)),
        ),
      ),
      listEnd(list, "people"),
    ];
  }
}
