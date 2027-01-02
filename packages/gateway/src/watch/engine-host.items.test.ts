// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The host, when a source's items declaration moves under a running watch.
 *
 * A source that starts declaring items moves the install's fingerprint for
 * every watch at once. Two things must both hold: a watch that reads whole
 * documents keeps running, because nothing it reads changed; and a watch with
 * an item node is held the moment the declaration it was checked against is
 * no longer the one the source makes.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";

import { runSchemaSetup } from "../data/schema.js";
import { WatchDefinitionStore } from "./definitions.js";
import { WatchEngineHost } from "./engine-host.js";
import { buildOntologySnapshot } from "./ontology.js";
import { WatchJournalStore } from "./store.js";
import { WatchTraceStore } from "./traces.js";
import { WriteLease } from "./write-lease.js";
import type { AnalyticsPort, JudgeProvider } from "@omnesis/watch";
import type { Db } from "../data/types.js";
import type { EncryptedSqliteDatabase } from "../sqlite-encryption.js";
import type { NewJournalEvent } from "./store.js";

const SELF = "0a1b2c3d-0000-4000-8000-000000000001";
const MAYA = "b3f2a9d4-0000-4000-8000-000000000002";
const DAY_ONE = "d2222222-0000-4000-8000-000000000001";
const DAY_TWO = "d2222222-0000-4000-8000-000000000002";

const CHAT = {
  documentTypes: ["chat-day"],
  personRoles: ["participant"],
  metadataFields: [{ path: "extra.channel", type: "string", description: "channel" }],
};
const ITEMS = {
  noun: "message",
  authored: true,
  threaded: true,
  flags: ["fromSelf", "mentionsSelf", "edited"],
};

let dir: string;
let db: Db;
let journal: WatchJournalStore;
let hostDb: EncryptedSqliteDatabase;
let definitions: WatchDefinitionStore;

function at(day: number, hour = 9): string {
  return new Date(Date.UTC(2026, 2, day, hour)).toISOString();
}

/** What `fictional-chat` declares, replacing whatever it declared before. */
function publish(profile: Record<string, unknown>): void {
  db.prepare(
    `INSERT INTO source_document_profiles (source_type, profile_json, published_at)
     VALUES ('fictional-chat', ?, 0)
       ON CONFLICT(source_type) DO UPDATE SET profile_json = excluded.profile_json`,
  ).run(JSON.stringify(profile));
}

/** A day of the chat landing on the journal. */
function chatDay(day: number, docId: string): NewJournalEvent {
  return {
    kind: "doc.event",
    occurredAt: at(day),
    observedAt: at(day),
    payload: {
      op: "created",
      docId,
      sourceId: "fictional-chat",
      providerId: "example",
      documentType: "chat-day",
      title: "Planning",
      semanticTime: at(day),
      changedFields: [],
      contentChanged: true,
      metadata: { extra: { channel: "planning" } },
      people: [
        { personId: MAYA, role: "participant", isSelf: false },
        { personId: SELF, role: "participant", isSelf: true },
      ],
    },
  };
}

/** One message of a day of the chat. */
function message(day: number, docId: string, itemId: string): NewJournalEvent {
  return {
    kind: "doc.item",
    occurredAt: at(day),
    observedAt: at(day),
    payload: {
      docId,
      sourceId: "fictional-chat",
      providerId: "example",
      documentType: "chat-day",
      title: "Planning",
      metadata: { extra: { channel: "planning" } },
      people: [{ personId: MAYA, role: "participant", isSelf: false }],
      item: {
        id: itemId,
        at: at(day),
        change: "added",
        author: { personId: MAYA, isSelf: false, name: "Maya Reeves", kind: "person" },
        flags: [],
        fingerprint: `f-${itemId}`,
        hasText: true,
      },
    },
  };
}

/** A watch on whole days of the chat. Procedural. */
function onDays(fingerprint: string): unknown {
  return {
    watch: {
      name: "chat-days",
      firing_policy: "stays_active",
      ontology_fingerprint: fingerprint,
      nodes: [
        {
          id: "day",
          type: "source.document_event",
          filter: { source: "fictional-chat", event: ["created"], documentType: "chat-day" },
          output_map: { doc_id: "$e.docId" },
        },
      ],
      sink: { input: "day", output_map: { doc_id: "$n.day.doc_id" } },
    },
  };
}

/** The same watch on whatever document the chat writes. */
function onAnyDocument(fingerprint: string): unknown {
  const dsl = onDays(fingerprint) as {
    watch: { nodes: { filter: { documentType?: string } }[] };
  };
  delete dsl.watch.nodes[0]!.filter.documentType;
  return dsl;
}

/** A watch on each message of the chat. Procedural. */
function onMessages(fingerprint: string, filter: Record<string, unknown> = {}): unknown {
  return {
    watch: {
      name: "chat-messages",
      firing_policy: "stays_active",
      ontology_fingerprint: fingerprint,
      nodes: [
        {
          id: "msg",
          type: "source.document_item",
          filter: { source: "fictional-chat", ...filter },
        },
      ],
      sink: { input: "msg" },
    },
  };
}

const NEVER_ASKED: JudgeProvider = {
  judge: () => {
    throw new Error("a procedural watch reached the judge");
  },
};

const NO_ANALYTICS: AnalyticsPort = {
  query: () => Promise.resolve({ rows: [], columns: [] } as never),
};

function host(options: { now?: () => number; onProfileRead?: () => void } = {}): WatchEngineHost {
  return new WatchEngineHost({
    db: hostDb,
    journal,
    definitions,
    analytics: NO_ANALYTICS,
    judge: NEVER_ASKED,
    recall: { score: () => 0 },
    traces: new WatchTraceStore(hostDb),
    writes: new WriteLease(),
    ontology: {
      db,
      analyticsDb: null,
      // Asked once per source each time the sources' profiles are read.
      semanticallyIndexed: () => {
        options.onProfileRead?.();
        return true;
      },
    },
    ...(options.now ? { now: options.now } : {}),
  });
}

async function fingerprint(): Promise<string> {
  const snapshot = await buildOntologySnapshot({
    db,
    analyticsDb: null,
    semanticallyIndexed: () => true,
  });
  return snapshot.fingerprint;
}

function addWatch(dsl: unknown, id = "w-1"): void {
  definitions.put({
    id,
    name: (dsl as { watch: { name: string } }).watch.name,
    status: "active",
    dsl,
    addedAt: at(1),
    fromSeq: 0,
    note: null,
    compileRunId: null,
    requestKey: null,
    referenceDigest: null,
  });
}

function stampOf(id: string): string {
  return (definitions.get(id)!.dsl as { watch: { ontology_fingerprint: string } }).watch
    .ontology_fingerprint;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-wv2-host-items-"));
  db = new Database(":memory:");
  runSchemaSetup(db);
  for (const [id, name, self] of [
    [MAYA, "Maya Reeves", 0],
    [SELF, "Self", 1],
  ] as const) {
    db.prepare(
      `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
       VALUES (?, ?, 'test', ?, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
    ).run(id, name, self);
  }
  // One document, so the corpus records which provider owns the source.
  db.prepare(
    `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
                            metadata, source_created_at, source_updated_at, ingested_at, updated_at)
     VALUES ('11111111-2222-4333-8444-555555555555', 'example', 'fictional-chat', 'seed', 'seed',
             '', 'h', '{}', ?, ?, ?, ?)`,
  ).run(at(1), at(1), at(1), at(1));
  journal = WatchJournalStore.open(join(dir, "watch.db"), null);
  hostDb = new Database(join(dir, "watch.db")) as unknown as EncryptedSqliteDatabase;
  hostDb.pragma("busy_timeout = 5000");
  definitions = new WatchDefinitionStore(hostDb);
});

afterEach(() => {
  hostDb.close();
  journal.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a watch on whole documents, when its source starts declaring items", () => {
  it("keeps running and is re-stamped, with nothing said to its owner", async () => {
    publish(CHAT);
    const before = await fingerprint();
    addWatch(onDays(before));
    // A pass first: what a watch is compared against is the surface its last
    // successful validation consulted.
    await host().evaluate();

    publish({ ...CHAT, items: ITEMS });
    const after = await fingerprint();
    expect(after, "the fixture did not move the fingerprint").not.toBe(before);

    journal.commit({ events: [chatDay(1, DAY_ONE)] });
    const result = await host().evaluate();

    expect(result.paused, "a source gaining items stopped a watch that reads no items").toBe(0);
    expect(result.firings, "the watch stopped seeing its documents").toBe(1);
    expect(definitions.get("w-1")?.status).toBe("active");
    expect(definitions.get("w-1")?.note).toBeNull();
    expect(stampOf("w-1"), "it was tolerated rather than re-stamped").toBe(after);
  });

  it("goes on running through every later change to the declaration", async () => {
    publish({ ...CHAT, items: ITEMS });
    addWatch(onDays(await fingerprint()));
    await host().evaluate();

    for (const [day, docId, items] of [
      [1, DAY_ONE, { ...ITEMS, threaded: false }],
      [2, DAY_TWO, { ...ITEMS, flags: ["fromSelf"] }],
    ] as const) {
      publish({ ...CHAT, items });
      journal.commit({ events: [chatDay(day, docId)] });
      const result = await host().evaluate();
      expect(result.paused).toBe(0);
      expect(result.firings).toBe(1);
    }
    expect(definitions.get("w-1")?.status).toBe("active");
    expect(stampOf("w-1")).toBe(await fingerprint());
  });

  it("is still held when something it does read moves in the same change", async () => {
    publish(CHAT);
    const before = await fingerprint();
    addWatch(onAnyDocument(before));
    await host().evaluate();

    // Items arrive together with a new document type: the first is nothing to
    // this watch, the second is one more thing it takes.
    publish({ ...CHAT, documentTypes: ["chat-day", "chat-week"], items: ITEMS });
    journal.commit({ events: [chatDay(1, DAY_ONE)] });
    const result = await host().evaluate();

    expect(result.paused, "the items declaration hid a real move of the source").toBe(1);
    expect(definitions.get("w-1")?.note).toContain("the ontology it reads has changed");
    expect(stampOf("w-1")).toBe(before);
  });
});

describe("a watch on items, when the declaration it reads moves", () => {
  it.each([
    ["loses a flag it does not name", { ...ITEMS, flags: ["fromSelf", "edited"] }],
    ["gains a flag", { ...ITEMS, flags: [...ITEMS.flags, "repliesToSelf"] }],
  ])("keeps running when the source %s", async (_label, changed) => {
    publish({ ...CHAT, items: ITEMS });
    addWatch(onMessages(await fingerprint()));
    await host().evaluate();

    publish({ ...CHAT, items: changed });
    journal.commit({ events: [message(1, DAY_ONE, "m-1")] });
    const result = await host().evaluate();

    expect(result).toMatchObject({ paused: 0, firings: 1 });
    expect(stampOf("w-1")).toBe(await fingerprint());
  });

  it.each([
    ["stops being threaded", { ...ITEMS, threaded: false }],
    ["counts something else as an item", { ...ITEMS, noun: "reply" }],
  ])("is held when the source %s, though it still validates", async (_label, changed) => {
    publish({ ...CHAT, items: ITEMS });
    const before = await fingerprint();
    addWatch(onMessages(before));
    journal.commit({ events: [message(1, DAY_ONE, "m-1")] });
    const first = await host().evaluate();
    expect(first.firings, "the item watch never ran, so the case proves nothing").toBe(1);

    publish({ ...CHAT, items: changed });
    expect(await fingerprint()).not.toBe(before);
    journal.commit({ events: [message(2, DAY_ONE, "m-2")] });
    const result = await host().evaluate();

    expect(result.paused, "a changed items declaration was re-stamped through").toBe(1);
    expect(result.firings).toBe(0);
    expect(definitions.get("w-1")?.status).toBe("paused");
    expect(definitions.get("w-1")?.note).toContain("the ontology it reads has changed");
    expect(definitions.get("w-1")?.note).not.toContain("no longer validates");
    expect(stampOf("w-1"), "a held watch lost the fingerprint it was approved against").toBe(
      before,
    );
  });

  it("is told it no longer validates when the source stops supporting what it asks", async () => {
    publish({ ...CHAT, items: ITEMS });
    addWatch(onMessages(await fingerprint(), { replyTo: "any" }));
    await host().evaluate();

    publish({ ...CHAT, items: { ...ITEMS, threaded: false } });
    journal.commit({ events: [message(1, DAY_ONE, "m-1")] });
    const result = await host().evaluate();

    expect(result.paused).toBe(1);
    expect(definitions.get("w-1")?.note).toContain("no longer validates");
  });

  it("keeps running when another source's declaration moves", async () => {
    publish({ ...CHAT, items: ITEMS });
    const before = await fingerprint();
    addWatch(onMessages(before));
    await host().evaluate();

    db.prepare(
      `INSERT INTO source_document_profiles (source_type, profile_json, published_at)
       VALUES ('fictional-journal', ?, 1)`,
    ).run(
      JSON.stringify({
        documentTypes: ["journal-day"],
        personRoles: [],
        metadataFields: [],
        items: { noun: "entry", authored: false, threaded: false, flags: [] },
      }),
    );
    const after = await fingerprint();
    expect(after).not.toBe(before);

    journal.commit({ events: [message(1, DAY_ONE, "m-1")] });
    const result = await host().evaluate();

    expect(result.paused).toBe(0);
    expect(result.firings).toBe(1);
    expect(stampOf("w-1")).toBe(after);
  });
});

describe("a watch accepted against a profile the engine has not read yet", () => {
  /**
   * One long-lived engine on a clock that never reaches its next scheduled
   * read of the sources' profiles, with a watch on whole documents so every
   * pass has something to evaluate.
   */
  async function running(): Promise<{ engine: WatchEngineHost; reads: () => number }> {
    let reads = 0;
    const clock = Date.UTC(2026, 2, 3, 12);
    const engine = host({ now: () => clock, onProfileRead: () => (reads += 1) });
    publish(CHAT);
    addWatch(onDays(await fingerprint()), "w-days");
    await engine.evaluate();
    expect(definitions.get("w-days")?.status).toBe("active");
    return { engine, reads: () => reads };
  }

  it("runs an item watch added right after its source gained items", async () => {
    const { engine } = await running();

    // The source's profile gains items and a watch is accepted against it,
    // both inside the interval at which the engine reads profiles.
    publish({ ...CHAT, items: ITEMS });
    const fresh = await fingerprint();
    addWatch(onMessages(fresh), "w-items");
    journal.commit({ events: [message(1, DAY_ONE, "m-1")] });
    const result = await engine.evaluate();

    expect(result.paused, "a valid watch was paused against a profile already replaced").toBe(0);
    expect(result.firings).toBe(1);
    expect(definitions.get("w-items")?.status).toBe("active");
    expect(definitions.get("w-items")?.note).toBeNull();
    expect(stampOf("w-items")).toBe(fresh);
    // The watch on whole documents meets the same profiles and carries on.
    expect(definitions.get("w-days")?.status).toBe("active");
    expect(stampOf("w-days")).toBe(fresh);
  });

  it("runs a replaced watch whose new definition reads the profile as it now stands", async () => {
    const { engine } = await running();
    publish({ ...CHAT, items: ITEMS });
    addWatch(onMessages(await fingerprint(), { replyTo: "any" }), "w-days");
    journal.commit({ events: [message(1, DAY_ONE, "m-1")] });

    const result = await engine.evaluate();
    expect(result.paused).toBe(0);
    expect(definitions.get("w-days")?.status).toBe("active");
  });

  it("pauses a watch that fails against the profiles as they stand", async () => {
    const { engine } = await running();
    // No profile gained items: the watch is wrong about the source, not early.
    addWatch(onMessages(await fingerprint()), "w-items");

    const result = await engine.evaluate();
    expect(result.paused).toBe(1);
    expect(definitions.get("w-items")?.status).toBe("paused");
    expect(definitions.get("w-items")?.note).toContain("ITEM_SOURCE_WITHOUT_ITEMS");
    expect(definitions.get("w-days")?.status).toBe("active");
  });

  it("goes on running a valid watch on the profiles it last read, until it reads them again", async () => {
    const { engine } = await running();
    publish({ ...CHAT, items: ITEMS });
    const approved = await fingerprint();
    addWatch(onMessages(approved), "w-items");
    journal.commit({ events: [message(1, DAY_ONE, "m-1")] });
    await engine.evaluate();

    publish({ ...CHAT, items: { ...ITEMS, threaded: false } });
    journal.commit({ events: [message(2, DAY_ONE, "m-2")] });
    // The engine's own reading is still the one with threaded items, so the
    // watch validates and runs until the engine next reads the profiles.
    expect((await engine.evaluate()).paused).toBe(0);
    expect(stampOf("w-items")).toBe(approved);
  });

  it("reads the profiles once more for a pass with failing watches, and not at all for one without", async () => {
    const { engine, reads } = await running();
    const settled = reads();
    await engine.evaluate();
    expect(reads(), "a pass of valid watches read the profiles again").toBe(settled);

    const current = await fingerprint();
    const afterFingerprint = reads();
    addWatch(onMessages(current), "w-a");
    addWatch(onMessages(current), "w-b");
    const result = await engine.evaluate();
    expect(result.paused).toBe(2);
    expect(reads() - afterFingerprint, "each failing watch read the profiles for itself").toBe(1);

    // Both are paused, so the next pass has nothing to re-check.
    const before = reads();
    await engine.evaluate();
    expect(reads()).toBe(before);
  });

  it("does not read the profiles twice in a pass that began by reading them", async () => {
    let reads = 0;
    publish(CHAT);
    // A new engine reads the profiles at the start of its first pass.
    addWatch(onMessages(await fingerprint()), "w-items");
    const engine = host({ onProfileRead: () => (reads += 1) });
    reads = 0;

    const result = await engine.evaluate();
    expect(result.paused).toBe(1);
    expect(reads).toBe(1);
  });
});

describe("two watches on one source that gains items", () => {
  it("re-stamps both, each against the surface it reads", async () => {
    publish(CHAT);
    const before = await fingerprint();
    addWatch(onDays(before), "w-days");
    addWatch(
      { watch: { ...(onDays(before) as { watch: object }).watch, name: "other" } },
      "w-other",
    );
    await host().evaluate();

    publish({ ...CHAT, items: ITEMS });
    const after = await fingerprint();
    journal.commit({ events: [chatDay(1, DAY_ONE)] });
    const result = await host().evaluate();

    expect(result.paused).toBe(0);
    expect(result.firings).toBe(2);
    expect(stampOf("w-days")).toBe(after);
    expect(stampOf("w-other")).toBe(after);
  });
});
