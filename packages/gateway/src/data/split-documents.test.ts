// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A document a source split into parts is one unit: every part lives and dies
 * with the document it continues. Each test names a path that removes, keeps,
 * suppresses or looks for documents and fails if that path treats a part as a
 * document with a fate of its own.
 */

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { continuationExternalId, renderTextParts, type DocumentInput } from "@omnesis/types";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { planRestorerSnapshot } from "../absence/restorer-snapshot.js";
import {
  currentStorageRetentionCandidates,
  removeStorageRetentionCandidates,
} from "../storage/retention-store.js";
import { likeSearchDocuments } from "../search/like-search.js";
import { readLaterPartBases, wholeDocumentIds, wholeExternalIds } from "./document-items.js";
import {
  applySnapshotAbsencePlan,
  computeSnapshotAbsencePlan,
  listPendingAbsenceCascades,
  sweepDueAbsences,
  type SnapshotAbsencePolicy,
} from "./repositories/AbsenceRepository.js";
import {
  checkExistingExternalIds,
  completeDocumentRetention,
  deleteDocumentForRetention,
  deleteDocumentForUser,
  deleteDocuments,
  deleteDocumentsByIds,
  deleteWholeDocumentsByIds,
  prepareDocumentsForWrite,
  upsertDocuments,
  upsertWithCursor,
} from "./repositories/DocumentRepository.js";
import {
  recordDeletionClaims,
  recordPresenceClaims,
} from "./repositories/ReplicaDeletionClaimRepository.js";
import type { Db } from "./types.js";

const PROVIDER = "synth-mail";
const SOURCE = "synth-mail:inbox";
const DAY_MS = 24 * 60 * 60_000;
const POLICY: SnapshotAbsencePolicy = {
  minObservations: 3,
  minAgeMs: DAY_MS,
  maxMarksPerSnapshot: 10_000,
};

let db: Db;
let dbPath: string;

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
});

function plain(externalId: string, extra: Partial<DocumentInput> = {}): DocumentInput {
  const content = `body of ${externalId}`;
  return {
    providerId: PROVIDER as DocumentInput["providerId"],
    sourceId: SOURCE as DocumentInput["sourceId"],
    externalId,
    title: externalId,
    content,
    contentHash: `hash:${content}`,
    metadata: { documentType: "email" },
    sourceCreatedAt: "2026-03-02T08:00:00.000Z",
    sourceUpdatedAt: "2026-03-02T08:00:00.000Z",
    ...extra,
  };
}

/** A document its source declares complete in one document: part 1 of 1. */
function whole(externalId: string, extra: Partial<DocumentInput> = {}): DocumentInput {
  return plain(externalId, { continuation: { of: externalId, part: 1, parts: 1 }, ...extra });
}

/** The parts of one split document, first part first. */
function split(base: string, parts: number, extra: Partial<DocumentInput> = {}): DocumentInput[] {
  return Array.from({ length: parts }, (_, index) =>
    plain(continuationExternalId(base, index + 1), {
      continuation: { of: base, part: index + 1, parts },
      ...extra,
    }),
  );
}

function stored(streamId = ""): string[] {
  return db
    .prepare<[string], string>(
      "SELECT external_id FROM documents WHERE stream_id = ? ORDER BY external_id",
    )
    .pluck()
    .all(streamId);
}

function idOf(externalId: string, streamId = ""): string {
  return db
    .prepare<[string, string], string>(
      "SELECT id FROM documents WHERE external_id = ? AND stream_id = ?",
    )
    .pluck()
    .get(externalId, streamId)!;
}

function count(table: string): number {
  return db.prepare<[], number>(`SELECT COUNT(*) FROM ${table}`).pluck().get()!;
}

function tombstoned(): string[] {
  return db
    .prepare<[], string>("SELECT external_id FROM removed_documents ORDER BY external_id")
    .pluck()
    .all();
}

describe("naming a whole", () => {
  beforeEach(() => {
    upsertDocuments(db, [...split("mail-a", 3), ...split("mail-b", 2), plain("note")]);
  });

  it("expands the first part, or any later one, to every part", () => {
    const whole = ["mail-a", "mail-a#part-2", "mail-a#part-3"];
    for (const named of whole) {
      expect(wholeExternalIds(db, SOURCE, "", [named]).sort()).toEqual(whole);
      expect(wholeDocumentIds(db, [idOf(named)]).sort()).toEqual(
        whole.map((id) => idOf(id)).sort(),
      );
    }
  });

  it("leaves a document that is not split, and an id nothing is stored under, as they are", () => {
    expect(wholeExternalIds(db, SOURCE, "", ["note", "never-stored"])).toEqual([
      "note",
      "never-stored",
    ]);
    expect(wholeDocumentIds(db, [idOf("note"), "no-such-id"])).toEqual([
      idOf("note"),
      "no-such-id",
    ]);
    expect(wholeExternalIds(db, SOURCE, "", [])).toEqual([]);
    expect(wholeDocumentIds(db, [])).toEqual([]);
  });

  it("keeps two wholes, two streams and two sources apart", () => {
    upsertDocuments(db, split("mail-a", 4), { streams: { [SOURCE]: "phone" } });
    upsertDocuments(
      db,
      split("mail-a", 2, { sourceId: "synth-mail:archive" as DocumentInput["sourceId"] }),
    );
    expect(wholeExternalIds(db, SOURCE, "", ["mail-a#part-2", "mail-b"]).sort()).toEqual([
      "mail-a",
      "mail-a#part-2",
      "mail-a#part-3",
      "mail-b",
      "mail-b#part-2",
    ]);
    expect(wholeExternalIds(db, SOURCE, "phone", ["mail-a"])).toHaveLength(4);
    expect(wholeExternalIds(db, "synth-mail:archive", "", ["mail-a"])).toHaveLength(2);
    expect(wholeDocumentIds(db, [idOf("mail-a", "phone")])).toHaveLength(4);
    expect(wholeExternalIds(db, SOURCE, "tablet", ["mail-a"])).toEqual(["mail-a"]);
  });

  it("finds the parts stored under an id whose own document is gone", () => {
    deleteDocumentsByIds(db, [idOf("mail-a")]);
    expect(wholeExternalIds(db, SOURCE, "", ["mail-a"]).sort()).toEqual([
      "mail-a",
      "mail-a#part-2",
      "mail-a#part-3",
    ]);
    expect(wholeDocumentIds(db, [idOf("mail-a#part-3")]).sort()).toEqual(
      [idOf("mail-a#part-2"), idOf("mail-a#part-3")].sort(),
    );
  });

  it("expands more ids than one lookup names", () => {
    const many = Array.from({ length: 1_200 }, (_, index) => `filler-${index}`);
    const whole = wholeExternalIds(db, SOURCE, "", [...many, "mail-b#part-2"]);
    expect(whole).toHaveLength(1_202);
    expect(whole).toContain("mail-b");
  });

  it("maps each later part to the document it continues", () => {
    expect(readLaterPartBases(db, SOURCE, "")).toEqual(
      new Map([
        [idOf("mail-a#part-2"), "mail-a"],
        [idOf("mail-a#part-3"), "mail-a"],
        [idOf("mail-b#part-2"), "mail-b"],
      ]),
    );
    expect(readLaterPartBases(db, SOURCE, "phone").size).toBe(0);
  });

  it("answers an exists-check for each id on its own row", () => {
    expect(
      checkExistingExternalIds(db, PROVIDER, SOURCE, [
        "mail-a",
        "mail-a#part-3",
        "mail-a#part-4",
        "mail-c",
      ]).sort(),
    ).toEqual(["mail-a", "mail-a#part-3"]);
    deleteDocuments(db, PROVIDER, SOURCE, ["mail-a"]);
    expect(
      checkExistingExternalIds(db, PROVIDER, SOURCE, ["mail-a", "mail-a#part-2", "mail-b"]),
    ).toEqual(["mail-b"]);
  });
});

describe("a deletion the source names", () => {
  beforeEach(() => {
    upsertDocuments(db, [...split("mail-a", 3), ...split("mail-b", 2), plain("note")]);
  });

  it.each(["mail-a", "mail-a#part-2", "mail-a#part-3"])(
    "naming %s deletes every part and nothing else",
    (named) => {
      const ids = ["mail-a", "mail-a#part-2", "mail-a#part-3"].map((id) => idOf(id)).sort();
      expect(deleteDocuments(db, PROVIDER, SOURCE, [named]).sort()).toEqual(ids);
      expect(stored()).toEqual(["mail-b", "mail-b#part-2", "note"]);
      expect(count("document_continuations")).toBe(2);
      expect(count("document_deletions")).toBe(3);
    },
  );

  it("deletes each whole once when several of its parts are named", () => {
    expect(
      deleteDocuments(db, PROVIDER, SOURCE, ["mail-a#part-2", "mail-a", "mail-b#part-2", "gone"]),
    ).toHaveLength(5);
    expect(stored()).toEqual(["note"]);
  });

  it("stays inside the stream it is asked about", () => {
    upsertDocuments(db, split("mail-a", 3), { streams: { [SOURCE]: "phone" } });
    deleteDocuments(db, PROVIDER, SOURCE, ["mail-a"], undefined, "", "phone");
    expect(stored("phone")).toEqual([]);
    expect(stored()).toHaveLength(6);
  });

  it("a sync page's tombstone for the first part removes the whole with its cursor", () => {
    const result = upsertWithCursor(db, {
      providerId: PROVIDER,
      sourceId: SOURCE,
      deletedExternalIds: ["mail-a"],
      hasMore: false,
      cursor: { position: 1 },
    });
    expect(result.tombstoneDeletedDocumentIds).toHaveLength(3);
    expect(result.tombstoneCascade?.documentIds).toHaveLength(3);
    expect(stored()).toEqual(["mail-b", "mail-b#part-2", "note"]);
  });

  it("a sync page's tombstone for a later part removes the whole too", () => {
    const result = upsertWithCursor(db, {
      providerId: PROVIDER,
      sourceId: SOURCE,
      deletedExternalIds: ["mail-b#part-2"],
      hasMore: false,
      cursor: { position: 1 },
    });
    expect(result.tombstoneDeletedDocumentIds).toHaveLength(2);
    expect(stored()).toEqual(["mail-a", "mail-a#part-2", "mail-a#part-3", "note"]);
  });

  it("a page that stores a smaller whole and names the parts it dropped keeps the whole", () => {
    // What a source that tracks its own part counts sends: the whole again,
    // and a tombstone for each part it no longer writes. The documents are
    // stored first, which already removes those parts, so the tombstones name
    // nothing.
    const smaller = split("mail-a", 2).map((part) => ({
      ...part,
      content: `${part.content}, shorter`,
      contentHash: `${part.contentHash}:shorter`,
    }));
    const result = upsertWithCursor(db, {
      providerId: PROVIDER,
      sourceId: SOURCE,
      documents: smaller,
      deletedExternalIds: ["mail-a#part-3"],
      hasMore: false,
      cursor: { position: 1 },
    });
    expect(result.tombstoneDeletedDocumentIds).toEqual([]);
    expect(result.stalePartCascades?.[0]?.documentIds).toHaveLength(1);
    expect(stored()).toEqual(["mail-a", "mail-a#part-2", "mail-b", "mail-b#part-2", "note"]);
  });

  it("a stale write epoch deletes no part", () => {
    expect(deleteDocuments(db, PROVIDER, SOURCE, ["mail-a"], 9)).toEqual([]);
    expect(stored()).toHaveLength(6);
  });
});

describe("a source's delete", () => {
  it("takes the attachments of what it names, and only those", () => {
    upsertDocuments(db, [
      ...split("mail-a", 2),
      plain("mail-a/att/photo"),
      plain("mail-a#part-2/att/scan"),
      plain("mail-ab"),
      plain("mail-ab/att/photo"),
      plain("mail-a/attic"),
    ]);
    expect(deleteDocuments(db, PROVIDER, SOURCE, ["mail-a"])).toHaveLength(4);
    expect(stored()).toEqual(["mail-a/attic", "mail-ab", "mail-ab/att/photo"]);
  });
});

describe("the owner's delete", () => {
  beforeEach(() => {
    upsertDocuments(db, [
      ...split("mail-a", 3),
      plain("mail-a/att/invoice"),
      ...split("mail-b", 2),
      plain("mail-b/att/photo"),
    ]);
  });

  it.each(["mail-a", "mail-a#part-2", "mail-a#part-3"])(
    "on %s removes the whole and its attachments, and tombstones each",
    (named) => {
      const deleted = deleteDocumentForUser(db, PROVIDER, SOURCE, named);
      expect(deleted).toHaveLength(4);
      expect(stored()).toEqual(["mail-b", "mail-b#part-2", "mail-b/att/photo"]);
      expect(tombstoned()).toEqual([
        "mail-a",
        "mail-a#part-2",
        "mail-a#part-3",
        "mail-a/att/invoice",
      ]);
    },
  );

  it("suppresses every part pushed again, including one the whole did not have", () => {
    deleteDocumentForUser(db, PROVIDER, SOURCE, "mail-a#part-2");
    const result = upsertDocuments(db, [...split("mail-a", 5), ...split("mail-b", 2)]);
    expect(result.suppressedDocuments.map((document) => document.externalId).sort()).toEqual([
      "mail-a",
      "mail-a#part-2",
      "mail-a#part-3",
      "mail-a#part-4",
      "mail-a#part-5",
    ]);
    expect(result.acceptedDocumentCount).toBe(2);
    expect(stored()).toEqual(["mail-b", "mail-b#part-2", "mail-b/att/photo"]);
    expect(count("document_continuations")).toBe(2);
  });

  it("suppresses later parts pushed without their first part", () => {
    deleteDocumentForUser(db, PROVIDER, SOURCE, "mail-a");
    const later = split("mail-a", 6).slice(3);
    const result = upsertDocuments(db, later);
    expect(result.suppressedDocuments).toHaveLength(3);
    expect(stored().filter((id) => id.startsWith("mail-a"))).toEqual([]);
  });

  it("does not suppress a document that merely declares a continuation it cannot be part of", () => {
    deleteDocumentForUser(db, PROVIDER, SOURCE, "mail-a");
    // An unsound declaration is read as none, so this is a document of its
    // own under an id nobody deleted.
    const result = upsertDocuments(db, [
      plain("unrelated", { continuation: { of: "mail-a", part: 2, parts: 2 } }),
    ]);
    expect(result.suppressedDocuments).toEqual([]);
    expect(stored()).toContain("unrelated");
  });

  it("lets the whole return after a delete of this copy only", () => {
    const deleted = deleteDocumentForUser(db, PROVIDER, SOURCE, "mail-a#part-3", "", false);
    expect(deleted).toHaveLength(4);
    expect(tombstoned()).toEqual([]);
    const result = upsertDocuments(db, split("mail-a", 3));
    expect(result.suppressedDocuments).toEqual([]);
    expect(stored().filter((id) => id.startsWith("mail-a"))).toEqual([
      "mail-a",
      "mail-a#part-2",
      "mail-a#part-3",
    ]);
  });

  it("is scoped to the stream the document is in", () => {
    upsertDocuments(db, split("mail-a", 3), { streams: { [SOURCE]: "phone" } });
    deleteDocumentForUser(db, PROVIDER, SOURCE, "mail-a#part-2", "phone");
    expect(stored("phone")).toEqual([]);
    expect(stored().filter((id) => id.startsWith("mail-a"))).toHaveLength(4);
    // The other stream's copy is not suppressed.
    expect(upsertDocuments(db, split("mail-a", 3)).suppressedDocuments).toEqual([]);
    expect(
      upsertDocuments(db, split("mail-a", 3), { streams: { [SOURCE]: "phone" } })
        .suppressedDocuments,
    ).toHaveLength(3);
  });
});

describe("the owner's delete of a later part whose first part is not stored", () => {
  const OTHER_SOURCE = "synth-mail:archive";

  beforeEach(() => {
    upsertDocuments(db, [
      ...split("mail-a", 3),
      plain("mail-a/att/invoice"),
      plain("mail-a#part-2/att/photo"),
    ]);
    // The first part alone is gone: a supported state for a split whole.
    deleteDocumentsByIds(db, [idOf("mail-a")]);
    // The same ids in another stream and another source.
    upsertDocuments(db, split("mail-a", 3), { streams: { [SOURCE]: "phone" } });
    upsertDocuments(
      db,
      split("mail-a", 3, { sourceId: OTHER_SOURCE as DocumentInput["sourceId"] }),
    );
  });

  const here = (): string[] =>
    db
      .prepare<[string], string>(
        "SELECT external_id FROM documents WHERE source_id = ? AND stream_id = '' ORDER BY external_id",
      )
      .pluck()
      .all(SOURCE);

  const otherCopiesIntact = (): void => {
    expect(stored("phone")).toEqual(["mail-a", "mail-a#part-2", "mail-a#part-3"]);
    expect(
      db
        .prepare<[string], string>("SELECT external_id FROM documents WHERE source_id = ?")
        .pluck()
        .all(OTHER_SOURCE)
        .sort(),
    ).toEqual(["mail-a", "mail-a#part-2", "mail-a#part-3"]);
  };

  it("tombstones the whole's own id with every stored part and attachment", () => {
    deleteDocumentForUser(db, PROVIDER, SOURCE, "mail-a#part-2");
    expect(here()).toEqual([]);
    expect(tombstoned()).toEqual([
      "mail-a",
      "mail-a#part-2",
      "mail-a#part-2/att/photo",
      "mail-a#part-3",
      "mail-a/att/invoice",
    ]);
    otherCopiesIntact();
  });

  it("suppresses the whole replayed, rewritten as one part, or grown", () => {
    deleteDocumentForUser(db, PROVIDER, SOURCE, "mail-a#part-2");
    expect(upsertDocuments(db, split("mail-a", 3)).suppressedDocuments).toHaveLength(3);
    expect(upsertDocuments(db, [plain("mail-a")]).suppressedDocuments).toHaveLength(1);
    expect(upsertDocuments(db, split("mail-a", 6)).suppressedDocuments).toHaveLength(6);
    expect(
      upsertDocuments(db, [plain("mail-a/att/invoice"), plain("mail-a#part-4/att/scan")])
        .suppressedDocuments,
    ).toHaveLength(1);
    expect(here()).toEqual(["mail-a#part-4/att/scan"]);
    otherCopiesIntact();
  });

  it("keeps suppressing after the database is reopened", async () => {
    deleteDocumentForUser(db, PROVIDER, SOURCE, "mail-a#part-3");
    db.close();
    const { createDatabase } = await import("../db.js");
    db = createDatabase(dbPath);
    const result = upsertDocuments(db, [...split("mail-a", 4)]);
    expect(result.suppressedDocuments).toHaveLength(4);
    expect(here()).toEqual([]);
    otherCopiesIntact();
  });

  it("names only what is stored when only this copy goes", () => {
    deleteDocumentForUser(db, PROVIDER, SOURCE, "mail-a#part-2", "", false);
    expect(tombstoned()).toEqual([]);
    // The first part's attachment is no part of the stored whole.
    expect(here()).toEqual(["mail-a/att/invoice"]);
    expect(upsertDocuments(db, split("mail-a", 3)).suppressedDocuments).toEqual([]);
    otherCopiesIntact();
  });
});

describe("a whole stored over later parts left under its id", () => {
  it("removes the later parts when it is inserted declared whole", () => {
    upsertDocuments(db, [...split("mail-a", 3), ...split("mail-b", 2)]);
    // The first part alone is gone; its later parts are still stored.
    deleteDocumentsByIds(db, [idOf("mail-a")]);
    const orphans = [idOf("mail-a#part-2"), idOf("mail-a#part-3")].sort();

    const result = upsertDocuments(db, [whole("mail-a")]);
    expect(result.stalePartCascades?.flatMap((cascade) => cascade.documentIds).sort()).toEqual(
      orphans,
    );
    expect(stored()).toEqual(["mail-a", "mail-b", "mail-b#part-2"]);
    expect(count("document_continuations")).toBe(2);
  });

  it("keeps the later parts when it is inserted declaring no continuation", () => {
    upsertDocuments(db, [...split("mail-a", 3), ...split("mail-b", 2)]);
    deleteDocumentsByIds(db, [idOf("mail-a")]);

    const result = upsertDocuments(db, [plain("mail-a")]);
    expect(result.stalePartCascades).toBeUndefined();
    expect(stored()).toEqual([
      "mail-a",
      "mail-a#part-2",
      "mail-a#part-3",
      "mail-b",
      "mail-b#part-2",
    ]);
  });

  it("removes nothing when no part is stored under the inserted id", () => {
    upsertDocuments(db, split("mail-b", 2));
    const result = upsertDocuments(db, [plain("mail-a"), plain("mail-b#part-9")]);
    expect(result.stalePartCascades).toBeUndefined();
    expect(stored()).toEqual(["mail-a", "mail-b", "mail-b#part-2", "mail-b#part-9"]);
  });
});

describe("a producer that cannot split, writing over a split whole", () => {
  const SENTINEL = "zephyrine";
  const MESSAGES = Array.from(
    { length: 12 },
    (_, index) => `**08:${String(10 + index)}** host: message ${index + 1} of the day`,
  );
  const DAY = [...MESSAGES, `**09:00** guest: the ${SENTINEL} arrives at noon`].join("\n");
  const LIMIT = 200;

  /** What a source that splits writes: every part, declared. */
  function capable(body: string): DocumentInput[] {
    return renderTextParts({ externalId: "day", maxChars: LIMIT, body, header: () => "" }).map(
      (part) =>
        plain(part.externalId, {
          content: part.content,
          contentHash: `hash:${part.content}`,
          continuation: part.continuation,
        }),
    );
  }

  /** What an older producer writes: the body cut at its own limit, no continuation. */
  function legacy(body: string): DocumentInput {
    const content = body.slice(0, LIMIT);
    return plain("day", { content, contentHash: `hash:legacy:${content}` });
  }

  const found = (): string[] =>
    likeSearchDocuments(db, { query: SENTINEL, hiddenSourceIds: [], limit: 10 }).map(
      (row) => row.title,
    );

  it("keeps the later parts, and the last message searchable, through alternating writes", async () => {
    const split = capable(DAY);
    expect(split.length).toBeGreaterThan(2);
    const ids = split.map((document) => document.externalId);

    upsertDocuments(db, split);
    expect(stored()).toEqual(ids);
    expect(found()).toEqual([ids.at(-1)]);

    // The older producer rewrites the first part with a changed prefix. It
    // cannot say whether the whole shrank, so the later parts stay: the first
    // part holds its text and the later parts the last split rendering.
    expect(upsertDocuments(db, [legacy(`(edited) ${DAY}`)]).stalePartCascades).toBeUndefined();
    expect(stored()).toEqual(ids);
    expect(found()).toEqual([ids.at(-1)]);
    expect(
      db.prepare("SELECT content FROM documents WHERE external_id = 'day'").pluck().get(),
    ).toMatch(/^\(edited\) /);

    // The source that splits writes the whole again: one generation, same ids.
    upsertDocuments(db, capable(DAY));
    expect(stored()).toEqual(ids);
    expect(found()).toEqual([ids.at(-1)]);

    upsertDocuments(db, [legacy(DAY)]);
    db.close();
    const { createDatabase } = await import("../db.js");
    db = createDatabase(dbPath);
    expect(stored()).toEqual(ids);
    expect(found()).toEqual([ids.at(-1)]);

    // A smaller whole from the source that splits retires what it no longer has.
    const smaller = capable(DAY.slice(DAY.length - LIMIT - 40));
    expect(smaller).toHaveLength(2);
    upsertDocuments(db, smaller);
    expect(stored()).toEqual(["day", "day#part-2"]);
    expect(found()).toEqual(["day#part-2"]);
  });

  it("shrinks to one document only when the source that splits declares it whole", () => {
    upsertDocuments(db, capable(DAY));
    const short = `**09:00** guest: the ${SENTINEL} arrives at noon`;
    const [only] = capable(short);
    expect(only!.continuation).toEqual({ of: "day", part: 1, parts: 1 });
    expect(upsertDocuments(db, [only!]).stalePartCascades).toHaveLength(1);
    expect(stored()).toEqual(["day"]);
    expect(found()).toEqual(["day"]);

    // Once whole, an older producer's write is a plain rewrite of it.
    upsertDocuments(db, [legacy(MESSAGES.join("\n"))]);
    expect(stored()).toEqual(["day"]);
    expect(found()).toEqual([]);
  });
});

describe("a continuation this build cannot read", () => {
  // More parts than any build accepts, and a shape no build has declared.
  const TOO_MANY = { of: "mail-a", part: 1, parts: 1_000_000 };
  const UNKNOWN_SHAPE = { whole: "mail-a", index: 0 };

  function continuations(): string[] {
    return db
      .prepare<[], { external_id: string; part: number; parts: number }>(
        `SELECT d.external_id, c.part, c.parts FROM document_continuations c
           JOIN documents d ON d.id = c.document_id ORDER BY d.external_id`,
      )
      .all()
      .map((row) => `${row.external_id} ${row.part}/${row.parts}`);
  }

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    upsertDocuments(db, [...split("mail-a", 3), ...split("mail-b", 2)]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["with more parts than the limit", TOO_MANY],
    ["of an unknown shape", UNKNOWN_SHAPE],
    ["that is not an object", "part 1 of 3"],
  ])("leaves the later parts stored when the first part arrives %s", (_, continuation) => {
    const before = continuations();
    const result = upsertDocuments(
      db,
      prepareDocumentsForWrite([
        plain("mail-a", { content: "a new body", contentHash: "hash:new", continuation } as never),
      ]),
    );

    expect(result.acceptedDocumentCount).toBe(1);
    expect(result.stalePartCascades, "the later parts were queued for deletion").toBeUndefined();
    expect(stored()).toEqual([
      "mail-a",
      "mail-a#part-2",
      "mail-a#part-3",
      "mail-b",
      "mail-b#part-2",
    ]);
    expect(continuations(), "the stored whole was rewritten").toEqual(before);
    expect(
      db.prepare("SELECT content FROM documents WHERE external_id = 'mail-a'").pluck().get(),
      "the document itself was not stored",
    ).toBe("a new body");
  });

  it("leaves them stored when the unreadable declaration arrives with an unchanged body", () => {
    const before = continuations();
    const result = upsertDocuments(db, [plain("mail-a", { continuation: TOO_MANY })]);
    expect(result.stalePartCascades).toBeUndefined();
    expect(continuations()).toEqual(before);
    expect(stored()).toHaveLength(5);
  });

  it("leaves a later part recorded as one when it is the one that arrives unreadable", () => {
    const before = continuations();
    upsertDocuments(db, [plain("mail-a#part-2", { continuation: { ...TOO_MANY, part: 2 } })]);
    expect(continuations()).toEqual(before);
  });

  it("still takes the first part declared whole as a whole on its own", () => {
    const result = upsertDocuments(db, [whole("mail-a")]);
    expect(result.stalePartCascades?.flatMap((cascade) => cascade.documentIds)).toHaveLength(2);
    expect(stored()).toEqual(["mail-a", "mail-b", "mail-b#part-2"]);
  });

  it("is repaired by the next readable declaration", () => {
    upsertDocuments(db, [plain("mail-a", { continuation: TOO_MANY })]);
    const result = upsertDocuments(db, split("mail-a", 2));
    expect(result.stalePartCascades?.flatMap((cascade) => cascade.documentIds)).toHaveLength(1);
    expect(stored()).toEqual(["mail-a", "mail-a#part-2", "mail-b", "mail-b#part-2"]);
    expect(continuations()).toEqual([
      "mail-a 1/2",
      "mail-a#part-2 2/2",
      "mail-b 1/2",
      "mail-b#part-2 2/2",
    ]);
  });

  it("reports the problem as a count for the source, once, and names no document", () => {
    const warn = vi.mocked(console.warn);
    warn.mockClear();
    const source = "local-files:declaration-log";
    const broken = (externalId: string): DocumentInput =>
      plain(externalId, {
        sourceId: source as DocumentInput["sourceId"],
        continuation: { ...TOO_MANY, of: externalId },
      });

    upsertDocuments(db, prepareDocumentsForWrite([broken("chat-with-someone"), broken("other")]));
    upsertDocuments(db, prepareDocumentsForWrite([broken("chat-with-someone")]));

    const lines = warn.mock.calls.map((call) => call.join(" "));
    const said = lines.filter((line) => line.includes("without what"));
    expect(said, "the same problem was warned about on every push").toHaveLength(1);
    expect(said[0]).toContain(`Stored 2 documents of ${source} without what they declared`);
    expect(said[0]).toContain("continuation.part is not a position within continuation.parts");
    expect(lines.join("\n")).not.toContain("chat-with-someone");
  });
});

describe("retention", () => {
  it("an activity trace split into parts goes as one, with the other parts' cleanup queued", () => {
    upsertDocuments(db, [...split("trace", 3), plain("other")]);
    const base = idOf("trace");
    const later = [idOf("trace#part-2"), idOf("trace#part-3")].sort();
    expect(deleteDocumentForRetention(db, PROVIDER, SOURCE, "trace")).toBe(base);
    expect(stored()).toEqual(["other"]);
    expect(
      listPendingAbsenceCascades(db, 10).map((cascade) => [...cascade.documentIds].sort()),
    ).toEqual([later]);
    // While the retention tombstone stands, no part returns.
    expect(upsertDocuments(db, split("trace", 3)).suppressedDocuments).toHaveLength(3);
    completeDocumentRetention(db, PROVIDER, SOURCE, "trace");
    expect(upsertDocuments(db, split("trace", 3)).suppressedDocuments).toEqual([]);
  });

  it("queues nothing for a trace that is one document", () => {
    upsertDocuments(db, [plain("trace")]);
    expect(deleteDocumentForRetention(db, PROVIDER, SOURCE, "trace")).not.toBeNull();
    expect(listPendingAbsenceCascades(db, 10)).toEqual([]);
  });

  describe("by age", () => {
    const BEFORE = "2026-03-01T00:00:00.000Z";
    const OLD = "2026-02-01T08:00:00.000Z";
    const candidates = () =>
      currentStorageRetentionCandidates(
        db,
        SOURCE,
        BEFORE,
        db
          .prepare<[], { id: string; source_created_at: string }>(
            "SELECT id, source_created_at FROM documents ORDER BY external_id",
          )
          .all(),
      );

    it("removes an old document with every part, whatever each part's own date", () => {
      const parts = split("mail-old", 3, { sourceCreatedAt: OLD });
      // The last part carries a date inside the kept window.
      parts[2] = { ...parts[2]!, sourceCreatedAt: "2026-03-02T08:00:00.000Z" };
      upsertDocuments(db, [...parts, plain("mail-new")]);

      const page = candidates();
      // Only the first part stands for the whole.
      expect(page.map((row) => row.external_id)).toEqual(["mail-old"]);
      const removed = removeStorageRetentionCandidates(db, page, true);
      expect(removed.deleted).toBe(3);
      expect(removed.cascade?.documentIds).toHaveLength(3);
      expect(stored()).toEqual(["mail-new"]);
      // The tombstone on the document's own id covers its parts.
      expect(upsertDocuments(db, parts).suppressedDocuments).toHaveLength(3);
    });

    it("keeps an old later part while the document it continues is kept", () => {
      const parts = split("mail-kept", 2);
      parts[1] = { ...parts[1]!, sourceCreatedAt: OLD };
      upsertDocuments(db, parts);
      expect(candidates()).toEqual([]);
      expect(stored()).toEqual(["mail-kept", "mail-kept#part-2"]);
    });

    it("treats a later part whose first part is not stored as a document of its own", () => {
      upsertDocuments(db, split("mail-old", 2, { sourceCreatedAt: OLD }));
      deleteDocumentsByIds(db, [idOf("mail-old")]);
      const page = candidates();
      expect(page.map((row) => row.external_id)).toEqual(["mail-old#part-2"]);
      expect(removeStorageRetentionCandidates(db, page, false).deleted).toBe(1);
      expect(stored()).toEqual([]);
    });

    it("tombstones the whole's own id with a later part whose first part is not stored", () => {
      const parts = split("mail-old", 2, { sourceCreatedAt: OLD });
      upsertDocuments(db, parts);
      deleteDocumentsByIds(db, [idOf("mail-old")]);
      removeStorageRetentionCandidates(db, candidates(), true);
      expect(tombstoned()).toEqual(["mail-old", "mail-old#part-2"]);
      expect(upsertDocuments(db, split("mail-old", 3)).suppressedDocuments).toHaveLength(3);
      expect(stored()).toEqual([]);
    });
  });
});

describe("a snapshot of what the source holds", () => {
  const NOW = Date.parse("2026-04-01T00:00:00.000Z");

  beforeEach(() => {
    upsertDocuments(db, [...split("mail-a", 3), ...split("mail-b", 2), plain("note")]);
  });

  function snapshot(present: string[], now = NOW, claimedPartitions?: string[]) {
    const plan = computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, present, POLICY, {
      now,
      ...(claimedPartitions ? { claimedPartitions } : {}),
    });
    applySnapshotAbsencePlan(db, plan);
    return plan;
  }

  function absent(): string[] {
    return db
      .prepare<[], string>("SELECT external_id FROM document_absences ORDER BY external_id")
      .pluck()
      .all();
  }

  function sweep(documentIds: string[], now = NOW) {
    return sweepDueAbsences(db, documentIds, {
      minObservations: 1,
      dueBefore: now,
      now,
      deleteDocumentsByIds: deleteWholeDocumentsByIds,
    });
  }

  it("counts every part present when only the document they continue is named", () => {
    const plan = snapshot(["mail-a", "mail-b", "note"]);
    expect(plan.absentCount).toBe(0);
    expect(plan.mark).toEqual([]);
    expect(absent()).toEqual([]);
  });

  it("reads a source that names each part the same way", () => {
    const plan = snapshot([
      "mail-a",
      "mail-a#part-2",
      "mail-a#part-3",
      "mail-b",
      "mail-b#part-2",
      "note",
    ]);
    expect(plan.absentCount).toBe(0);
    expect(plan.missingCount).toBe(0);
  });

  it("marks every part absent with the document they continue", () => {
    const plan = snapshot(["mail-b", "note"]);
    expect(plan.absentCount).toBe(3);
    expect(absent()).toEqual(["mail-a", "mail-a#part-2", "mail-a#part-3"]);
  });

  it("does not let a named later part stand in for the document it continues", () => {
    snapshot(["mail-a#part-2", "mail-a#part-3", "mail-b", "note"]);
    expect(absent()).toEqual(["mail-a", "mail-a#part-2", "mail-a#part-3"]);
  });

  it("clears the parts' marks when the document they continue is named again", () => {
    snapshot(["mail-b", "note"]);
    const plan = snapshot(["mail-a", "mail-b", "note"], NOW + DAY_MS);
    expect(plan.clearCount).toBe(3);
    expect(absent()).toEqual([]);
  });

  it("judges a part in a claimed partition by the document it continues", () => {
    upsertDocuments(db, [
      ...split("book", 2, { partitionKey: "shelf/a" }),
      plain("leaflet", { partitionKey: "shelf/a" }),
      ...split("atlas", 2, { partitionKey: "shelf/b" }),
    ]);
    expect(snapshot(["book"], NOW, ["shelf/a"]).mark.map((mark) => mark.externalId)).toEqual([
      "leaflet",
    ]);
    expect(
      snapshot([], NOW + DAY_MS, ["shelf/b"])
        .mark.map((mark) => mark.externalId)
        .sort(),
    ).toEqual(["atlas", "atlas#part-2"]);
    // The unclaimed shelf's parts were never judged.
    expect(absent()).not.toContain("book#part-2");
  });

  it("sweeps the parts with the document they continue, due or not", () => {
    snapshot(["mail-b", "note"], NOW - DAY_MS);
    // Only the first part's absence is handed to the sweep.
    const batch = sweep([idOf("mail-a")]);
    expect(batch.deletedDocumentIds).toHaveLength(3);
    expect(batch.cascade?.documentIds).toHaveLength(3);
    expect(stored()).toEqual(["mail-b", "mail-b#part-2", "note"]);
    expect(absent()).toEqual([]);
  });

  it("never sweeps a later part while the document it continues stays", () => {
    snapshot(["mail-b", "note"], NOW - DAY_MS);
    const laterParts = [idOf("mail-a#part-2"), idOf("mail-a#part-3")];
    const batch = sweep(laterParts);
    expect(batch.deletedDocumentIds).toEqual([]);
    expect(batch.revoked).toBe(2);
    expect(stored()).toHaveLength(6);
    // Their rows are dropped so they do not come up due again and again; the
    // first part's own deadline still stands, and takes them with it.
    expect(absent()).toEqual(["mail-a"]);
    expect(sweep([idOf("mail-a")]).deletedDocumentIds).toHaveLength(3);
  });

  it("sweeps a later part whose first part is not stored on its own deadline", () => {
    deleteDocumentsByIds(db, [idOf("mail-b")]);
    snapshot(["mail-a", "note"], NOW - DAY_MS);
    expect(absent()).toEqual(["mail-b#part-2"]);
    expect(sweep([idOf("mail-b#part-2")]).deletedDocumentIds).toHaveLength(1);
    expect(stored()).toEqual(["mail-a", "mail-a#part-2", "mail-a#part-3", "note"]);
  });

  it("leaves documents that are not split to the ordinary rule", () => {
    snapshot(["mail-a", "mail-b"], NOW - DAY_MS);
    expect(absent()).toEqual(["note"]);
    expect(sweep([idOf("note")]).deletedDocumentIds).toHaveLength(1);
    expect(stored()).toHaveLength(5);
  });

  it("reads a restoring member's snapshot by the document each part continues", () => {
    const ids = ["mail-a", "mail-a#part-2", "mail-a#part-3", "note"];
    recordDeletionClaims(db, PROVIDER, SOURCE, "member-a", ids, 1);
    recordPresenceClaims(db, PROVIDER, SOURCE, "member-b", ids, 2);
    const policy = { config: {} };

    const naming = planRestorerSnapshot(db, PROVIDER, SOURCE, "member-b", ["mail-a"], policy);
    expect([...naming.named].sort()).toEqual(["mail-a", "mail-a#part-2", "mail-a#part-3"]);
    expect(naming.omitted).toEqual(["note"]);

    const omitting = planRestorerSnapshot(
      db,
      PROVIDER,
      SOURCE,
      "member-b",
      ["mail-a#part-2", "note"],
      policy,
    );
    expect(omitting.named).toEqual(["note"]);
    expect([...omitting.omitted].sort()).toEqual(["mail-a", "mail-a#part-2", "mail-a#part-3"]);

    // A tombstone for the document is a tombstone for its parts, not an omission.
    const deleting = planRestorerSnapshot(db, PROVIDER, SOURCE, "member-b", ["note"], policy, "", [
      "mail-a",
    ]);
    expect(deleting.omitted).toEqual([]);
  });
});
