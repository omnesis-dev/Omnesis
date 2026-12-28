// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { pathPart } from "../../library/api.js";
import { previewRef, type PreviewRef, type RowPictures } from "../../library/pictures.js";
import { annotation, type Annotation } from "../library/document-content.js";
import { parseMetadata } from "../library/document-facts.js";
import { PagedSearch, parameters } from "./paged-search.js";
import { nextOf, pageInfo } from "./person-row.js";
import type { App } from "../../app/app.js";

const DOCUMENTS = 30;
const RULES = 25;

const alias = z.looseObject({
  id: z.string(),
  alias: z.string(),
  aliasType: z.string(),
  sourceId: z.string().nullish(),
});
export type Alias = z.infer<typeof alias>;

const personRecord = z.looseObject({
  id: z.string(),
  canonicalName: z.string(),
  isSelf: z.boolean().nullish(),
  source: z.string().nullish(),
  firstSeen: z.string().nullish(),
  lastSeen: z.string().nullish(),
  aliases: z.array(alias).nullish(),
  mergedInto: z.string().nullish(),
  mergedIntoCanonicalName: z.string().nullish(),
  mergedFrom: z
    .array(
      z.looseObject({
        id: z.string(),
        canonicalName: z.string(),
        sourceIds: z.array(z.string()).nullish(),
        appliedAt: z.string().nullish(),
      }),
    )
    .nullish(),
});
export type PersonRecord = z.infer<typeof personRecord>;

const side = z.looseObject({ alias: z.string() });
const mergeRule = z.looseObject({
  id: z.string(),
  kind: z.string(),
  sideA: side,
  sideB: side,
  reason: z.string().nullish(),
  createdAt: z.string().nullish(),
});
export type MergeRule = z.infer<typeof mergeRule>;

const documentList = z.object({
  items: z.array(z.looseObject({ id: z.string(), roles: z.array(z.string()) })),
  pageInfo: pageInfo.nullish(),
});
const documentRows = z.object({
  docs: z.record(
    z.string(),
    z.looseObject({
      title: z.string().nullish(),
      source_id: z.string().nullish(),
      source_created_at: z.string().nullish(),
      metadata: z.string().nullish(),
      preview: previewRef.nullish(),
    }),
  ),
});
const documentPeople = z.object({
  docs: z.record(
    z.string(),
    z.looseObject({
      people: z.array(z.looseObject({ personId: z.string(), canonicalName: z.string() })),
      total: z.number(),
    }),
  ),
});

export interface PersonDocument {
  readonly id: string;
  readonly title: string;
  readonly sourceId: string | undefined;
  readonly type: string | undefined;
  readonly createdAt: string | undefined;
  readonly preview: PreviewRef | undefined;
  readonly roles: readonly string[];
  readonly others: readonly { readonly id: string; readonly name: string }[];
  /** Everyone else on the document, including those not named in `others`. */
  readonly othersTotal: number;
}

const pathOf = (id: string): string => `/people/${pathPart(id)}`;

export const readPerson = (app: App, id: string): Promise<PersonRecord> =>
  app.library.api.json("GET", pathOf(id), personRecord);

export const removeRule = (app: App, rule: string): Promise<void> =>
  app.library.api.send("DELETE", `/people/merge-rules/${pathPart(rule)}`);

/** What Omnesis wrote down about a person. */
export const personAnnotations = (app: App, id: string): PagedSearch<Annotation> =>
  new PagedSearch(async ({ cursor, signal }) => {
    const answer = await app.library.api.json(
      "GET",
      `${pathOf(id)}/annotations${parameters({ cursor })}`,
      z.object({ annotations: z.array(annotation), pageInfo: pageInfo.nullish() }),
      { signal },
    );
    return { items: answer.annotations, next: nextOf(answer.pageInfo) };
  }, "What Omnesis has learned could not be loaded.");

/** The decisions that made a person out of several identities. */
export const personRules = (app: App, id: string): PagedSearch<MergeRule> =>
  new PagedSearch(async ({ cursor, signal }) => {
    const answer = await app.library.api.json(
      "GET",
      `${pathOf(id)}/merge-rules${parameters({ limit: RULES, cursor })}`,
      z.object({ rules: z.array(mergeRule), pageInfo: pageInfo.nullish() }),
      { signal },
    );
    return { items: answer.rules, next: nextOf(answer.pageInfo) };
  }, "Merge decisions could not be loaded.");

/** The documents a person is on, with what each is and who else is on it. */
export const personDocuments = (
  app: App,
  id: string,
  pictures: RowPictures,
): PagedSearch<PersonDocument> =>
  new PagedSearch(async ({ cursor, signal }) => {
    const { api } = app.library;
    const path = `${pathOf(id)}/documents${parameters({ limit: DOCUMENTS, cursor })}`;
    const answer = await api.json("GET", path, documentList, { signal });
    const next = nextOf(answer.pageInfo);
    if (answer.items.length === 0) return { items: [], next };
    const body = { ids: answer.items.map((item) => item.id) };
    const [rows, people] = await Promise.all([
      api.json("POST", "/documents/bulk", documentRows, { body, signal }),
      // The list is useful without who else is on each document.
      api.json("POST", "/documents/people-bulk", documentPeople, { body, signal }).catch(() => {
        signal.throwIfAborted();
        return { docs: {} } as z.infer<typeof documentPeople>;
      }),
    ]);
    const items = answer.items.map((item): PersonDocument => {
      const row = rows.docs[item.id];
      const on = people.docs[item.id];
      const others = new Map(
        (on?.people ?? [])
          .filter((other) => other.personId !== id && other.canonicalName)
          .map((other) => [other.personId, { id: other.personId, name: other.canonicalName }]),
      );
      const listed = on?.people.some((other) => other.personId === id) ? 1 : 0;
      const type = parseMetadata(row?.metadata).documentType;
      return {
        id: item.id,
        title: row?.title || "Untitled",
        sourceId: row?.source_id ?? undefined,
        type: typeof type === "string" ? type : undefined,
        createdAt: row?.source_created_at ?? undefined,
        preview: row?.preview ?? undefined,
        roles: item.roles,
        others: [...others.values()].sort((left, right) => left.name.localeCompare(right.name)),
        othersTotal: Math.max(0, (on?.total ?? 0) - listed),
      };
    });
    pictures.load(items.map(({ preview }) => preview));
    return { items, next };
  }, "Documents could not be loaded.");
