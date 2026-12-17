// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Trying a candidate before storing it.
 *
 * The properties worth pinning are the ones that make the answer trustworthy
 * rather than merely present: that it runs the *real* engine over the *real*
 * journal, so it cannot disagree with what the install would do; that it
 * leaves nothing behind; that it asks no model; and that it distinguishes
 * "nothing to evaluate" from "this catches nothing", which is the one pair a
 * pre-flight exists to tell apart and the one a single zero would conflate.
 *
 * Driven over a real journal store and a real ontology, because a stubbed
 * substrate would be testing the summariser rather than the answer.
 *
 * Fixture data is invented — no corpus content.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";

import {
  Ontology,
  type AnalyticsPort,
  type DocItemEvent,
  type DocumentItemNode,
  type ItemTextReader,
  type OntologyReads,
} from "@omnesis/watch";
import { bindingTokens } from "@omnesis/watch/journal";
import { runSchemaSetup } from "../data/schema.js";
import { openEncryptedSqlite } from "../sqlite-encryption.js";
import { buildOntologySnapshot } from "./ontology.js";
import { itemNounOf, perReadCeiling, preflight } from "./preflight.js";
import { WatchJournalStore } from "./store.js";
import {
  journalDocumentHistories,
  journalEventsAfter,
  journalReplayStart,
  type JournalReadHandle,
  type JournalReplayReader,
} from "./journal-document.js";
import type { Db } from "../data/types.js";
import type { NewJournalEvent } from "./store.js";

const ALICE = "b3f2a9d4-0000-4000-8000-000000000002";
const SELF = "0a1b2c3d-0000-4000-8000-000000000001";

let dir: string;
let db: Db;
let journal: WatchJournalStore;
let replayHandle: Database.Database;

function at(day: number): string {
  return new Date(Date.UTC(2026, 2, day, 9)).toISOString();
}

function mail(day: number, docId: string, title: string, from = ALICE): NewJournalEvent {
  return {
    kind: "doc.event",
    occurredAt: at(day),
    observedAt: at(day),
    payload: {
      op: "created",
      docId,
      sourceId: "gmail",
      providerId: "google",
      documentType: "email",
      title,
      semanticTime: at(day),
      changedFields: [],
      contentChanged: true,
      metadata: { extra: {} },
      people: [
        { personId: from, role: "sender", isSelf: false },
        { personId: SELF, role: "recipient", isSelf: true },
      ],
    },
  };
}

/** A candidate that takes every email Alice sends. Procedural — no judge. */
function fromAlice(fingerprint: string, person = ALICE): unknown {
  return {
    name: "alice-writes",
    firing_policy: "stays_active",
    ontology_fingerprint: fingerprint,
    nodes: [
      {
        id: "mail",
        type: "source.document_event",
        filter: {
          source: "gmail",
          event: ["created"],
          documentType: "email",
          people: [{ role: "sender", person }],
        },
        output_map: { doc_id: "$e.docId" },
      },
    ],
    sink: { input: "mail", output_map: { doc_id: "$n.mail.doc_id" } },
  };
}

const NO_ANALYTICS: AnalyticsPort = {
  query: () => Promise.resolve({ rows: [], columns: [] } as never),
};

/** A replay reader answering on `handle`, the way the gateway's io worker does. */
function replayOn(handle: JournalReadHandle): JournalReplayReader {
  return {
    start: (iso, floorSeq) => Promise.resolve(journalReplayStart(handle, iso, floorSeq)),
    page: (afterSeq, limit) => Promise.resolve(journalEventsAfter(handle, afterSeq, limit)),
  };
}

function deps(overrides: { canScore?: boolean; now?: () => number } = {}) {
  return {
    journal: {
      head: () => journal.head(),
      documentAt: (docId: string, atSeq: number) => journal.documentAt(docId, atSeq),
    },
    // A second, read-only connection, as the io worker holds.
    replay: replayOn(replayHandle),
    now: overrides.now ?? (() => Date.UTC(2026, 2, 20, 9)),
    ontology: async () =>
      Ontology.parse(
        await buildOntologySnapshot({ db, analyticsDb: null, semanticallyIndexed: () => true }),
      ),
    analytics: () => NO_ANALYTICS,
    recall: { score: () => 0 },
    canScore: () => overrides.canScore ?? true,
  };
}

async function fingerprint(): Promise<string> {
  return (await buildOntologySnapshot({ db, analyticsDb: null, semanticallyIndexed: () => true }))
    .fingerprint;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-preflight-"));
  db = new Database(":memory:") as unknown as Db;
  runSchemaSetup(db);
  db.prepare(
    `INSERT INTO source_document_profiles (source_type, profile_json, published_at)
     VALUES ('gmail', ?, 0)`,
  ).run(
    JSON.stringify({
      documentTypes: ["email"],
      personRoles: ["sender", "recipient"],
      metadataFields: [],
    }),
  );
  for (const [id, name, self] of [
    [ALICE, "Maya Reeves", 0],
    [SELF, "Self", 1],
  ] as const) {
    db.prepare(
      `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
       VALUES (?, ?, 'test', ?, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
    ).run(id, name, self);
  }
  db.prepare(
    `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
                            metadata, source_created_at, source_updated_at, ingested_at, updated_at)
     VALUES ('11111111-2222-4333-8444-555555555555', 'google', 'gmail', 'seed', 'seed', '', 'h',
             '{}', ?, ?, ?, ?)`,
  ).run(at(1), at(1), at(1), at(1));
  journal = WatchJournalStore.open(join(dir, "watch.db"), null);
  replayHandle = openEncryptedSqlite(join(dir, "watch.db"), { readonly: true });
});

afterEach(() => {
  replayHandle.close();
  journal.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("trying a candidate against the recent past", () => {
  it("estimates investigation cost behind a shadow decision without reading tools", async () => {
    journal.commit({ events: [mail(1, "d0000000-0000-4000-8000-000000000001", "one")] });
    const base = fromAlice(await fingerprint()) as { nodes: unknown[] };
    const result = await preflight(deps(), {
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: "score",
          type: "decision",
          question: "Is this a request?",
          labels: ["request", "other"],
          fire_when: "request >= 0.7",
          mode: "shadow",
          inputs: { mail: { role: "arm" } },
        },
        {
          id: "review",
          type: "llm",
          mode: "investigation",
          proposition: "The request is complete",
          output_schema: {},
          tools: ["search"],
          scope: { horizon: "7 days" },
          budget: { tool_calls: 2, tokens: 7000 },
          inputs: { score: { role: "arm" } },
          deadline: "1 day",
          on_collision: "reset",
        },
      ],
      sink: { input: "review" },
    } as never);
    expect(result.outcome).toBe("probed");
    if (result.outcome !== "probed") return;
    expect(result.report.firings).toBe(0);
    expect(result.report.nodes.map((n) => n.wouldAsk)).toEqual([0, 1, 1]);
    expect(result.report.nodes[2]?.diagnostics.join(" ")).toContain(
      "2 tool calls, 3 model calls and 7000 tokens",
    );
  });
  it("says how many events reached each node and how many it took up", async () => {
    // The whole question: a filter that admits nothing and a quiet week look
    // the same from a stored watch, and this is what separates them.
    journal.commit({
      events: [
        mail(1, "d0000000-0000-4000-8000-000000000001", "one"),
        mail(2, "d0000000-0000-4000-8000-000000000002", "two"),
      ],
    });

    const result = await preflight(deps(), fromAlice(await fingerprint()) as never);

    expect(result.outcome).toBe("probed");
    if (result.outcome !== "probed") return;
    expect(result.report.window.events).toBe(2);
    const node = result.report.nodes[0];
    expect(node?.nodeId).toBe("mail");
    expect(node?.evaluated).toBe(2);
    expect(node?.matched, "the candidate took up neither email").toBe(2);
    expect(result.report.firings).toBe(2);
  });

  it("reports a filter that admits nothing as nothing, against a window that was not empty", async () => {
    // The failure this exists to catch. Both numbers matter: zero of two says
    // the condition is wrong, zero of zero says nobody has looked yet.
    journal.commit({ events: [mail(1, "d0000000-0000-4000-8000-000000000001", "one")] });
    const nobody = "c0000000-0000-4000-8000-00000000dead";
    db.prepare(
      `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
       VALUES (?, 'Jamie Lopez', 'test', 0, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
    ).run(nobody);

    const result = await preflight(deps(), fromAlice(await fingerprint(), nobody) as never);

    expect(result.outcome).toBe("probed");
    if (result.outcome !== "probed") return;
    expect(result.report.window.events, "nothing was replayed, which is a different answer").toBe(
      1,
    );
    expect(result.report.nodes[0]?.matched).toBe(0);
    expect(result.report.nodes[0]?.diagnostics).toContain(
      "Structural filter admitted 0 arrival(s). First exclusions: participant (1)",
    );
    expect(result.report.firings).toBe(0);
  });

  it("leaves nothing behind — no cursor, no firing, no state", async () => {
    // A pre-flight that moved a cursor would consume the events it was asked
    // about, and the watch installed afterwards would never see them.
    journal.commit({ events: [mail(1, "d0000000-0000-4000-8000-000000000001", "one")] });
    const before = journal.head();

    await preflight(deps(), fromAlice(await fingerprint()) as never);

    expect(journal.head(), "the probe consumed the journal").toBe(before);
    // Where a real watch's state actually lives: the journal database, beside
    // the events. The engine builds its own in-memory store when none is
    // handed to it, so nothing should have appeared there at all.
    const state = new Database(join(dir, "watch.db"));
    try {
      const rows = state
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('watch_firings','consumer_cursor')",
        )
        .all() as unknown[];
      expect(rows, "the probe wrote runtime state").toEqual([]);
    } finally {
      state.close();
    }
  });

  it("refuses rather than answering when it cannot score", async () => {
    // `LiveRecall` answers 0 with no embedder, so every document would look far
    // below every threshold. A confident wrong answer is worse than none for a
    // diagnostic.
    journal.commit({ events: [mail(1, "d0000000-0000-4000-8000-000000000001", "one")] });
    const semantic = fromAlice(await fingerprint()) as { nodes: Array<Record<string, unknown>> };
    semantic.nodes[0]!.recall = { semantic: { query: "a parcel shipped", threshold: 0.4 } };

    const result = await preflight(deps({ canScore: false }), semantic as never);

    expect(result).toEqual({ outcome: "refused", refusal: { reason: "cannot-score" } });
  });

  it("separates an empty journal from a condition that catches nothing", async () => {
    // A fresh install's journal starts at the newest document rather than
    // replaying the corpus, so "nothing has happened yet" is a real state — and
    // it must not be reported as a verdict on the condition.
    const result = await preflight(deps(), fromAlice(await fingerprint()) as never);

    expect(result).toEqual({ outcome: "refused", refusal: { reason: "empty-journal" } });
  });

  it("refuses a candidate this install's ontology does not admit", async () => {
    // The same check the store does, for the same reason: a candidate that
    // does not hold cannot be evaluated, and the diagnostics say more than any
    // number would.
    journal.commit({ events: [mail(1, "d0000000-0000-4000-8000-000000000001", "one")] });
    const drifted = fromAlice("a-fingerprint-from-another-install") as { nodes: unknown[] };

    const result = await preflight(deps(), drifted as never);

    expect(result.outcome).toBe("refused");
    if (result.outcome !== "refused") return;
    expect(result.refusal.reason).toBe("invalid");
  });

  it("bounds the window it replays", async () => {
    journal.commit({
      events: Array.from({ length: 6 }, (_, i) =>
        mail(1, `d0000000-0000-4000-8000-00000000000${i}`, `mail ${i}`),
      ),
    });

    const result = await preflight(deps(), fromAlice(await fingerprint()) as never, { events: 3 });

    expect(result.outcome).toBe("probed");
    if (result.outcome !== "probed") return;
    expect(result.report.window.events).toBe(3);
  });
});

describe("a candidate that cannot run", () => {
  it("is reported as broken, not as catching nothing", async () => {
    // The worst answer a diagnostic can give. The engine contains a node
    // failure and pauses rather than throwing, so a candidate whose query will
    // not run comes back looking merely quiet — indistinguishable from one
    // whose condition is simply never met.
    journal.commit({ events: [mail(1, "d0000000-0000-4000-8000-000000000001", "one")] });
    const broken = {
      name: "broken-query",
      firing_policy: "stays_active",
      ontology_fingerprint: await fingerprint(),
      nodes: [
        {
          id: "mail",
          type: "source.document_event",
          filter: { source: "gmail", event: ["created"], documentType: "email" },
          output_map: { doc_id: "$e.docId" },
        },
        {
          id: "gate",
          type: "stateless.transform",
          inputs: { mail: { role: "arm" } },
          query: "SELECT (nonexistent_function($n.mail.doc_id)) AS fires",
        },
      ],
      sink: { input: "gate" },
    };

    // The analytics surface as an install with none has it — the shape the
    // production port takes when no analytics database is configured.
    const noAnalytics = {
      ...deps(),
      analytics: () => ({
        query: () => Promise.reject(new Error("no analytics database is configured")),
      }),
    };

    const result = await preflight(noAnalytics as never, broken as never);

    expect(result.outcome).toBe("probed");
    if (result.outcome !== "probed") return;
    expect(result.report.failed, "a broken candidate read as a quiet one").toBeDefined();
    expect(result.report.failed?.[0]?.nodeId).toBe("gate");
  });
});

describe("a watch that stops before the window does", () => {
  it("reports the span it ran over, not the span it was offered", async () => {
    // A `once_ever` watch retires when it fires. Reporting the read window
    // would describe its behaviour over a stretch it never saw, and any rate a
    // reader computed from it would be wrong by however long the tail was.
    journal.commit({
      events: [
        mail(1, "d0000000-0000-4000-8000-000000000001", "one"),
        mail(2, "d0000000-0000-4000-8000-000000000002", "two"),
        mail(3, "d0000000-0000-4000-8000-000000000003", "three"),
      ],
    });
    const once = fromAlice(await fingerprint()) as { firing_policy: string };
    once.firing_policy = "once_ever";

    const result = await preflight(deps(), once as never);

    expect(result.outcome).toBe("probed");
    if (result.outcome !== "probed") return;
    expect(result.report.window.offered).toBe(3);
    expect(result.report.window.events, "the window counted events it never saw").toBeLessThan(3);
    expect(result.report.window.ended).toBe("fired");
  });
});

describe("replaying over a span rather than over recent traffic", () => {
  /** Mail on each of thirty consecutive days, so a span has something to cut. */
  function aMonthOfMail(): void {
    journal.commit({
      events: Array.from({ length: 30 }, (_, i) =>
        mail(i + 1, `d1111111-0000-4000-8000-0000000000${String(i + 10)}`, `day ${i + 1}`),
      ),
    });
  }

  it("cuts the window on when the install SAW an event, not on when it claims to have happened", async () => {
    // A backfilled document carries a semantic time years out. Cutting on that
    // would pull a save-the-date dated next spring into "the last seven days"
    // and drop a message that really arrived this morning.
    journal.commit({
      events: [
        {
          ...mail(1, "d1111111-0000-4000-8000-0000000000f1", "claims to be from 2020"),
          occurredAt: new Date(Date.UTC(2020, 0, 1, 9)).toISOString(),
          observedAt: at(19),
        },
      ],
    });

    const result = await preflight(deps(), fromAlice(await fingerprint()) as never, { days: 7 });

    expect(result.outcome).toBe("probed");
    if (result.outcome !== "probed") return;
    // Observed two days ago, so it is in a seven-day window despite its
    // semantic time being six years out.
    expect(result.report.window.events).toBe(1);
  });

  it("reports the span it consumed, not the span it was asked for", async () => {
    // The reach denominator. Asked for a year against a journal holding a
    // month, a caller told "365" divides by the wrong number and calls a
    // healthy watch quiet.
    aMonthOfMail();

    const result = await preflight(deps(), fromAlice(await fingerprint()) as never, { days: 365 });

    expect(result.outcome).toBe("probed");
    if (result.outcome !== "probed") return;
    expect(result.report.window.daysRequested).toBe(365);
    // Milliseconds, because a rounded day count is a bad denominator: a window
    // of eleven hours would round to zero and a reach divided by it is
    // infinite. A month of fixture mail is well under a year.
    expect(result.report.window.observedMs).toBeGreaterThan(0);
    expect(result.report.window.observedMs).toBeLessThan(365 * 86_400_000);
  });

  it("leaves out what the span excludes", async () => {
    aMonthOfMail();

    const wide = await preflight(deps(), fromAlice(await fingerprint()) as never, { days: 365 });
    const narrow = await preflight(deps(), fromAlice(await fingerprint()) as never, { days: 5 });

    expect(wide.outcome).toBe("probed");
    expect(narrow.outcome).toBe("probed");
    if (wide.outcome !== "probed" || narrow.outcome !== "probed") return;
    expect(narrow.report.window.events).toBeLessThan(wide.report.window.events);
    expect(narrow.report.window.events).toBeGreaterThan(0);
  });

  it("says when the event backstop bound the run, not just that the span was short", async () => {
    // A shortfall means two opposite things — the install is younger than the
    // question, or the question was too big for one replay — and only one of
    // them is a reason to ask again differently.
    aMonthOfMail();

    const result = await preflight(deps(), fromAlice(await fingerprint()) as never, { days: 365 });

    expect(result.outcome).toBe("probed");
    if (result.outcome !== "probed") return;
    expect(result.report.window.truncated, "nothing was truncated here").toBeUndefined();
  });

  it("separates an empty window from an empty journal", async () => {
    // The state the operator was in for four days while their collector was
    // down: tens of thousands of events, and nothing at all in the last one.
    // Telling them the journal is empty sends them to the wrong subsystem.
    aMonthOfMail();

    const result = await preflight(
      { ...deps(), now: () => Date.UTC(2027, 0, 1) },
      fromAlice(await fingerprint()) as never,
      { days: 1 },
    );

    expect(result.outcome).toBe("refused");
    if (result.outcome !== "refused") return;
    expect(result.refusal.reason).toBe("empty-window");
    if (result.refusal.reason !== "empty-window") return;
    expect(result.refusal.head, "the refusal does not say the journal has events").toBeGreaterThan(
      0,
    );
  });

  it("leaves the journal exactly as long as it found it", async () => {
    // Read-only is the whole licence for pointing this at the live journal.
    // The engine is given no store, so it builds an in-memory one and leaves
    // no cursor, no live instance and no firing behind; this is the check that
    // the journal itself is untouched too.
    aMonthOfMail();
    const before = journal.count();
    const head = journal.head();

    await preflight(deps(), fromAlice(await fingerprint()) as never, { days: 365 });

    expect(journal.count()).toBe(before);
    expect(journal.head()).toBe(head);
    // And no runtime state was left for a watch that was never installed.
    expect(journal.getState("watch:preflight")).toBeNull();
  });
});

describe("a replay with a journal history reader", () => {
  it("reads the window's documents ahead and reports what the main-thread lookups report", async () => {
    const indexed = (day: number, docId: string): NewJournalEvent => ({
      kind: "doc.indexed",
      occurredAt: at(day),
      observedAt: at(day),
      payload: { docId, eventIndexedAt: at(day) },
    });
    const first = "d0000000-0000-4000-8000-000000000001";
    const second = "d0000000-0000-4000-8000-000000000002";
    journal.commit({
      events: [
        mail(1, first, "one"),
        indexed(1, first),
        mail(2, second, "two"),
        indexed(2, second),
      ],
    });
    const dsl = fromAlice(await fingerprint()) as { nodes: Record<string, unknown>[] };
    dsl.nodes[0]!.recall = { semantic: { query: "anything", threshold: 0.1 } };
    dsl.nodes[0]!.judge = {
      proposition: "it is about anything",
      output_schema: { because: "string" },
    };

    const onMain = await preflight(deps(), dsl as never);
    expect(onMain.outcome).toBe("probed");

    const asked: string[] = [];
    const reader = openEncryptedSqlite(join(dir, "watch.db"), { readonly: true });
    try {
      const readAhead = await preflight(
        {
          ...deps(),
          journal: {
            ...deps().journal,
            documentAt: () => {
              throw new Error("the replay read the journal for a document on the main thread");
            },
          },
          journalHistories: (requests) => {
            asked.push(...requests.map(({ docId, atSeq }) => `${docId}@${atSeq}`));
            return Promise.resolve(journalDocumentHistories(reader, requests));
          },
        },
        dsl as never,
      );
      expect(readAhead).toEqual(onMain);
      expect(asked).toEqual([`${first}@2`, `${second}@4`]);
    } finally {
      reader.close();
    }
  });
});

describe("historical bodies a replay could not read", () => {
  it("bounds what they could add on a watch with no state between events", async () => {
    journal.commit({
      events: [
        mail(1, "d0000000-0000-4000-8000-000000000011", "one"),
        mail(2, "d0000000-0000-4000-8000-000000000012", "two"),
      ],
    });
    const dsl = fromAlice(await fingerprint()) as { nodes: Record<string, unknown>[] };
    dsl.nodes[0]!.recall = {
      lexical: { terms: ["itinerary"], match: "token", exact: true },
    };
    const outcome = await preflight({ ...deps(), documentText: async () => null }, dsl as never);
    expect(outcome.outcome).toBe("probed");
    if (outcome.outcome !== "probed") return;
    expect(outcome.report.unavailableBodyRevisions).toBe(2);
    // Two unreadable reads, each adding at most one reach per node and one firing.
    expect(outcome.report.unavailableBodyCeiling).toBe(4);
  });

  it("leaves a watch that keeps state between events unbounded", () => {
    const stateless = {
      nodes: [
        { id: "mail", type: "source.document_event" },
        { id: "shape", type: "stateless.transform" },
      ],
    };
    expect(perReadCeiling(stateless as never)).toBe(3);
    expect(
      perReadCeiling({
        nodes: [...stateless.nodes, { id: "count", type: "stateful.threshold" }],
      } as never),
    ).toBeNull();
    // A model-judged node's instances can outlive the event, with or without
    // a collision policy or deadline.
    for (const check of [
      { id: "check", type: "llm", mode: "judge" },
      { id: "check", type: "llm", mode: "judge", on_collision: "spawn" },
    ]) {
      expect(perReadCeiling({ nodes: [...stateless.nodes, check] } as never)).toBeNull();
    }
  });
});

describe("the word a source uses for one of its items", () => {
  const node = (source: string | string[]): DocumentItemNode =>
    ({ id: "n", type: "source.document_item", filter: { source, changes: ["added"] } }) as never;
  const ontology = (nouns: Record<string, string | undefined>): OntologyReads =>
    ({
      sourceIds: () => Object.keys(nouns),
      source: (id: string) =>
        id in nouns
          ? { profile: nouns[id] === undefined ? {} : { items: { noun: nouns[id] } } }
          : undefined,
    }) as never;

  it("is the source's own noun, by exact id or through the type's accounts", () => {
    expect(itemNounOf(node("chat"), ontology({ chat: "message" }))).toBe("message");
    expect(
      itemNounOf(node("chat"), ontology({ "chat:maya": "message", "chat:jamie": "message" })),
    ).toBe("message");
    expect(itemNounOf(node(["chat", "notes"]), ontology({ chat: "note", notes: "note" }))).toBe(
      "note",
    );
  });

  it("is `item` when the sources disagree, declare none, or are unknown", () => {
    expect(itemNounOf(node(["chat", "notes"]), ontology({ chat: "message", notes: "note" }))).toBe(
      "item",
    );
    expect(itemNounOf(node("chat"), ontology({ chat: undefined }))).toBe("item");
    expect(itemNounOf(node("chat"), ontology({}))).toBe("item");
    // A longer id that merely starts with the same letters is another source.
    expect(itemNounOf(node("chat"), ontology({ chatter: "post" }))).toBe("item");
  });
});

describe("trying a candidate that reads items", () => {
  const DOC = "22222222-2222-4333-8444-555555555555";

  function message(
    minute: number,
    id: string,
    change: "added" | "edited" | "removed" = "added",
    fingerprint = `fp-${id}`,
  ): NewJournalEvent & { payload: DocItemEvent } {
    const when = new Date(Date.UTC(2026, 2, 10, 9, minute)).toISOString();
    return {
      kind: "doc.item",
      occurredAt: when,
      observedAt: when,
      payload: {
        docId: DOC,
        sourceId: "synth-chat",
        providerId: "synth",
        documentType: "chat",
        title: "Team chat, 10 March",
        contentHash: "hash-day",
        metadata: { extra: {} },
        people: [{ personId: ALICE, role: "participant", isSelf: false }],
        item: {
          id,
          at: when,
          change,
          author: { personId: ALICE, isSelf: false, name: "Maya Reeves", kind: "person" },
          flags: [],
          fingerprint,
          hasText: true,
        },
      },
    };
  }

  function chatWatch(fp: string, node: Record<string, unknown> = {}): unknown {
    return {
      name: "maya-mentions-the-invoice",
      firing_policy: "stays_active",
      ontology_fingerprint: fp,
      nodes: [
        {
          id: "messages",
          type: "source.document_item",
          filter: { source: "synth-chat", changes: ["added"] },
          output_map: { message: "$e.item.id" },
          ...node,
        },
      ],
      sink: { input: "messages", output_map: { message: "$n.messages.message" } },
    };
  }

  const WORDS: Record<string, string> = {
    "chat+g.us:3EB0/1": "The invoice is attached 🧾",
    "m-2": "See you at lunch",
    "m-3": "請款單 invoice שלום",
  };
  const reading: ItemTextReader = (request) => {
    const text = WORDS[request.event.item.id];
    return text === undefined ? null : { text, context: [] };
  };
  const RECALL = {
    recall: { lexical: { terms: ["invoice"], match: "token" } },
    judge: { proposition: "Someone mentions an invoice.", output_schema: {} },
  };

  beforeEach(() => {
    db.prepare(
      `INSERT INTO source_document_profiles (source_type, profile_json, published_at)
       VALUES ('synth-chat', ?, 0)`,
    ).run(
      JSON.stringify({
        documentTypes: ["chat"],
        personRoles: ["participant"],
        metadataFields: [],
        items: { noun: "message", authored: true, threaded: false, flags: [] },
      }),
    );
    db.prepare(
      `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
                              metadata, source_created_at, source_updated_at, ingested_at, updated_at)
       VALUES (?, 'synth', 'synth-chat', 'day', 'day', '', 'hash-day', '{}', ?, ?, ?, ?)`,
    ).run(DOC, at(10), at(10), at(10), at(10));
  });

  async function parsed(node: Record<string, unknown> = {}) {
    const { watchDslSchema } = await import("@omnesis/watch");
    return watchDslSchema.parse({ watch: chatWatch(await fingerprint(), node) }).watch;
  }

  it.each([
    ["another sender", "Jamie Lopez", "+15550100012", true],
    ["another number", "MAYA REEVES", "+15550100012", false],
    ["a rename", "Jamie Lopez", "+15550100011", false],
    ["missing identifiers", "Jamie Lopez", "", false],
  ] as const)(
    "checks one person against the original handles for %s",
    async (_, name, phone, ambiguous) => {
      function sent(minute: number, label: string, number: string): NewJournalEvent {
        const event = message(minute, "note-" + minute);
        return {
          ...event,
          payload: {
            ...event.payload,
            bindings: bindingTokens("synth-chat", [{ phones: [number] }], true),
            item: {
              ...event.payload.item,
              author: { personId: ALICE, isSelf: false, name: label, kind: "person" },
            },
          },
        };
      }
      journal.commit({ events: [sent(1, "Maya Reeves", "+15550100011"), sent(2, name, phone)] });
      const filter = { source: "synth-chat", changes: ["added"], author: { person: ALICE } };
      const result = await preflight(deps(), await parsed({ filter }), { events: 100 });
      if (result.outcome !== "probed") throw new Error("probe expected");
      expect(result.report.firings).toBe(2);
      expect(!!result.report.ambiguousItemAuthor).toBe(ambiguous);
      if (!ambiguous) return;
      const exact = await preflight(
        deps(),
        await parsed({
          filter: {
            ...filter,
            bind: { role: "item_author", kind: "phone", value: "+15550100011" },
          },
        }),
        { events: 100 },
      );
      if (exact.outcome !== "probed") throw new Error("exact probe expected");
      expect(exact.report.firings).toBe(1);
      expect(exact.report.ambiguousItemAuthor).toBeUndefined();
    },
  );

  it("counts messages, one per item event, and says so in the source's own noun", async () => {
    journal.commit({
      events: [
        mail(9, "33333333-2222-4333-8444-555555555555", "Not a chat"),
        message(1, "chat+g.us:3EB0/1"),
        message(2, "m-2"),
        message(3, "m-3"),
      ],
    });
    const result = await preflight(deps(), await parsed(), { events: 100 });
    expect(result.outcome).toBe("probed");
    if (result.outcome !== "probed") return;
    const [node] = result.report.nodes;
    expect(node).toMatchObject({ type: "source.document_item", matched: 3 });
    expect(result.report.firings).toBe(3);
    expect(node!.diagnostics).toContain(
      "this node is offered one event per message added, edited or removed, so its counts are messages, not documents",
    );
    expect(result.report).not.toHaveProperty("unavailableItems");
  });

  it("matches a recall arm on each message's own words and counts what would reach the judge", async () => {
    journal.commit({
      events: [message(1, "chat+g.us:3EB0/1"), message(2, "m-2"), message(3, "m-3")],
    });
    const result = await preflight({ ...deps(), itemText: reading }, await parsed(RECALL), {
      events: 100,
    });
    if (result.outcome !== "probed") throw new Error(JSON.stringify(result));
    const [node] = result.report.nodes;
    expect(node!.wouldAsk).toBe(2);
    expect(result.report.firings).toBe(0);
    expect(result.report.judgeGated).toBe(true);
    expect(node!.diagnostics).toContain(
      "2 message(s) reached the judge; a probe never asks a model, so nothing downstream of this node fired",
    );
    expect(node!.diagnostics).toContain(
      "its recall arm reads each message's own words as they stand now; a message edited or removed since it was written is skipped and counted as unavailable",
    );
  });

  it("counts the messages whose words are gone instead of reading them as misses", async () => {
    journal.commit({
      events: [
        message(1, "chat+g.us:3EB0/1"),
        message(2, "gone-1"),
        message(3, "gone-2"),
        message(4, "gone-2", "edited", "fp-gone-2-edited"),
      ],
    });
    const result = await preflight(
      { ...deps(), itemText: reading },
      await parsed({ ...RECALL, filter: { source: "synth-chat", changes: ["added", "edited"] } }),
      { events: 100 },
    );
    if (result.outcome !== "probed") throw new Error(JSON.stringify(result));
    expect(result.report.nodes[0]!.wouldAsk).toBe(1);
    // Two messages, three sets of words: the edit is its own fingerprint.
    expect(result.report.unavailableItems).toBe(3);
  });

  it("says a recall arm matched nothing because this host reads no item text", async () => {
    journal.commit({ events: [message(1, "chat+g.us:3EB0/1")] });
    const result = await preflight(deps(), await parsed(RECALL), { events: 100 });
    if (result.outcome !== "probed") throw new Error(JSON.stringify(result));
    const [node] = result.report.nodes;
    expect(node!.wouldAsk).toBe(0);
    expect(node!.diagnostics).toContain(
      "this host cannot read a message's words here, so its recall arm matched nothing; that is not evidence the watch would stay silent",
    );
  });

  it("refuses a semantic arm over items when nothing can score", async () => {
    journal.commit({ events: [message(1, "chat+g.us:3EB0/1")] });
    const semantic = {
      recall: { semantic: { query: "an invoice", threshold: 0.5 } },
      judge: { proposition: "Someone mentions an invoice.", output_schema: {} },
    };
    expect(await preflight(deps({ canScore: false }), await parsed(semantic))).toEqual({
      outcome: "refused",
      refusal: { reason: "cannot-score" },
    });
  });
});
