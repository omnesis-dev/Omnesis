// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { plainFailure } from "../../app/plain-failure.js";
import { isAbort, pathPart } from "../../library/api.js";
import { sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { failureLine } from "../library/failure-line.js";
import { avatar } from "./avatar.js";
import {
  judgement,
  stanceOf,
  startsTicked,
  STANCE_SENTENCES,
  technicalDetails,
} from "./judgement.js";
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
  status: z.string().nullish(),
  resolvedSideA: z.array(mergePerson).nullish(),
  resolvedSideB: z.array(mergePerson).nullish(),
  adjudicationVerdict: z.string().nullish(),
  adjudicationReason: z.string().nullish(),
  adjudicatedAt: z.string().nullish(),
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

/** Why the assistant thinks so, unless its reason is the automatic check's own, in scores. */
function assistantReason(item: Suggestion): string | undefined {
  const { adjudicationReason: reason, judgement: check } = item;
  const byCheck =
    check?.enforced &&
    typeof check.createdAt === "number" &&
    Date.parse(item.adjudicatedAt ?? "") <= check.createdAt;
  return byCheck ? undefined : (reason ?? undefined);
}

/** People who may be the same, to merge or to keep apart. */
export class MergeCandidates extends Screen {
  readonly #app: App;
  readonly #clusters: PagedSearch<Cluster>;
  /** The ticks and unticks made here, by group and person. The rest follow what Omnesis thinks. */
  readonly #chosen = new Map<string, ReadonlyMap<string, boolean>>();
  readonly #technical = new Set<string>();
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

  #included({ id, people, suggestions: pairs }: Cluster): string[] {
    const chosen = this.#chosen.get(id);
    const ticked = startsTicked(pairs);
    return people.map((person) => person.id).filter((person) => chosen?.get(person) ?? ticked);
  }

  #tick(cluster: Cluster, people: readonly string[], included: boolean): void {
    const chosen = new Map(this.#chosen.get(cluster.id));
    for (const person of people) chosen.set(person, included);
    this.#chosen.set(cluster.id, chosen);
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
      this.#chosen.delete(cluster.id);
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
      },
      ui.stack(
        { key: "find", direction: "horizontal", justify: "fill", align: "center" },
        ui.searchField({
          name: "merge-candidates-search",
          value: list.query,
          placeholder: "Search names or addresses",
          compact: true,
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
        ui.button({
          name: "merge-candidates-rules",
          title: "Merge Decisions…",
          onActivate: () => app.nav.push(new MergeRules(app)),
        }),
      ),
      list.filter === "pending" &&
        ui.text({
          key: "hint",
          tone: "secondary",
          text: "Tick the people who are the same person and untick anyone who isn’t, then merge them.",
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
    return ui.card(
      { key: id, name: `merge-candidate-${id}`, padded: true },
      ui.stack(
        { key: "head", direction: "horizontal", justify: "fill", align: "center" },
        ui.stack(
          { gap: "none" },
          ui.text({
            name: `merge-candidate-title-${id}`,
            style: "heading",
            text: clusterTitle(cluster),
          }),
          ui.text({
            name: `merge-candidate-count-${id}`,
            style: "caption",
            tone: "secondary",
            text: pending
              ? `${formats.number(included.length)} of ${formats.number(people.length)} ticked`
              : `${formats.number(people.length)} people`,
          }),
        ),
        pending &&
          ui.button({
            name: `merge-candidate-all-${id}`,
            title: all ? "Untick All" : "Tick All",
            style: "link",
            disabled: deciding !== undefined,
            onActivate: () =>
              this.#tick(
                cluster,
                people.map((person) => person.id),
                !all,
              ),
          }),
      ),
      ui.group(
        { key: "people" },
        people.map((person) => this.#member(cluster, person, included.includes(person.id))),
      ),
      cluster.suggestions.map((item) => this.#opinion(cluster, item)),
      failure && failureLine(`merge-candidate-failed-${id}`, failure),
      pending &&
        ui.stack(
          { key: "answers", direction: "horizontal", gap: "normal", justify: "end" },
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
            style: "suggested",
            title: all ? "Same Person" : included.length < 2 ? "Merge" : `Merge ${included.length}`,
            busy: deciding === "same",
            disabled: included.length < 2 || deciding === "different",
            onActivate: () => app.run(this.#decide(cluster, "same")),
          }),
        ),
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
    const icon = avatar(title);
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
      plain: true,
      title,
      subtitle: [aliases, sources.join(", ")].filter(Boolean).join(" · "),
      icon,
      value: included,
      disabled: this.#deciding.has(cluster.id),
      onChange: (value) => this.#tick(cluster, [person.id], value),
    });
  }

  #opinion({ suggestions: pairs }: Cluster, item: Suggestion): Children {
    const stance = stanceOf(item);
    if (!stance) return null;
    const { id, judgement: check } = item;
    const names = [item.resolvedSideA?.[0], item.resolvedSideB?.[0]].map(
      (person) => person?.canonicalName || "Unnamed person",
    );
    const reason = [pairs.length > 1 && names.join(" and "), assistantReason(item)]
      .filter(Boolean)
      .join(" · ");
    return ui.stack(
      { key: `opinion-${id}`, gap: "tight" },
      ui.stack(
        { direction: "horizontal", gap: "tight", align: "start" },
        ui.icon({ icon: { symbol: "sparkle", tint: "accent" }, size: 18 }),
        ui.stack(
          { gap: "none" },
          ui.text({
            name: `merge-candidate-opinion-${id}`,
            spans: [{ text: STANCE_SENTENCES[stance], bold: true }],
          }),
          reason !== "" &&
            ui.text({ name: `merge-candidate-reason-${id}`, tone: "secondary", text: reason }),
        ),
      ),
      check &&
        ui.group(
          { key: "technical" },
          technicalDetails(this.#app.formats, check, {
            name: `merge-candidate-technical-${id}`,
            expanded: this.#technical.has(id),
            onToggle: (open) => {
              if (open) this.#technical.add(id);
              else this.#technical.delete(id);
              this.changed();
            },
          }),
        ),
    );
  }
}
