// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { plainFailure } from "../../app/plain-failure.js";
import { isAbort, pathPart } from "../../library/api.js";
import { sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { judgeNote, judgement } from "./judgement.js";
import { MergeRules } from "./merge-rules.js";
import { PagedSearch, parameters } from "./paged-search.js";
import {
  listEnd,
  listFailure,
  nextOf,
  oneOfEachType,
  pageInfo,
  sourceIcons,
} from "./person-row.js";
import type { App } from "../../app/app.js";

const GROUPS = 25;
const ALIASES = 4;

const mergePerson = z.looseObject({
  id: z.string(),
  canonicalName: z.string(),
  aliases: z.array(z.looseObject({ alias: z.string() })).nullish(),
  sourceIds: z.array(z.string()).nullish(),
});
type MergePerson = z.infer<typeof mergePerson>;

const suggestion = z.looseObject({
  id: z.string(),
  clusterId: z.string().nullish(),
  resolvedSideA: z.array(mergePerson).nullish(),
  resolvedSideB: z.array(mergePerson).nullish(),
  adjudicationVerdict: z.string().nullish(),
  adjudicationReason: z.string().nullish(),
  adjudicatedAt: z.string().nullish(),
  needsOperator: z.boolean().nullish(),
  judgement: judgement.nullish(),
});
type Suggestion = z.infer<typeof suggestion>;

const suggestions = z.object({
  items: z.array(suggestion),
  counts: z.looseObject({ pending: z.number(), denied: z.number() }).nullish(),
  pageInfo: pageInfo.nullish(),
});

/** People the library takes for one, from every suggestion that joins two of them. */
export interface Cluster {
  readonly id: string;
  readonly people: readonly MergePerson[];
  readonly suggestions: readonly Suggestion[];
}

export function clustersOf(items: readonly Suggestion[]): Cluster[] {
  const groups = new Map<string, Suggestion[]>();
  for (const item of items) {
    const key = item.clusterId ?? item.id;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups]
    .map(([id, members]) => {
      const people = members.flatMap((each) => [
        ...(each.resolvedSideA ?? []),
        ...(each.resolvedSideB ?? []),
      ]);
      return {
        id,
        suggestions: members,
        people: [...new Map(people.map((person) => [person.id, person])).values()],
      };
    })
    .filter(({ people }) => people.length >= 2);
}

/** A person's name for the group, when one of its members has more than an address. */
const clusterTitle = ({ people }: Cluster): string =>
  (
    people.find(({ canonicalName: name }) => name.includes(" ") && !name.includes("@")) ??
    people[0]!
  ).canonicalName;

/** The assistant's view, unless it only repeats what the judge decided. */
function assistantNote(item: Suggestion): { text: string; yourCall: boolean } | undefined {
  const { adjudicationVerdict: verdict, adjudicationReason: reason, judgement: judged } = item;
  if (!verdict || !reason) return undefined;
  const byJudge =
    judged?.enforced &&
    typeof judged.createdAt === "number" &&
    Date.parse(item.adjudicatedAt ?? "") <= judged.createdAt;
  if (byJudge) return undefined;
  // A suggestion still waiting after a "merge" verdict was held back by a safeguard.
  const view = verdict === "merge" ? "same person, but held back for you" : verdict;
  return { text: `Assistant: ${view}. ${reason}`, yourCall: item.needsOperator === true };
}

/** People who may be the same, to merge or to keep apart. */
export class MergeCandidates extends Screen {
  readonly #app: App;
  readonly #clusters: PagedSearch<Cluster>;
  /** The people left out of the merge of each group. Everyone starts in. */
  readonly #left = new Map<string, Set<string>>();
  readonly #deciding = new Map<string, "same" | "different">();
  readonly #failures = new Map<string, string>();
  #counts: { pending: number; denied: number } | undefined;
  #notice: string | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#clusters = this.adopt(
      new PagedSearch(
        async ({ query, filter, cursor, signal }) => {
          const path = `/people/merge-candidates${parameters({
            status: filter,
            clusterLimit: GROUPS,
            q: query,
            cursor,
          })}`;
          const answer = await app.library.api.json("GET", path, suggestions, { signal });
          this.#counts = answer.counts ?? this.#counts;
          return { items: clustersOf(answer.items), next: nextOf(answer.pageInfo) };
        },
        "Possible duplicates could not be loaded.",
        "pending",
      ),
    );
    this.own(app.library.subscribe(() => this.changed()));
  }

  override shown(): void {
    void this.#clusters.reload();
  }

  #included({ id, people }: Cluster): string[] {
    const left = this.#left.get(id);
    return people.map((person) => person.id).filter((person) => !left?.has(person));
  }

  #tick(cluster: Cluster, person: string, included: boolean): void {
    const left = new Set(this.#left.get(cluster.id));
    if (included) left.delete(person);
    else left.add(person);
    this.#left.set(cluster.id, left);
    this.changed();
  }

  async #decide(cluster: Cluster, choice: "same" | "different"): Promise<void> {
    if (this.#deciding.has(cluster.id)) return;
    const personIds = this.#included(cluster);
    const { api } = this.#app.library;
    this.#deciding.set(cluster.id, choice);
    this.#failures.delete(cluster.id);
    this.#notice = undefined;
    this.changed();
    try {
      if (choice === "same") {
        await api.send("POST", "/people/merge-candidates/merge-cluster", { body: { personIds } });
      } else {
        for (const { id } of cluster.suggestions) {
          await api.send("POST", `/people/merge-candidates/${pathPart(id)}/deny`);
        }
      }
      if (this.disposed) return;
      this.#notice =
        choice === "same"
          ? `Merged ${this.#app.formats.number(personIds.length)} people. It shows everywhere within a few seconds.`
          : `Dismissed. These ${this.#app.formats.number(cluster.people.length)} won’t be suggested as one person again.`;
      if (this.#counts) {
        const { pending, denied } = this.#counts;
        const decided = cluster.suggestions.length;
        this.#counts = {
          pending: Math.max(0, pending - decided),
          denied: choice === "same" ? denied : denied + decided,
        };
      }
      this.#clusters.remove(cluster.id);
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#failures.set(
        cluster.id,
        plainFailure(error, "That choice could not be saved. Try again."),
      );
    } finally {
      this.#deciding.delete(cluster.id);
      if (!this.disposed) this.changed();
    }
  }

  render(): UiNode {
    const app = this.#app;
    const list = this.#clusters;
    const counts = this.#counts;
    const number = (value: number): string => app.formats.number(value);
    return ui.page(
      {
        title: "Possible duplicates",
        subtitle: counts
          ? `${number(counts.pending)} to review · ${number(counts.denied)} marked not the same`
          : "Omnesis thinks these may be the same person. Your answer teaches it.",
        onReachEnd: () => void list.more(),
        actions: ui.button({
          name: "merge-candidates-rules",
          title: "Merge Decisions…",
          onActivate: () => app.nav.push(new MergeRules(app)),
        }),
      },
      ui.searchField({
        name: "merge-candidates-search",
        value: list.query,
        placeholder: "Search names or addresses",
        onChange: (value) => list.type(value),
      }),
      ui.tabs({
        name: "merge-candidates-status",
        style: "segments",
        selected: list.filter,
        items: [
          { id: "pending", title: "To Review" },
          { id: "denied", title: "Not the Same" },
        ],
        onSelect: (status) => {
          this.#notice = undefined;
          list.choose(status);
        },
      }),
      this.#notice &&
        ui.statusCard({
          key: "notice",
          name: "merge-candidates-notice",
          kind: "ready",
          title: this.#notice,
          onClose: () => {
            this.#notice = undefined;
            this.changed();
          },
        }),
      this.#content(),
    );
  }

  #content(): Children {
    const list = this.#clusters;
    const failure = listFailure(list, "merge-candidates");
    if (!list.items) {
      return (
        failure ??
        ui.skeleton({ key: "loading", name: "merge-clusters-loading", shape: "rows", count: 6 })
      );
    }
    if (list.items.length === 0 && !list.hasMore) return failure ?? this.#nothing();
    return [
      failure,
      list.items.map((cluster) => this.#cluster(cluster)),
      listEnd(list, "merge-candidates"),
    ];
  }

  #nothing(): UiNode {
    const query = this.#clusters.query.trim();
    const [title, message, symbol] = query
      ? ([
          `No group matches “${query}”`,
          "Try part of a name, an email address or a phone number.",
          "search",
        ] as const)
      : this.#clusters.filter === "denied"
        ? ([
            "Nothing dismissed yet",
            "Groups you mark as not the same are listed here and never suggested again.",
            "people",
          ] as const)
        : (["Nothing to review", "Everyone appears once.", "check"] as const);
    return ui.empty({ key: "nothing", name: "merge-candidates-nothing", title, message, symbol });
  }

  #cluster(cluster: Cluster): UiNode {
    const app = this.#app;
    const { formats } = app;
    const { id, people } = cluster;
    const pending = this.#clusters.filter === "pending";
    const included = this.#included(cluster);
    const all = included.length === people.length;
    const deciding = this.#deciding.get(id);
    const failure = this.#failures.get(id);
    return ui.group(
      {
        name: `merge-candidate-${id}`,
        title: clusterTitle(cluster),
        description: pending
          ? `${formats.number(included.length)} of ${formats.number(people.length)} ticked`
          : `${formats.number(people.length)} people`,
        busy: deciding !== undefined,
        actions: pending && [
          ui.button({
            name: `merge-candidate-all-${id}`,
            title: all ? "Untick All" : "Tick All",
            style: "link",
            disabled: deciding !== undefined,
            onActivate: () => {
              this.#left.set(id, new Set(all ? people.map((person) => person.id) : []));
              this.changed();
            },
          }),
          ui.button({
            name: `merge-candidate-dismiss-${id}`,
            title: "Not the Same",
            tooltip: "These won’t be suggested as one person again.",
            busy: deciding === "different",
            disabled: deciding === "same",
            onActivate: () => app.run(this.#decide(cluster, "different")),
          }),
          ui.button({
            name: `merge-candidate-merge-${id}`,
            title: all ? "Same Person" : `Merge ${included.length}`,
            busy: deciding === "same",
            disabled: included.length < 2 || deciding === "different",
            onActivate: () => app.run(this.#decide(cluster, "same")),
          }),
        ],
      },
      failure &&
        ui.statusCard({
          key: "failed",
          name: `merge-candidate-failed-${id}`,
          kind: "failed",
          title: failure,
        }),
      people.map((person) => this.#member(cluster, person, included.includes(person.id))),
      cluster.suggestions.map((item) => this.#notes(item)),
    );
  }

  #member(cluster: Cluster, person: MergePerson, included: boolean): UiNode {
    const app = this.#app;
    const aliases = (person.aliases ?? [])
      .map(({ alias }) => alias)
      .filter((alias) => alias !== person.canonicalName)
      .slice(0, ALIASES)
      .join(", ");
    const title = person.canonicalName || "Unnamed person";
    const icon = { symbol: "person" } as const;
    if (this.#clusters.filter !== "pending") {
      return ui.row({
        key: person.id,
        title,
        subtitle: aliases || undefined,
        icon,
        trailing: sourceIcons(app, person.sourceIds),
      });
    }
    const sources = oneOfEachType(person.sourceIds ?? []).map((id) => sourceIdentity(app, id).name);
    return ui.checkRow({
      name: `merge-candidate-include-${cluster.id}-${person.id}`,
      title,
      subtitle: [aliases, sources.join(", ")].filter(Boolean).join(" · "),
      icon,
      value: included,
      disabled: this.#deciding.has(cluster.id),
      onChange: (value) => this.#tick(cluster, person.id, value),
    });
  }

  #notes(item: Suggestion): Children {
    const assistant = assistantNote(item);
    return [
      assistant &&
        ui.row({
          key: `assistant-${item.id}`,
          title: assistant.text,
          icon: { symbol: "sparkle" },
          badge: assistant.yourCall ? "Your call" : undefined,
        }),
      item.judgement &&
        ui.row({
          key: `judge-${item.id}`,
          title: judgeNote(this.#app.formats, item.judgement),
          icon: { symbol: "info" },
        }),
    ];
  }
}
