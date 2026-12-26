// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { friendlyDate } from "../../app/friendly-date.js";
import { sourceIdentity, sourceTypeOf } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { avatar } from "./avatar.js";
import { PagedSearch, parameters } from "./paged-search.js";
import type { App } from "../../app/app.js";

const PAGE = 60;
const MOST_ICONS = 5;

export const pageInfo = z.looseObject({ nextCursor: z.string().nullish() });
/** What a page of a list says about the one after it. */
export const nextOf = (info: z.infer<typeof pageInfo> | null | undefined): string | undefined =>
  info?.nextCursor ?? undefined;

const personSummary = z.looseObject({
  id: z.string(),
  canonicalName: z.string(),
  isSelf: z.boolean().nullish(),
  documentCount: z.number().nullish(),
  lastSeen: z.string().nullish(),
  sourceIds: z.array(z.string()).nullish(),
});
export type PersonSummary = z.infer<typeof personSummary>;

const people = z.object({ items: z.array(personSummary), pageInfo: pageInfo.nullish() });

/** Everyone in the library, or those who match a name, an address or a number. */
export const peopleSearch = (app: App): PagedSearch<PersonSummary> =>
  new PagedSearch(async ({ query, cursor, signal }) => {
    const path = `/people${parameters({ q: query, limit: PAGE, cursor })}`;
    const answer = await app.library.api.json("GET", path, people, { signal });
    return { items: answer.items, next: nextOf(answer.pageInfo) };
  }, "People could not be loaded.");

/** One source of each type, in the order they are first named. */
export function oneOfEachType(sourceIds: readonly string[]): string[] {
  const first = new Map<string, string>();
  for (const id of sourceIds) if (!first.has(sourceTypeOf(id))) first.set(sourceTypeOf(id), id);
  return [...first.values()];
}

/** The sources someone was seen in, as small icons. */
export const sourceIcons = (app: App, sourceIds: readonly string[] | null | undefined): UiNode[] =>
  oneOfEachType(sourceIds ?? [])
    .slice(0, MOST_ICONS)
    .map((id) => {
      const { name, icon } = sourceIdentity(app, id);
      return ui.icon({ key: id, icon, size: 18, description: name });
    });

export const documentCount = (app: App, count: number): string =>
  count === 1 ? "1 document" : `${app.formats.number(count)} documents`;

export function personRow(
  app: App,
  person: PersonSummary,
  name: string,
  onActivate: () => void,
): UiNode {
  const seen = friendlyDate(app.formats, person.lastSeen);
  return ui.row({
    name,
    title: person.canonicalName || "Unnamed person",
    subtitle: [
      person.isSelf && "You",
      documentCount(app, person.documentCount ?? 0),
      seen && `last seen ${lower(seen)}`,
    ]
      .filter(Boolean)
      .join(" · "),
    icon: avatar(person.canonicalName || "?"),
    trailing: sourceIcons(app, person.sourceIds),
    onActivate,
  });
}

/** "Today, 14:05" inside a sentence. Names of days and months keep their capital. */
export const lower = (date: string): string =>
  date.replace(/^(Today|Yesterday)/, (day) => day.toLowerCase());

/** The end of a list that loads by itself: its next rows on the way, or why they did not come. */
export function listEnd<T extends { readonly id: string }>(
  list: PagedSearch<T>,
  name: string,
): Children {
  if (list.loadingMore) return ui.skeleton({ key: "more", shape: "rows", count: 2 });
  if (!list.moreFailed) return null;
  return ui.statusCard({
    key: "more-failed",
    name: `${name}-more-failed`,
    kind: "failed",
    title: "The rest could not be loaded.",
    actions: ui.button({
      name: `${name}-more`,
      title: "Try Again",
      onActivate: () => void list.more(),
    }),
  });
}

export function listFailure<T extends { readonly id: string }>(
  list: PagedSearch<T>,
  name: string,
): Children {
  if (!list.failure) return null;
  return ui.statusCard({
    key: "failure",
    name: `${name}-failed`,
    kind: "failed",
    title: list.failure,
    actions: ui.button({
      name: `${name}-retry`,
      title: "Try Again",
      onActivate: () => void list.reload(),
    }),
  });
}

/** Rows to choose one person from, with everything a list goes through before and after them. */
export function choosePerson(
  app: App,
  list: PagedSearch<PersonSummary>,
  options: {
    readonly name: string;
    readonly except: string | undefined;
    readonly nobody: { readonly title: string; readonly message: string };
    readonly onChoose: (person: PersonSummary) => void;
  },
): Children {
  const { name, except, nobody, onChoose } = options;
  if (!list.items) {
    return listFailure(list, name) ?? ui.skeleton({ key: "loading", shape: "rows", count: 5 });
  }
  const candidates = list.items.filter((person) => person.id !== except);
  if (candidates.length === 0 && !list.hasMore) {
    return ui.empty({ key: "nobody", name: `${name}-nobody`, ...nobody, symbol: "people" });
  }
  return [
    listFailure(list, name),
    ui.group(
      { key: "people" },
      candidates.map((person) =>
        personRow(app, person, `${name}-${person.id}`, () => onChoose(person)),
      ),
    ),
    listEnd(list, name),
  ];
}
