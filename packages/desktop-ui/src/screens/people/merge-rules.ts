// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { plainFailure } from "../../app/plain-failure.js";
import { isAbort, pathPart } from "../../library/api.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { failureCard } from "../library/failure-card.js";
import { avatar } from "./avatar.js";
import { technicalDetails, judgement } from "./judgement.js";
import { PagedSearch, parameters } from "./paged-search.js";
import { listEnd, listFailure, nextOf, pageInfo, sourceIcons, timeAgo } from "./person-row.js";
import type { App } from "../../app/app.js";

const PAGE = 25;

const mergedIdentity = z.looseObject({
  ruleId: z.string(),
  groupId: z.string().nullish(),
  alias: z.string(),
  name: z.string().nullish(),
  sourceIds: z.array(z.string()).nullish(),
  reason: z.string().nullish(),
  judgement: judgement.nullish(),
});
const mergedPerson = z.looseObject({
  key: z.string(),
  name: z.string(),
  canonicalEmail: z.string().nullish(),
  latest: z.string().nullish(),
  sources: z.array(mergedIdentity),
});
const mergedPeople = z.object({ items: z.array(mergedPerson), pageInfo: pageInfo.nullish() });
type MergedPerson = z.infer<typeof mergedPerson> & { readonly id: string };

/** What to delete to undo these merges: one made as a whole goes at once, any other by itself. */
export function undoPaths(merged: readonly Pick<MergedPerson, "sources">[]): string[] {
  const paths = merged.flatMap(({ sources }) =>
    sources.map(({ ruleId, groupId }) =>
      groupId
        ? `/people/merge-rules/group/${pathPart(groupId)}`
        : `/people/merge-rules/${pathPart(ruleId)}`,
    ),
  );
  return [...new Set(paths)];
}

/** Everyone made of several identities, who decided it, and a way to undo it. */
export class MergeRules extends Screen {
  readonly #app: App;
  readonly #merged: PagedSearch<MergedPerson>;
  readonly #open = new Set<string>();
  readonly #technical = new Set<string>();
  readonly #selected = new Set<string>();
  #undoing = false;
  #failure: string | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#merged = this.adopt(
      new PagedSearch(
        async ({ query, filter, cursor, signal }) => {
          const kind = filter === "all" ? undefined : filter;
          const path = `/people/merge-rule-groups${parameters({ limit: PAGE, kind, q: query, cursor })}`;
          const answer = await app.library.api.json("GET", path, mergedPeople, { signal });
          return {
            items: answer.items.map((item) => ({ ...item, id: item.key })),
            next: nextOf(answer.pageInfo),
          };
        },
        "Merge decisions could not be loaded.",
        "all",
      ),
    );
    this.own(app.library.subscribe(() => this.changed()));
    void this.#merged.reload();
  }

  /** The chosen merges that are still in the list. */
  get #chosen(): MergedPerson[] {
    return (this.#merged.items ?? []).filter(({ id }) => this.#selected.has(id));
  }

  async #undo(merged: readonly MergedPerson[]): Promise<void> {
    if (merged.length === 0 || this.#undoing) return;
    const agreed = await this.#app.nav.confirm({
      name: "merge-rules-confirm",
      title: merged.length === 1 ? "Undo this merge?" : `Undo ${merged.length} merges?`,
      message: "The identities become separate people again within a few seconds.",
      action: "Undo",
      destructive: true,
    });
    if (!agreed || this.disposed) return;
    this.#undoing = true;
    this.#failure = undefined;
    this.changed();
    try {
      for (const path of undoPaths(merged)) await this.#app.library.api.send("DELETE", path);
      if (this.disposed) return;
      this.#selected.clear();
      this.#app.run(
        this.#app.call("toast", {
          text: merged.length === 1 ? "Merge undone" : `${merged.length} merges undone`,
        }),
      );
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#failure = plainFailure(error, "The merge could not be undone. Try again.");
    } finally {
      this.#undoing = false;
    }
    this.changed();
    // Some of several may be undone even when another failed.
    await this.#merged.reload();
  }

  render(): UiNode {
    const list = this.#merged;
    const chosen = this.#chosen;
    return ui.page(
      {
        title: "Merge decisions",
        subtitle: "People made of several identities, and who decided each merge.",
        onReachEnd: () => void list.more(),
      },
      ui.stack(
        {
          key: "find",
          direction: "horizontal",
          // Only the command for what is chosen stands at the end of the line.
          justify: chosen.length > 0 ? "fill" : "start",
          align: "center",
          wrap: true,
        },
        ui.searchField({
          name: "merge-rules-search",
          value: list.query,
          placeholder: "Search names or addresses",
          compact: true,
          onChange: (value) => list.type(value),
        }),
        ui.tabs({
          name: "merge-rules-kind",
          style: "segments",
          selected: list.filter,
          items: [
            { id: "all", title: "All" },
            { id: "user", title: "By You" },
            { id: "system", title: "By Omnesis" },
          ],
          onSelect: (kind) => list.choose(kind),
        }),
        chosen.length > 0 &&
          ui.button({
            name: "merge-rules-undo-selected",
            title: `Undo ${chosen.length} Selected…`,
            busy: this.#undoing,
            onActivate: () => this.#app.run(this.#undo(chosen)),
          }),
      ),
      this.#failure && failureCard("merge-rules-undo-failed", this.#failure),
      this.#undoing &&
        ui.statusCard({
          key: "undoing",
          name: "merge-rules-undoing",
          kind: "working",
          title: "Undoing…",
        }),
      this.#content(),
    );
  }

  #content(): Children {
    const list = this.#merged;
    const failure = listFailure(list, "merge-rules");
    if (!list.items) {
      return (
        failure ??
        ui.skeleton({ key: "loading", name: "merge-cards-loading", shape: "rows", count: 5 })
      );
    }
    if (list.items.length === 0) {
      const query = list.query.trim();
      return (
        failure ??
        ui.empty({
          key: "nothing",
          name: "merge-rules-nothing",
          title: query ? `No merge matches “${query}”` : "No merges yet",
          message: "Merges you or Omnesis make are listed here, each with an undo.",
          symbol: "people",
        })
      );
    }
    return [
      failure,
      list.items.map((merged) => ui.group({ key: merged.id }, this.#card(merged))),
      listEnd(list, "merge-rules"),
    ];
  }

  #card(merged: MergedPerson): UiNode {
    const { id, sources, name } = merged;
    const { formats } = this.#app;
    const when = timeAgo(this.#app, merged.latest);
    const expanded = this.#open.has(id);
    return ui.expander(
      {
        name: `merge-rule-expand-${id}`,
        title: name,
        subtitle: [
          merged.canonicalEmail !== name && merged.canonicalEmail,
          sources.length === 1 ? "1 merge" : `${formats.number(sources.length)} merges`,
          when,
        ]
          .filter(Boolean)
          .join(" · "),
        icon: avatar(name),
        expanded,
        onToggle: (open) => {
          if (open) this.#open.add(id);
          else this.#open.delete(id);
          this.changed();
        },
        checked: this.#selected.has(id),
        onCheck: (checked) => {
          if (checked) this.#selected.add(id);
          else this.#selected.delete(id);
          this.changed();
        },
        trailing: ui.button({
          name: `merge-rule-undo-${id}`,
          title: "Undo Merge",
          disabled: this.#undoing,
          onActivate: () => this.#app.run(this.#undo([merged])),
        }),
      },
      expanded &&
        sources.map((source) => {
          const { ruleId, judgement: check } = source;
          const why = check ? "Omnesis merged them. You can undo it." : source.reason;
          return [
            ui.row({
              key: source.ruleId,
              title: source.alias,
              subtitle: [source.name !== source.alias && source.name, why]
                .filter(Boolean)
                .join(" · "),
              maxLines: 3,
              trailing: sourceIcons(this.#app, source.sourceIds),
            }),
            check &&
              technicalDetails(formats, check, {
                name: `merge-rule-technical-${ruleId}`,
                expanded: this.#technical.has(ruleId),
                onToggle: (open) => {
                  if (open) this.#technical.add(ruleId);
                  else this.#technical.delete(ruleId);
                  this.changed();
                },
              }),
          ];
        }),
    );
  }
}
