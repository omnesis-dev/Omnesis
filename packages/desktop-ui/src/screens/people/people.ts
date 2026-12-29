// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { OwnerQuestion } from "../../library/owner-question.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { openPerson, showAddSource } from "../links.js";
import { OwnerChooserScreen, ownerQuestionCard } from "../owner-question.js";
import { MergeCandidates } from "./merge-candidates.js";
import { MergeRules } from "./merge-rules.js";
import { listEnd, listFailure, peopleSearch, personRow, type PersonSummary } from "./person-row.js";
import type { App } from "../../app/app.js";
import type { PagedSearch } from "./paged-search.js";

const peopleStats = z.looseObject({
  totalPeople: z.number(),
  pendingMergeCandidates: z.number().nullish(),
});
type PeopleStats = z.infer<typeof peopleStats>;

/** Everyone the sources mention, with a search field and the possible duplicates to review. */
export class PeopleScreen extends Screen {
  readonly #app: App;
  readonly #people: PagedSearch<PersonSummary>;
  readonly #owner: OwnerQuestion;
  #stats: PeopleStats | undefined;
  #ownerSaved = false;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#people = this.adopt(peopleSearch(app));
    this.#owner = this.adopt(new OwnerQuestion(app));
    this.own(this.#owner.subscribe(() => this.#ownerChanged()));
    this.own(app.library.subscribe(() => this.changed()));
  }

  /** A person's page or a review may have changed who is who. */
  override shown(): void {
    void this.#people.reload();
    void this.#readStats();
    void this.#owner.load();
  }

  /** The owner's own row says "You" once they have answered. */
  #ownerChanged(): void {
    const saved = this.#owner.state.kind === "saved";
    if (saved && !this.#ownerSaved) void this.#people.reload();
    this.#ownerSaved = saved;
  }

  async #readStats(): Promise<void> {
    try {
      const stats = await this.#app.library.api.json("GET", "/people/stats", peopleStats);
      if (this.disposed) return;
      this.#stats = stats;
      this.changed();
    } catch {
      // The list says for itself when the library cannot be read.
    }
  }

  /** A library without people has nobody to choose, so the question waits for the first ones. */
  get #asksOwner(): boolean {
    const { state } = this.#owner;
    if (state.kind === "asking" && state.candidate === undefined)
      return (this.#stats?.totalPeople ?? 0) > 0;
    return state.kind === "asking" || state.kind === "saved";
  }

  get #subtitle(): string | undefined {
    const { items, query } = this.#people;
    // The list is newer than the count, and says so when there is nobody.
    if (items?.length === 0 && query === "") return undefined;
    const total = this.#stats?.totalPeople ?? 0;
    if (total === 0) return undefined;
    return total === 1
      ? "1 person across your sources"
      : `${this.#app.formats.number(total)} people across your sources`;
  }

  render(): UiNode {
    const app = this.#app;
    const list = this.#people;
    return ui.page(
      {
        title: "People",
        width: "wide",
        subtitle: this.#subtitle,
        onReachEnd: () => void list.more(),
      },
      ui.stack(
        { key: "find", direction: "horizontal", justify: "fill", align: "center" },
        ui.searchField({
          name: "people-search",
          value: list.query,
          placeholder: "Search people",
          compact: true,
          onChange: (value) => list.type(value),
        }),
        this.#asksOwner &&
          !this.#owner.showsCard &&
          ui.button({
            name: "people-choose-owner",
            title: "Who Are You?",
            onActivate: () => app.nav.push(new OwnerChooserScreen(app, this.#owner)),
          }),
        ui.menuButton({
          name: "people-merges",
          title: "Merges",
          items: [
            { id: "candidates", title: "Review Possible Duplicates…", symbol: "people" },
            { id: "rules", title: "Merge Decisions…", symbol: "history" },
          ],
          onChoose: (choice) =>
            app.nav.push(choice === "rules" ? new MergeRules(app) : new MergeCandidates(app)),
        }),
      ),
      list.query === "" && [
        this.#asksOwner && ownerQuestionCard(app, this.#owner),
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
        style: "suggested",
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
    // The owner comes first, except among the matches of a search.
    const own = list.query === "" ? list.items.filter(({ isSelf }) => isSelf) : [];
    const listed = [...own, ...list.items.filter((person) => !own.includes(person))];
    return [
      failure,
      ui.group(
        { key: "people", name: "people-list" },
        listed.map((person) =>
          personRow(app, person, `person-${person.id}`, () =>
            openPerson(app, person.id, person.canonicalName),
          ),
        ),
      ),
      listEnd(list, "people"),
    ];
  }
}
