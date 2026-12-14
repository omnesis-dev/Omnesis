// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The store, opened over a file some earlier build left behind.
 *
 * This is constructed at boot, at module scope, with nothing above it catching
 * anything — so a statement that throws against an older table shape is not a
 * degraded start, it is a process that exits and a service that restarts into
 * the same throw. A fresh config dir cannot show it: `CREATE TABLE IF NOT
 * EXISTS` makes the new shape whole in one step, and only an install that has
 * booted before takes the path where a column arrives separately.
 */

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { WatchDefinitionStore } from "./definitions.js";
import type { EncryptedSqliteDatabase } from "../sqlite-encryption.js";
import type { StoredWatch } from "./definitions.js";

let db: EncryptedSqliteDatabase;

beforeEach(() => {
  db = new Database(":memory:") as unknown as EncryptedSqliteDatabase;
});

afterEach(() => {
  db.close();
});

/** The table as a build before the request key wrote it. */
function olderShape(): void {
  db.exec(`CREATE TABLE watch_defs (
    id             TEXT PRIMARY KEY,
    name           TEXT NOT NULL,
    status         TEXT NOT NULL,
    dsl_json       TEXT NOT NULL,
    added_at       TEXT NOT NULL,
    from_seq       INTEGER NOT NULL DEFAULT 0,
    note           TEXT,
    compile_run_id TEXT
  );`);
}

function watch(overrides: Partial<StoredWatch> = {}): StoredWatch {
  return {
    id: "w-1",
    name: "a-watch",
    status: "active",
    dsl: { watch: { name: "a-watch" } },
    addedAt: "2026-03-01T09:00:00.000Z",
    fromSeq: 0,
    note: null,
    compileRunId: null,
    requestKey: null,
    referenceDigest: null,
    ...overrides,
  };
}

describe("opening the store over a table an older build wrote", () => {
  it("adds what is missing rather than failing the boot", () => {
    olderShape();
    db.prepare(
      `INSERT INTO watch_defs (id, name, status, dsl_json, added_at, from_seq, note, compile_run_id)
       VALUES ('w-old', 'kept', 'active', '{"watch":{"name":"kept"}}', '2026-01-01T00:00:00.000Z', 0, NULL, NULL)`,
    ).run();

    const store = new WatchDefinitionStore(db);

    // The watch that was already there survives, with the new column reading
    // as the absence it is.
    expect(store.get("w-old")).toMatchObject({
      name: "kept",
      requestKey: null,
      referenceDigest: null,
      referenceEntries: null,
    });
  });

  it("persists per-entry surface digests and clears them when the definition is rewritten", () => {
    const store = new WatchDefinitionStore(db);
    store.put(watch({ id: "w-surface" }));
    const entries = [
      { key: "source:mail", kind: "source" as const, target: "mail", digest: "abc" },
    ];
    store.recordReferenceDigest("w-surface", "digest-1", entries);
    expect(store.get("w-surface")?.referenceDigest).toBe("digest-1");
    expect(store.get("w-surface")?.referenceEntries).toEqual(entries);

    store.put(watch({ id: "w-surface", name: "rewritten" }));
    expect(store.get("w-surface")?.referenceDigest).toBeNull();
    expect(store.get("w-surface")?.referenceEntries).toBeNull();
  });

  it("indexes the asker's key on that path too, not only on a fresh one", () => {
    // The index is what makes the key unique. Created alongside the table it
    // never runs on an upgraded install — and a uniqueness guarantee that
    // holds only on installs that have never booted is not one.
    olderShape();
    const store = new WatchDefinitionStore(db);
    store.put(watch({ id: "w-a", requestKey: "one-request" }));

    expect(() => store.put(watch({ id: "w-b", requestKey: "one-request" }))).toThrow(/UNIQUE/);
  });
});

describe("the watch an asker's own key installed", () => {
  it("is found again by that key, and nothing else is", () => {
    const store = new WatchDefinitionStore(db);
    store.put(watch({ id: "w-a", requestKey: "device-1\u0000one-request" }));
    store.put(watch({ id: "w-b", requestKey: null }));

    expect(store.findByRequestKey("device-1\u0000one-request")?.id).toBe("w-a");
    expect(store.findByRequestKey("device-2\u0000one-request")).toBeNull();
  });

  it("lets two watches carry no key at all", () => {
    // Most watches have none — an operator installing one is a person clicking
    // once, not a request that can be retried — and a unique index that
    // counted absences would allow exactly one of them on the install.
    const store = new WatchDefinitionStore(db);
    store.put(watch({ id: "w-a" }));

    expect(() => store.put(watch({ id: "w-b" }))).not.toThrow();
  });

  it("keeps the key when the watch is rewritten in place", () => {
    // A rewrite keeps the identity, and the key is how the asker finds it. An
    // update that dropped it would let the next retry compile a second watch.
    const store = new WatchDefinitionStore(db);
    store.put(watch({ id: "w-a", requestKey: "device-1\u0000one-request" }));
    store.put(watch({ id: "w-a", name: "renamed", requestKey: "device-1\u0000one-request" }));

    expect(store.findByRequestKey("device-1\u0000one-request")?.name).toBe("renamed");
  });
});

describe("a definition the gateway rewrote", () => {
  const ENTRIES = [
    {
      key: "source:fictional-chat",
      kind: "source" as const,
      target: "fictional-chat",
      digest: "d1",
    },
  ];

  function revise(
    store: WatchDefinitionStore,
    id: string,
    dsl: unknown,
    compileRunId: string | null = "run_new",
    at = "2026-03-02T09:00:00.000Z",
  ) {
    return store.revise({
      id,
      dsl,
      compileRunId,
      reason: "items",
      note: "It reads each message on its own.",
      at,
      referenceDigest: "surface-new",
      referenceEntries: ENTRIES,
    });
  }

  it("replaces the document, its compile and its surface, and nothing else", () => {
    const store = new WatchDefinitionStore(db);
    const before = watch({
      id: "w-1",
      status: "paused",
      note: "held by its owner",
      fromSeq: 41,
      compileRunId: "run_old",
      requestKey: "device-1\u0000one-request",
    });
    store.put(before);
    store.recordReferenceDigest("w-1", "surface-old", []);

    const revision = revise(store, "w-1", { watch: { name: "a-watch", nodes: ["rewritten"] } });

    expect(revision).toEqual({
      revision: 1,
      at: "2026-03-02T09:00:00.000Z",
      reason: "items",
      note: "It reads each message on its own.",
      compileRunId: "run_new",
      previousCompileRunId: "run_old",
    });
    expect(store.get("w-1")).toEqual({
      ...before,
      dsl: { watch: { name: "a-watch", nodes: ["rewritten"] } },
      compileRunId: "run_new",
      referenceDigest: "surface-new",
      referenceEntries: ENTRIES,
      revision,
    });
    expect(store.findByRequestKey("device-1\u0000one-request")?.revision).toEqual(revision);
    expect(store.list()[0]?.revision).toEqual(revision);
  });

  it("keeps the document it replaced, and counts a second rewrite after the first", () => {
    const store = new WatchDefinitionStore(db);
    store.put(watch({ id: "w-1", dsl: { watch: { name: "a-watch", n: 0 } }, compileRunId: null }));

    revise(store, "w-1", { watch: { name: "a-watch", n: 1 } }, "run_1");
    const second = revise(
      store,
      "w-1",
      { watch: { name: "a-watch", n: 2 } },
      null,
      "2026-03-03T09:00:00.000Z",
    );

    expect(second?.revision).toBe(2);
    expect(second?.previousCompileRunId).toBe("run_1");
    expect(store.revisions("w-1").map((r) => [r.revision, r.previousDsl, r.compileRunId])).toEqual([
      [1, { watch: { name: "a-watch", n: 0 } }, "run_1"],
      [2, { watch: { name: "a-watch", n: 1 } }, null],
    ]);
    // The watch carries only the latest.
    expect(store.get("w-1")?.revision?.revision).toBe(2);
    expect(store.get("w-1")?.compileRunId).toBeNull();
  });

  it("writes nothing for a watch that is not there", () => {
    const store = new WatchDefinitionStore(db);

    expect(revise(store, "w-gone", { watch: { name: "x" } })).toBeNull();
    expect(store.revisions("w-gone")).toEqual([]);
    expect(store.get("w-gone")).toBeNull();
  });

  it("reads as no revision on a watch nobody rewrote", () => {
    const store = new WatchDefinitionStore(db);
    store.put(watch({ id: "w-1" }));

    expect(store.get("w-1")?.revision).toBeNull();
    expect(store.revisions("w-1")).toEqual([]);
  });

  it("drops the revisions when the watch's author replaces the document", () => {
    // They describe a rewrite of a document that is no longer the one stored.
    const store = new WatchDefinitionStore(db);
    store.put(watch({ id: "w-1" }));
    store.put(watch({ id: "w-2" }));
    revise(store, "w-1", { watch: { name: "a-watch", n: 1 } });
    revise(store, "w-2", { watch: { name: "a-watch", n: 1 } });

    store.put(watch({ id: "w-1", name: "rewritten-by-its-author" }));

    expect(store.get("w-1")?.revision).toBeNull();
    expect(store.revisions("w-1")).toEqual([]);
    expect(store.get("w-2")?.revision?.revision).toBe(1);
  });

  it("ignores a revision handed to put, which only a rewrite may record", () => {
    const store = new WatchDefinitionStore(db);
    store.put(
      watch({
        id: "w-1",
        revision: {
          revision: 7,
          at: "2026-03-02T09:00:00.000Z",
          reason: "items",
          note: "invented",
          compileRunId: null,
          previousCompileRunId: null,
        },
      }),
    );

    expect(store.get("w-1")?.revision).toBeNull();
  });

  it("does not show a revision whose reason this build does not know", () => {
    const store = new WatchDefinitionStore(db);
    store.put(watch({ id: "w-1" }));
    revise(store, "w-1", { watch: { name: "a-watch", n: 1 } });
    db.prepare("UPDATE watch_definition_revisions SET reason = 'a-later-reason'").run();

    expect(store.get("w-1")?.revision).toBeNull();
    expect(store.revisions("w-1")).toEqual([]);
    // The watch itself is still read.
    expect(store.get("w-1")?.dsl).toEqual({ watch: { name: "a-watch", n: 1 } });
  });

  it("is created beside a table an older build wrote", () => {
    olderShape();
    db.prepare(
      `INSERT INTO watch_defs (id, name, status, dsl_json, added_at, from_seq, note, compile_run_id)
       VALUES ('w-old', 'kept', 'active', '{"watch":{"name":"kept"}}', '2026-01-01T00:00:00.000Z', 0, NULL, 'run_old')`,
    ).run();
    const store = new WatchDefinitionStore(db);

    expect(store.get("w-old")?.revision).toBeNull();
    expect(revise(store, "w-old", { watch: { name: "kept", n: 1 } })?.previousCompileRunId).toBe(
      "run_old",
    );
  });
});

describe("the record of automatic recompiles", () => {
  const attempt = (
    overrides: Partial<Parameters<WatchDefinitionStore["recordItemRecompile"]>[0]>,
  ) => ({
    watchId: "w-1",
    surfaceKey: "key-a",
    outcome: "failed" as const,
    detail: "timed-out",
    compileRunId: "run_1",
    at: "2026-03-02T09:00:00.000Z",
    ...overrides,
  });

  it("keeps one outcome per watch and key, and the first one stands", () => {
    const store = new WatchDefinitionStore(db);

    expect(store.recordItemRecompile(attempt({ outcome: "upgraded", detail: null }))).toBe(true);
    expect(store.recordItemRecompile(attempt({ outcome: "failed", detail: "error" }))).toBe(false);

    expect(store.itemRecompile("w-1", "key-a")).toEqual(
      attempt({ outcome: "upgraded", detail: null }),
    );
  });

  it("answers per key, so other item declarations are a different attempt", () => {
    const store = new WatchDefinitionStore(db);
    store.recordItemRecompile(attempt({}));

    expect(store.itemRecompile("w-1", "key-b")).toBeNull();
    expect(store.itemRecompile("w-2", "key-a")).toBeNull();
    expect(
      store.recordItemRecompile(
        attempt({ surfaceKey: "key-b", outcome: "unchanged", at: "2026-03-03T09:00:00.000Z" }),
      ),
    ).toBe(true);
    expect(store.itemRecompiles("w-1").map((a) => [a.surfaceKey, a.outcome])).toEqual([
      ["key-a", "failed"],
      ["key-b", "unchanged"],
    ]);
  });

  it("reads an outcome this build does not know as failed, so it still stops a retry", () => {
    const store = new WatchDefinitionStore(db);
    store.recordItemRecompile(attempt({}));
    db.prepare("UPDATE watch_item_recompiles SET outcome = 'a-later-outcome'").run();

    expect(store.itemRecompile("w-1", "key-a")?.outcome).toBe("failed");
  });

  it("goes with the watch when the watch is removed, and stays when it is replaced", () => {
    const store = new WatchDefinitionStore(db);
    store.put(watch({ id: "w-1" }));
    store.put(watch({ id: "w-2" }));
    store.recordItemRecompile(attempt({}));
    store.recordItemRecompile(attempt({ watchId: "w-2" }));
    store.revise({
      id: "w-1",
      dsl: { watch: { name: "a-watch", n: 1 } },
      compileRunId: null,
      reason: "items",
      note: "n",
      at: "2026-03-02T09:00:00.000Z",
      referenceDigest: "s",
      referenceEntries: [],
    });

    // A replaced document is still the same watch: its one attempt was made.
    store.put(watch({ id: "w-1", name: "rewritten-by-its-author" }));
    expect(store.itemRecompile("w-1", "key-a")).not.toBeNull();

    expect(store.remove("w-1")).toBe(true);
    expect(store.itemRecompile("w-1", "key-a")).toBeNull();
    expect(store.revisions("w-1")).toEqual([]);
    expect(store.itemRecompile("w-2", "key-a")).not.toBeNull();
    expect(store.remove("w-1")).toBe(false);
  });
});
