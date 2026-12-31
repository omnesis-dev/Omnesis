// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { friendlyDate } from "../../app/friendly-date.js";
import { Screen } from "../../app/navigator.js";
import { isRefusal, plainFailure } from "../../app/plain-failure.js";
import { isAbort } from "../../library/api.js";
import { sourceIdentity, sourceTypeOf } from "../../library/catalog.js";
import { OwnerQuestion } from "../../library/owner-question.js";
import { RowPictures } from "../../library/pictures.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { DeveloperNote } from "../developer-note.js";
import { compareRoles, roleLabel, typeLabel } from "../library/document-facts.js";
import { annotationDetail } from "../library/document-inspector.js";
import { failureCard, unavailableCard } from "../library/failure-card.js";
import { openDocument, openPerson } from "../links.js";
import { OwnerChooserScreen } from "../owner-question.js";
import { itemTitle } from "../library/item-title.js";
import { avatar } from "./avatar.js";
import { MergePicker } from "./merge-picker.js";
import {
  personAnnotations,
  personDocuments,
  personRules,
  readPerson,
  removeRule,
  type Alias,
  type MergeRule,
  type PersonDocument,
  type PersonRecord,
} from "./person-content.js";
import { listEnd, listFailure, oneOfEachType, sourceIcons, timeAgo } from "./person-row.js";
import type { App } from "../../app/app.js";
import type { Chip, Span, SymbolName } from "../../protocol/shapes.js";
import type { Annotation } from "../library/document-content.js";
import type { PagedSearch } from "./paged-search.js";

const GONE =
  "This person is no longer in your library. They may have been removed or merged. Look for them again in People.";
const ALIASES = 16;
const AVATAR = 56;
const OTHERS = 3;
const POLL_MS = 1000;
const MERGE_POLLS = 15;
const SPLIT_POLLS = 8;

const status = z.looseObject({ developer: z.boolean().nullish() });

const aliasKinds: Readonly<Record<string, { rank: number; label: string; symbol: SymbolName }>> = {
  email: { rank: 0, label: "Email address", symbol: "mail" },
  phone: { rank: 1, label: "Phone number", symbol: "phone" },
  name: { rank: 2, label: "Name", symbol: "person" },
};

/** An identifier of any other kind is named by it, as "Slack user" for "slack_user". */
const aliasKind = (type: string): { rank: number; label: string; symbol: SymbolName } => {
  const words = type.replace(/[_-]/g, " ");
  return (
    aliasKinds[type] ?? {
      rank: 3,
      label: words.slice(0, 1).toUpperCase() + words.slice(1),
      symbol: "tag",
    }
  );
};

/** Every address, number and name once, the kinds people recognise first. */
function distinctAliases(aliases: readonly Alias[]): Alias[] {
  const known = new Map<string, Alias>();
  for (const alias of aliases) {
    const key = `${alias.aliasType}:${alias.alias}`;
    if (alias.alias && !known.has(key)) known.set(key, alias);
  }
  return [...known.values()].sort(
    (left, right) =>
      aliasKind(left.aliasType).rank - aliasKind(right.aliasType).rank ||
      left.alias.localeCompare(right.alias),
  );
}

const origins: Readonly<Record<string, string>> = {
  extracted: "Found in your documents",
  device: "Named by one of your devices",
  config: "Chosen in your settings",
};

/** Omnesis's own merges are vetoed; the owner's are removed. */
const undoWord = (rule: MergeRule): string => (rule.kind === "system" ? "Veto" : "Remove");

const membership = (person: PersonRecord): string =>
  JSON.stringify([person.mergedInto, (person.mergedFrom ?? []).map(({ id }) => id).sort()]);

/** One person: who they are in every source, what made them one, and their documents. */
export class PersonScreen extends Screen {
  readonly #app: App;
  readonly #id: string;
  readonly #annotations: PagedSearch<Annotation>;
  readonly #rules: PagedSearch<MergeRule>;
  readonly #pictures: RowPictures;
  readonly #documents: PagedSearch<PersonDocument>;
  readonly #owner: OwnerQuestion;
  readonly #removing = new Set<string>();
  readonly #ruleFailures = new Map<string, string>();
  #person: PersonRecord | undefined;
  #failure: string | undefined;
  /** The library has no such person, which asking again would not change. */
  #gone = false;
  #developer = false;
  #allAliases = false;
  #source: string | undefined;
  #role: string | undefined;
  /** What the library is still working through, such as "Applying the merge…". */
  #applying: string | undefined;
  #notice: string | undefined;

  constructor(
    app: App,
    id: string,
    /** What the page it was opened from calls them. */
    private readonly known?: string,
  ) {
    super();
    this.#app = app;
    this.#id = id;
    this.#annotations = this.adopt(personAnnotations(app, id));
    this.#rules = this.adopt(personRules(app, id));
    this.#pictures = this.adopt(new RowPictures(app));
    this.#documents = this.adopt(personDocuments(app, id, this.#pictures));
    this.#owner = this.adopt(new OwnerQuestion(app));
    this.own(app.library.subscribe(() => this.changed()));
    void this.#load();
    void this.#readDeveloper();
  }

  async #load(): Promise<void> {
    // Each part shows as soon as it is there.
    void this.#annotations.reload();
    void this.#rules.reload();
    void this.#documents.reload();
    try {
      const person = await readPerson(this.#app, this.#id);
      if (this.disposed) return;
      this.#person = person;
      this.#failure = undefined;
      this.#gone = false;
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#gone = isRefusal(error, 404);
      this.#failure = plainFailure(error, "This person could not be loaded.");
    }
    this.changed();
  }

  async #readDeveloper(): Promise<void> {
    try {
      const { developer } = await this.#app.library.api.json("GET", "/status", status);
      if (this.disposed) return;
      this.#developer = developer === true;
      this.changed();
    } catch {
      // Only a developer's library offers more here.
    }
  }

  /** Asks each second whether a saved change shows on this person yet. */
  async #until(done: (person: PersonRecord) => boolean, attempts: number): Promise<boolean> {
    for (let attempt = 0; attempt < attempts; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (this.disposed) return false;
      const person = await readPerson(this.#app, this.#id).catch(() => undefined);
      if (this.disposed) return false;
      if (person && done(person)) return true;
    }
    return false;
  }

  async #mergeSaved(other: string): Promise<void> {
    this.#applying = "Applying the merge…";
    this.#notice = undefined;
    this.changed();
    const landed = await this.#until(
      ({ mergedInto, mergedFrom }) =>
        Boolean(mergedInto) || (mergedFrom ?? []).some(({ id }) => id === other),
      MERGE_POLLS,
    );
    if (this.disposed) return;
    this.#applying = undefined;
    this.#notice = landed
      ? undefined
      : "The merge is saved but hasn’t shown yet. It should within a minute.";
    await this.#load();
  }

  async #undoRule(rule: MergeRule): Promise<void> {
    const word = undoWord(rule);
    const agreed = await this.#app.nav.confirm({
      name: "person-rule-confirm",
      title: `${word} this merge?`,
      message: `${rule.sideA.alias} and ${rule.sideB.alias} become separate people again within a few seconds.`,
      action: word,
      destructive: true,
    });
    if (!agreed || this.disposed || this.#removing.has(rule.id)) return;
    this.#removing.add(rule.id);
    this.#ruleFailures.delete(rule.id);
    this.changed();
    try {
      await removeRule(this.#app, rule.id);
      if (this.disposed) return;
      this.#applying = "Updating who is who…";
      this.changed();
      const before = this.#person && membership(this.#person);
      await this.#until((person) => membership(person) !== before, SPLIT_POLLS);
      if (this.disposed) return;
      await this.#load();
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#ruleFailures.set(
        rule.id,
        plainFailure(error, "This merge could not be undone. Try again."),
      );
    } finally {
      this.#removing.delete(rule.id);
      this.#applying = undefined;
      if (!this.disposed) this.changed();
    }
  }

  #changeOwner(): void {
    this.#app.nav.push(
      new OwnerChooserScreen(this.#app, this.#owner, this.#id, (owner) => {
        void this.#load();
        if (owner !== this.#id) openPerson(this.#app, owner);
      }),
    );
  }

  render(): UiNode {
    const person = this.#person;
    if (!person) {
      return ui.page(
        { title: this.known || "Person", width: "wide" },
        this.known && ui.icon({ key: "avatar", icon: avatar(this.known), size: AVATAR }),
        this.#gone
          ? unavailableCard("person-gone", GONE, () => this.#app.nav.leave(this))
          : this.#failure
            ? failureCard("person-failed", this.#failure, {
                name: "person-retry",
                again: () => void this.#load(),
              })
            : ui.skeleton({ key: "loading", shape: "rows", count: 8 }),
      );
    }
    return ui.page(
      {
        title: person.canonicalName || "Unnamed person",
        width: "wide",
        onReachEnd: () => void this.#documents.more(),
      },
      this.#header(person),
      this.#progress(),
      this.#mergedInto(person),
      this.#learned(person),
      this.#identities(person),
      this.#mergedFrom(person),
      !person.mergedInto && this.#decisions("Merge decisions"),
      this.#documentList(person),
    );
  }

  /** Who this is in one line of the page: the picture, when and where they were seen, and what can be done. */
  #header(person: PersonRecord): UiNode {
    const { formats } = this.#app;
    const first = Date.parse(person.firstSeen ?? "");
    const last = timeAgo(this.#app, person.lastSeen);
    const seen = [
      !Number.isNaN(first) &&
        `First seen ${formats.date(new Date(first), { month: "long", year: "numeric" })}`,
      last && `last seen ${last}`,
    ].filter(Boolean);
    const origin = origins[person.source ?? ""];
    return ui.stack(
      { key: "header", direction: "horizontal", justify: "fill", align: "center" },
      ui.stack(
        { direction: "horizontal", align: "center" },
        ui.icon({ icon: avatar(person.canonicalName || "Unnamed person"), size: AVATAR }),
        ui.stack(
          { gap: "tight" },
          person.isSelf &&
            ui.stack(
              { key: "you", direction: "horizontal" },
              ui.badge({ name: "person-you", text: "You", tone: "accent" }),
            ),
          seen.length > 0 &&
            ui.text({ name: "person-seen", tone: "secondary", text: seen.join(" · ") }),
          origin &&
            ui.text({ name: "person-origin", style: "caption", tone: "tertiary", text: origin }),
        ),
      ),
      ui.stack(
        { key: "actions", direction: "horizontal", gap: "tight", align: "center", wrap: true },
        this.#actions(person),
      ),
    );
  }

  #actions(person: PersonRecord): Children {
    const app = this.#app;
    const name = person.canonicalName || "Unnamed person";
    return [
      person.isSelf &&
        ui.button({
          name: "person-change-owner",
          title: "Change Who You Are…",
          onActivate: () => this.#changeOwner(),
        }),
      !person.mergedInto &&
        ui.button({
          name: "person-merge",
          title: "Merge with…",
          disabled: this.#applying !== undefined,
          onActivate: () =>
            app.nav.push(
              new MergePicker(app, { id: this.#id, name }, (other) =>
                app.run(this.#mergeSaved(other)),
              ),
            ),
        }),
      ui.menuButton({
        name: "person-more",
        title: "More actions",
        symbol: "more",
        iconOnly: true,
        items: [
          { id: "copy", title: "Copy Person ID", symbol: "copy" },
          ...(this.#developer
            ? [{ id: "flag", title: "Flag for the Developer…", symbol: "tools" } as const]
            : []),
        ],
        onChoose: (choice) =>
          choice === "flag"
            ? app.nav.present(new DeveloperNote(app, { type: "person", id: this.#id, label: name }))
            : this.#copy(this.#id, "Person ID copied"),
      }),
    ];
  }

  #copy(text: string, said: string): void {
    const app = this.#app;
    app.run(app.call("copyText", { text }).then(() => app.call("toast", { text: said })));
  }

  #progress(): Children {
    return [
      this.#applying &&
        ui.statusCard({
          key: "applying",
          name: "person-applying",
          kind: "working",
          title: this.#applying,
        }),
      this.#notice &&
        ui.statusCard({
          key: "notice",
          name: "person-notice",
          kind: "attention",
          title: this.#notice,
          onClose: () => {
            this.#notice = undefined;
            this.changed();
          },
        }),
      this.#failure && failureCard("person-refresh-failed", this.#failure),
    ];
  }

  #mergedInto(person: PersonRecord): Children {
    const target = person.mergedInto;
    if (!target) return null;
    const name = person.mergedIntoCanonicalName || "another person";
    return [
      ui.statusCard({
        key: "merged-into",
        name: "person-merged-into",
        kind: "off",
        title: `Now part of ${name}`,
        message: "Everything about this identity shows on that person’s page.",
        actions: ui.button({
          name: "person-merged-into-open",
          title: `Open ${person.mergedIntoCanonicalName || "Person"}`,
          style: "suggested",
          onActivate: () =>
            openPerson(this.#app, target, person.mergedIntoCanonicalName ?? undefined),
        }),
      }),
      this.#decisions("Why they were merged"),
    ];
  }

  #learned(person: PersonRecord): Children {
    const items = this.#annotations.items ?? [];
    if (items.length === 0) return null;
    return [
      ui.group(
        {
          key: "learned",
          name: "person-annotations",
          title: person.isSelf
            ? "Profile"
            : `What Omnesis has learned about ${person.canonicalName}`,
        },
        items.map((item) => {
          const evidence = item.evidenceDocId;
          return ui.row({
            key: item.id,
            title: item.claimText,
            subtitle: [
              item.evidenceQuote && `“${item.evidenceQuote}”`,
              annotationDetail(this.#app, item),
            ]
              .filter(Boolean)
              .join("\n"),
            icon: { symbol: "sparkle" },
            maxLines: 4,
            onActivate: evidence ? () => openDocument(this.#app, evidence) : undefined,
          });
        }),
        this.#more(this.#annotations, "person-annotations", "Load More Observations"),
      ),
    ];
  }

  #more<T extends { readonly id: string }>(
    list: PagedSearch<T>,
    name: string,
    title: string,
  ): Children {
    if (!list.hasMore) return null;
    return [
      list.moreFailed &&
        ui.text({
          key: "failed",
          tone: "danger",
          text: "The rest could not be loaded. Try again.",
        }),
      ui.button({
        name: `${name}-more`,
        title,
        style: "link",
        busy: list.loadingMore,
        onActivate: () => void list.more(),
      }),
    ];
  }

  #identities(person: PersonRecord): Children {
    const app = this.#app;
    const aliases = distinctAliases(person.aliases ?? []);
    const shown = this.#allAliases ? aliases : aliases.slice(0, ALIASES);
    const sources = oneOfEachType([
      ...(person.aliases ?? []).flatMap((alias) => alias.sourceId ?? []),
      ...(this.#documents.items ?? []).flatMap((document) => document.sourceId ?? []),
    ]);
    if (aliases.length === 0 && sources.length === 0) return null;
    const chip = (alias: Alias): Chip => {
      const { label, symbol } = aliasKind(alias.aliasType);
      const seen = alias.sourceId ? ` · seen in ${sourceIdentity(app, alias.sourceId).name}` : "";
      return {
        id: alias.id,
        title: alias.alias,
        icon: { symbol },
        tooltip: `${label}${seen}. Click to copy.`,
      };
    };
    return ui.group(
      { key: "identities", title: aliases.length > 0 ? "Aliases" : undefined },
      aliases.length > 0 &&
        ui.chips({
          name: "person-aliases",
          label: `Names, addresses and numbers of ${person.canonicalName}`,
          items: shown.map(chip),
          onSelect: (id) => {
            const alias = aliases.find((each) => each.id === id);
            if (alias) this.#copy(alias.alias, "Copied");
          },
          trailing:
            aliases.length > ALIASES &&
            ui.button({
              name: "person-aliases-all",
              title: this.#allAliases
                ? "Show Fewer"
                : `Show All ${app.formats.number(aliases.length)}`,
              style: "link",
              onActivate: () => {
                this.#allAliases = !this.#allAliases;
                this.changed();
              },
            }),
        }),
      sources.length > 0 &&
        ui.stack(
          {
            key: "seen-in",
            direction: "horizontal",
            gap: "tight",
            align: "center",
            wrap: true,
          },
          ui.text({ tone: "secondary", text: "Seen in" }),
          sourceIcons(app, sources),
          ui.text({
            name: "person-seen-in",
            tone: "secondary",
            text: sources.map((id) => sourceIdentity(app, id).name).join(", "),
          }),
        ),
    );
  }

  #mergedFrom(person: PersonRecord): Children {
    const merged = person.mergedFrom ?? [];
    if (merged.length === 0) return null;
    const { formats } = this.#app;
    return ui.group(
      {
        key: "merged-from",
        name: "person-merged-from",
        title:
          merged.length === 1
            ? "1 person merged into this profile"
            : `${formats.number(merged.length)} people merged into this profile`,
      },
      ui.text({
        tone: "secondary",
        text: "Their aliases, documents and interactions are included here.",
      }),
      merged.map((entry) =>
        ui.row({
          name: `person-merged-from-${entry.id}`,
          title: entry.canonicalName || "Unnamed person",
          subtitle:
            entry.appliedAt && !Number.isNaN(Date.parse(entry.appliedAt))
              ? `Merged ${formats.date(entry.appliedAt)}`
              : undefined,
          icon: avatar(entry.canonicalName || "Unnamed person"),
          trailing: sourceIcons(this.#app, entry.sourceIds),
          onActivate: () => openPerson(this.#app, entry.id, entry.canonicalName),
        }),
      ),
    );
  }

  #decisions(title: string): Children {
    const rules = this.#rules.items ?? [];
    if (rules.length === 0) return null;
    const { formats } = this.#app;
    return ui.group(
      {
        key: "rules",
        name: "person-rules",
        title,
        description: "Each says two identities are one person. Undoing one splits them again.",
      },
      rules.map((rule) => {
        const failure = this.#ruleFailures.get(rule.id);
        const facts = [
          rule.kind === "system" ? "Found by Omnesis" : "Merged by you",
          rule.reason?.trim(),
          rule.createdAt &&
            !Number.isNaN(Date.parse(rule.createdAt)) &&
            formats.date(rule.createdAt),
        ];
        const detail: Span[] = [{ text: facts.filter(Boolean).join(" · "), tone: "secondary" }];
        if (failure) detail.push({ text: `\n${failure}`, tone: "danger" });
        return ui.row({
          name: `person-rule-${rule.id}`,
          title: `${rule.sideA.alias} ↔ ${rule.sideB.alias}`,
          subtitleSpans: detail,
          icon: { symbol: rule.kind === "system" ? "sparkle" : "person" },
          busy: this.#removing.has(rule.id),
          trailing: ui.button({
            name: `person-rule-remove-${rule.id}`,
            title: undoWord(rule),
            disabled: this.#removing.size > 0,
            onActivate: () => this.#app.run(this.#undoRule(rule)),
          }),
        });
      }),
      this.#more(this.#rules, "person-rules", "Load More Decisions"),
    );
  }

  #documentList(person: PersonRecord): Children {
    const list = this.#documents;
    const { formats, library } = this.#app;
    const failure = listFailure(list, "person-documents");
    const section = (title: string, ...content: Children[]): UiNode =>
      ui.group({ key: "documents", name: "person-documents", title }, content);
    if (!list.items) {
      return section(
        "Documents",
        failure ?? ui.skeleton({ key: "documents-loading", shape: "rows", count: 5 }),
      );
    }
    const documents = list.items.filter((document) => library.hasDocument(document.id));
    if (documents.length === 0 && !list.hasMore) {
      const text = person.isSelf
        ? "No documents mention you yet."
        : `No documents mention ${person.canonicalName} yet.`;
      return section("Documents", ui.text({ key: "no-documents", tone: "secondary", text }));
    }
    const shown = documents.filter(
      (document) =>
        (!this.#source ||
          (document.sourceId && sourceTypeOf(document.sourceId) === this.#source)) &&
        (!this.#role || document.roles.some((role) => roleLabel(role) === this.#role)),
    );
    const total = `${formats.number(documents.length)}${list.hasMore ? "+" : ""}`;
    const count =
      this.#source || this.#role ? `${formats.number(shown.length)} of ${total}` : total;
    return section(
      `Documents (${count})`,
      failure,
      this.#documentFilters(documents),
      shown.length === 0
        ? ui.text({
            key: "no-match",
            tone: "secondary",
            text: "None of the documents loaded so far match.",
          })
        : shown.map((document) => this.#document(document)),
      listEnd(list, "person-documents") ??
        (list.hasMore &&
          ui.button({
            name: "person-documents-more",
            title: "Load More Documents",
            style: "link",
            onActivate: () => void list.more(),
          })),
    );
  }

  #documentFilters(documents: readonly PersonDocument[]): Children {
    const sources = oneOfEachType(documents.flatMap((document) => document.sourceId ?? []));
    const roles = [
      ...new Set(
        documents
          .flatMap((document) => document.roles)
          .sort(compareRoles)
          .map(roleLabel),
      ),
    ];
    return [
      sources.length > 1 &&
        ui.chips({
          key: "sources",
          name: "person-document-sources",
          label: "Show documents by source",
          items: [
            { id: "", title: "All sources", icon: { symbol: "inbox" }, selected: !this.#source },
            ...sources.map((id) => {
              const { name, icon } = sourceIdentity(this.#app, id);
              const type = sourceTypeOf(id);
              return { id: type, title: name, icon, selected: this.#source === type };
            }),
          ],
          onSelect: (type) => {
            this.#source = type === this.#source ? undefined : type || undefined;
            this.changed();
          },
        }),
      roles.length > 1 &&
        ui.chips({
          key: "roles",
          name: "person-document-roles",
          label: "Show documents by role",
          items: [
            { id: "", title: "Any role", icon: { symbol: "person" }, selected: !this.#role },
            ...roles.map((role) => ({ id: role, title: role, selected: this.#role === role })),
          ],
          onSelect: (role) => {
            this.#role = role === this.#role ? undefined : role || undefined;
            this.changed();
          },
        }),
    ];
  }

  #document(document: PersonDocument): UiNode {
    const app = this.#app;
    const source = document.sourceId ? sourceIdentity(app, document.sourceId) : undefined;
    const roles = [...new Set([...document.roles].sort(compareRoles).map(roleLabel))].join(", ");
    const detail = [source?.name, typeLabel(document.type, document.title), roles];
    const others = document.others.slice(0, OTHERS);
    const rest = document.othersTotal - others.length;
    const spans: Span[] = [{ text: detail.filter(Boolean).join(" · "), tone: "secondary" }];
    others.forEach((other, index) => {
      spans.push(
        { text: index === 0 ? "\nWith " : ", ", tone: "secondary" },
        { text: other.name, link: other.id, tooltip: `Open ${other.name}` },
      );
    });
    if (others.length > 0 && rest > 0) {
      spans.push({ text: ` and ${app.formats.number(rest)} more`, tone: "secondary" });
    }
    return ui.row({
      name: `person-document-${document.id}`,
      title: itemTitle(document.title),
      subtitleSpans: spans,
      maxLines: 2,
      icon: source?.icon ?? { symbol: "document" },
      value: friendlyDate(app.formats, document.createdAt),
      trailing: this.#pictures.thumbnail(document.preview, document.title),
      onActivate: () => openDocument(app, document.id, document),
      onLink: (id) => openPerson(app, id, others.find((other) => other.id === id)?.name),
    });
  }
}
