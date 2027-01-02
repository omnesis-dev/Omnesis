// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { FAMILIES, pendingDocument, readPendingDocument } from "./families.js";
import { RESOURCES, resourceFamily } from "./resources.js";
import { allSchemas } from "./schemas.js";
import type { StagedRecord } from "./families.js";
import type { Family } from "./resources.js";
import type { ProviderId, SourceId } from "@omnesis/types";

const ACCOUNT = "maya.reeves@example.com";

const SAMPLES: Record<Family, StagedRecord> = {
  activity: {
    id: "a1",
    product: "search",
    time: "2026-03-01T09:05:00.000Z",
    header: "Search",
    title: "Searched for trail maps",
    titleUrl: null,
    subtitles: [],
    details: [],
    description: null,
  },
  saved: {
    id: "s1",
    kind: "saved_collections",
    collection: "Want to go | soon / maybe",
    title: "harbour cafe",
    url: null,
    note: null,
    addedAt: null,
    address: null,
    latitude: null,
    longitude: null,
  },
  reviews: {
    id: "r1",
    time: null,
    place: "harbour cafe",
    address: null,
    url: null,
    rating: 5,
    text: null,
    latitude: null,
    longitude: null,
  },
  purchases: {
    id: "p1",
    time: "2025-11-02T14:00:00.000Z",
    title: "a reader",
    itemType: null,
    price: null,
    paymentMethod: null,
    state: null,
  },
};

test("every resource belongs to a family with a declared table", () => {
  const tables = new Set(allSchemas.map((schema) => schema.tableName));
  for (const resource of RESOURCES) {
    expect(tables.has(FAMILIES[resourceFamily(resource)].tableName)).toBe(true);
  }
});

test("a row carries exactly the columns its table declares, under the account", () => {
  for (const [family, sample] of Object.entries(SAMPLES) as Array<[Family, StagedRecord]>) {
    const handler = FAMILIES[family];
    const schema = allSchemas.find((candidate) => candidate.tableName === handler.tableName);
    const row = handler.row(sample, ACCOUNT);
    expect(Object.keys(row).sort()).toEqual(schema?.columns.map((column) => column.name).sort());
    expect(row.account).toBe(ACCOUNT);
    expect(schema?.sharedDiscriminatorColumn).toBe("account");
    for (const column of schema?.columns ?? []) {
      if (!column.nullable) expect(row[column.name]).not.toBeNull();
    }
  }
});

test("a record names its documents, and the name survives the cursor", () => {
  for (const [family, sample] of Object.entries(SAMPLES) as Array<[Family, StagedRecord]>) {
    const keys = FAMILIES[family].documentKeys(sample);
    expect(keys).toHaveLength(1);
    expect(readPendingDocument(pendingDocument(family, keys[0] as string))).toEqual({
      family,
      key: keys[0],
    });
  }
  expect(readPendingDocument("nothing|here")).toBeNull();
  expect(readPendingDocument("activity")).toBeNull();
});

test.each([
  ["2025-03", "2025-03-01", "2025-04-01"],
  ["2025-12", "2025-12-01", "2026-01-01"],
  ["2024-02", "2024-02-01", "2024-03-01"],
])("the purchases of %s are read between two UTC instants", async (month, from, until) => {
  const asked: string[] = [];
  await FAMILIES.purchases.buildDocuments(month, {
    account: ACCOUNT,
    sourceId: "google-activity:maya" as SourceId,
    providerId: "google-activity" as ProviderId,
    undatedAt: "2026-01-01T00:00:00.000Z",
    query: (sql) => {
      asked.push(sql);
      return Promise.resolve([]);
    },
  });
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain(
    `time >= TIMESTAMPTZ '${from} 00:00:00+00' AND time < TIMESTAMPTZ '${until} 00:00:00+00'`,
  );
  // Date arithmetic in SQL follows the database's time zone.
  expect(asked[0]).not.toContain("INTERVAL");
});
