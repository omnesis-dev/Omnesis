// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which person an item's author is, as the document read and the watch
 * runtime both decide it: one resolver, asked through each of its two callers.
 */

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { itemAuthorResolver } from "../watch/item-author.js";
import { itemAuthorPersonResolver } from "./document-item-view.js";
import type { Db } from "../data/types.js";
import type { DocumentItemAuthor } from "@omnesis/types";

const SELF = "00000000-0000-4000-8000-000000000001";
const MAYA = "00000000-0000-4000-8000-000000000002";
const JAMIE = "00000000-0000-4000-8000-000000000003";
const DAVID = "00000000-0000-4000-8000-000000000004";

let db: Db;
let dbPath: string;

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
  }
});

function person(
  id: string,
  name: string,
  more: { self?: boolean; firstSeen?: string; mergedInto?: string } = {},
): void {
  const firstSeen = more.firstSeen ?? "2026-01-01T00:00:00.000Z";
  db.prepare(
    `INSERT INTO people (id, canonical_name, merged_into, source, is_self, first_seen, last_seen,
                         created_at, updated_at)
     VALUES (?, ?, ?, 'test', ?, ?, ?, ?, ?)`,
  ).run(
    id,
    name,
    more.mergedInto ?? null,
    more.self ? 1 : 0,
    firstSeen,
    firstSeen,
    firstSeen,
    firstSeen,
  );
}

function alias(personId: string, kind: "email" | "phone", value: string): void {
  db.prepare(
    `INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at)
     VALUES (?, ?, ?, ?, '2026-01-01')`,
  ).run(randomUUID(), personId, value, kind);
}

/** The person both callers name, having checked that they name the same one. */
function personOf(author: DocumentItemAuthor): string | null {
  const read = itemAuthorPersonResolver(db)(author);
  const watched = itemAuthorResolver(db)(JSON.stringify(author));
  expect(watched?.personId ?? null, "the watch runtime and the document read disagree").toBe(read);
  return read;
}

describe("the person an item's author is", () => {
  it("is the one person the author's handle belongs to", () => {
    person(MAYA, "Maya Reeves");
    alias(MAYA, "email", "maya.reeves@example.com");
    expect(
      personOf({
        name: "Maya",
        identifiers: [{ kind: "email", value: "maya.reeves@example.com" }],
      }),
    ).toBe(MAYA);
  });

  it("is nobody when no handle is known, and nobody for an agent", () => {
    person(MAYA, "Maya Reeves");
    alias(MAYA, "email", "maya.reeves@example.com");
    expect(
      personOf({ identifiers: [{ kind: "email", value: "stranger@example.com" }] }),
    ).toBeNull();
    expect(
      personOf({
        kind: "agent",
        identifiers: [{ kind: "email", value: "maya.reeves@example.com" }],
      }),
    ).toBeNull();
  });

  it("is the owner for the owner's own item, whatever handles it carries", () => {
    person(SELF, "Self", { self: true });
    person(MAYA, "Maya Reeves");
    alias(MAYA, "email", "maya.reeves@example.com");
    expect(
      personOf({
        isSelf: true,
        identifiers: [{ kind: "email", value: "maya.reeves@example.com" }],
      }),
    ).toBe(SELF);
  });

  it("is the earliest-seen person when the handles name several", () => {
    person(JAMIE, "Jamie Lopez", { firstSeen: "2026-02-01T00:00:00.000Z" });
    person(DAVID, "David Lin", { firstSeen: "2025-06-01T00:00:00.000Z" });
    alias(JAMIE, "email", "shared.desk@example.com");
    alias(DAVID, "phone", "+15550100123");
    const author: DocumentItemAuthor = {
      identifiers: [
        { kind: "email", value: "shared.desk@example.com" },
        { kind: "phone", value: "+15550100123" },
      ],
    };
    expect(personOf(author)).toBe(DAVID);
    // The order the source lists the handles in changes nothing.
    expect(personOf({ identifiers: [...(author.identifiers ?? [])].reverse() })).toBe(DAVID);
  });

  it("is the person a merged person became", () => {
    person(MAYA, "Maya Reeves");
    person(JAMIE, "M. Reeves", { mergedInto: MAYA });
    alias(JAMIE, "email", "m.reeves@example.org");
    expect(personOf({ identifiers: [{ kind: "email", value: "m.reeves@example.org" }] })).toBe(
      MAYA,
    );
  });

  it("is one person, not several, when two handles belong to people since merged", () => {
    person(MAYA, "Maya Reeves", { firstSeen: "2026-03-01T00:00:00.000Z" });
    person(JAMIE, "M. Reeves", { mergedInto: MAYA, firstSeen: "2025-01-01T00:00:00.000Z" });
    alias(MAYA, "email", "maya.reeves@example.com");
    alias(JAMIE, "phone", "+15550100145");
    expect(
      personOf({
        identifiers: [
          { kind: "email", value: "maya.reeves@example.com" },
          { kind: "phone", value: "+15550100145" },
        ],
      }),
    ).toBe(MAYA);
  });

  it("gives the watch runtime the shown name, else the person's own", () => {
    person(MAYA, "Maya Reeves");
    alias(MAYA, "email", "maya.reeves@example.com");
    const identifiers = [{ kind: "email" as const, value: "maya.reeves@example.com" }];
    const resolve = itemAuthorResolver(db);
    expect(resolve(JSON.stringify({ name: "Maya R.", identifiers }))).toMatchObject({
      personId: MAYA,
      shownName: "Maya R.",
      name: "Maya R.",
      kind: "person",
      isSelf: false,
    });
    expect(resolve(JSON.stringify({ identifiers }))).toMatchObject({
      shownName: null,
      name: "Maya Reeves",
    });
    expect(resolve(null)).toBeNull();
  });
});
