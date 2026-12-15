// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Recompiling a watch that reads whole documents on a source that has items.
 *
 * The compiler is a scripted function throughout: what is under test is which
 * watch is chosen, what is done with each answer a compile can give, and that
 * every answer but a proven replacement leaves the stored watch exactly as it
 * was. The definitions, the runtime's state and the journal are the real
 * stores, and where a case is about what the watch then does, the real host
 * evaluates it.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";

import { Ontology, validateWatch, WatchStateStore, watchDslSchema } from "@omnesis/watch";
import { runSchemaSetup } from "../data/schema.js";
import { WatchDefinitionStore } from "./definitions.js";
import { WatchEngineHost } from "./engine-host.js";
import { InFlightRequests } from "./in-flight-requests.js";
import {
  asTheSameWatch,
  carryPlanState,
  ITEM_RECOMPILE_NOTE,
  ITEM_REVISION_NOTE,
  ItemRecompiler,
  itemRecompileTask,
  itemPlanProblem,
  itemSurfaceKey,
  ITEM_REVERT_NOTE,
  PLAN_STATE_TABLES,
  recompilableRequest,
  revertItemRevision,
  survivingNodeIds,
} from "./item-recompile.js";
import { coveredOntology, firstPlainWrite, type ItemCoverage } from "./item-coverage.js";
import { buildOntologySnapshot } from "./ontology.js";
import { WatchJournalStore } from "./store.js";
import { watchSurfaceReading } from "./surface.js";
import { WatchTraceStore } from "./traces.js";
import { WriteLease } from "./write-lease.js";
import type { CompileRequest } from "./authoring.js";
import type { StoredWatch } from "./definitions.js";
import type { ItemRecompileDeps } from "./item-recompile.js";
import type { WatchDefinition } from "@omnesis/watch";
import type { Db } from "../data/types.js";
import type { EncryptedSqliteDatabase } from "../sqlite-encryption.js";
import type { NewJournalEvent } from "./store.js";

type CompileInput = Parameters<CompileRequest>[0];
type CompileResult = Awaited<ReturnType<CompileRequest>>;

const SELF = "0a1b2c3d-0000-4000-8000-000000000001";
const MAYA = "b3f2a9d4-0000-4000-8000-000000000002";
const DAY_ONE = "d3333333-0000-4000-8000-000000000001";

const REQUEST = "Tell me when Maya Reeves mentions the budget";
const HOUR = 60 * 60_000;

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
let nowMs: number;

function at(day: number, hour = 9): string {
  return new Date(Date.UTC(2026, 2, day, hour)).toISOString();
}

function publish(sourceType: string, profile: Record<string, unknown>): void {
  db.prepare(
    `INSERT INTO source_document_profiles (source_type, profile_json, published_at)
     VALUES (?, ?, 0)
       ON CONFLICT(source_type) DO UPDATE SET profile_json = excluded.profile_json`,
  ).run(sourceType, JSON.stringify(profile));
}

async function liveOntology(): Promise<Ontology> {
  return Ontology.parse(
    await buildOntologySnapshot({ db, analyticsDb: null, semanticallyIndexed: () => true }),
  );
}

/**
 * The watch a compile wrote before the source declared items: the request,
 * asked of a whole day of the chat.
 */
function onDays(
  fingerprint: string,
  more: Record<string, unknown> = {},
  source: string | string[] = "fictional-chat",
): unknown {
  return {
    watch: {
      name: "budget-talk",
      nl_query: REQUEST,
      firing_policy: "stays_active",
      ontology_fingerprint: fingerprint,
      nodes: [
        {
          id: "day",
          type: "source.document_event",
          filter: { source, event: ["created", "updated"], documentType: "chat-day" },
          recall: { semantic: { query: "the budget", threshold: 0.1 } },
          judge: {
            proposition: "Maya Reeves mentions the budget",
            output_schema: { because: "string" },
          },
        },
      ],
      sink: { input: "day" },
      ...more,
    },
  };
}

/**
 * What a compile answers once the source has items: the request, asked of each
 * message. It carries a name, an expiry and a delivery of the compiler's own,
 * none of which the stored watch has, and a fingerprint that is not the live
 * one.
 */
function onMessages(filter: Record<string, unknown> = {}): unknown {
  return {
    watch: {
      name: "a-name-the-compiler-chose",
      nl_query: `${REQUEST}\n\n${ITEM_RECOMPILE_NOTE}`,
      firing_policy: "once_ever",
      ontology_fingerprint: "whatever-the-compiler-was-shown",
      expires_at: "2031-01-01T00:00:00.000Z",
      delivery: { kind: "omnesis-notify", title: "The compiler's title" },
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

function compiled(document: unknown, compileRunId: string | null = "run-2"): CompileResult {
  return { status: "compiled", document, diagnostics: [], backtest: null, compileRunId };
}

function addWatch(dsl: unknown, more: Partial<StoredWatch> = {}): StoredWatch {
  const watch: StoredWatch = {
    id: "w-1",
    name: (dsl as { watch: { name: string } }).watch.name,
    status: "active",
    dsl,
    addedAt: at(1),
    fromSeq: 0,
    note: null,
    compileRunId: "run-1",
    requestKey: null,
    referenceDigest: "the-digest-of-its-last-validation",
    ...more,
  };
  definitions.put(watch);
  return watch;
}

/** The stored row and everything recorded beside it, as bytes. */
function everythingAbout(id: string): string {
  return JSON.stringify({
    row: hostDb.prepare<[string]>("SELECT * FROM watch_defs WHERE id = ?").get(id),
    revisions: definitions.revisions(id),
  });
}

function dslOf(id: string): { watch: Record<string, unknown> & { nodes: { type: string }[] } } {
  return definitions.get(id)!.dsl as {
    watch: Record<string, unknown> & { nodes: { type: string }[] };
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface Rig {
  readonly recompiler: ItemRecompiler;
  /** Every request a compile was asked for, in order. */
  readonly asked: CompileInput[];
  readonly inFlight: InFlightRequests;
  readonly writes: WriteLease;
  readonly passes: WriteLease;
}

/** A recompiler over the real stores, with `answer` as its compiler. */
function rig(
  answer: ((input: CompileInput) => Promise<CompileResult> | CompileResult) | null,
  overrides: Partial<ItemRecompileDeps> = {},
): Rig {
  const asked: CompileInput[] = [];
  const inFlight = new InFlightRequests();
  const writes = new WriteLease();
  const passes = new WriteLease();
  const compile: CompileRequest | undefined =
    answer === null
      ? undefined
      : async (input) => {
          asked.push(input);
          return answer(input);
        };
  const recompiler = new ItemRecompiler({
    definitions,
    db: hostDb,
    ontology: liveOntology,
    ...(compile ? { compile } : {}),
    inFlight,
    writes,
    betweenPasses: (work) => passes.run(work),
    now: () => nowMs,
    ...overrides,
  });
  return { recompiler, asked, inFlight, writes, passes };
}

/** One look, and whatever it started run to its end. */
async function look(recompiler: ItemRecompiler) {
  const tick = await recompiler.tick();
  await recompiler.settled();
  return tick;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-wv2-item-recompile-"));
  nowMs = Date.UTC(2026, 2, 10, 12);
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
  db.prepare(
    `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
                            metadata, source_created_at, source_updated_at, ingested_at, updated_at)
     VALUES ('11111111-2222-4333-8444-555555555555', 'example', 'fictional-chat', 'seed', 'seed',
             '', 'h', '{}', ?, ?, ?, ?)`,
  ).run(at(1), at(1), at(1), at(1));
  publish("fictional-chat", { ...CHAT, items: ITEMS });
  journal = WatchJournalStore.open(join(dir, "watch.db"), null);
  hostDb = new Database(join(dir, "watch.db")) as unknown as EncryptedSqliteDatabase;
  hostDb.pragma("busy_timeout = 5000");
  definitions = new WatchDefinitionStore(hostDb);
  // The runtime's tables, which the swap clears part of.
  WatchStateStore.on(hostDb);
});

afterEach(() => {
  hostDb.close();
  journal.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("which watch is recompiled", () => {
  it("is one whose text condition is asked of whole documents on a source with items", async () => {
    addWatch(onDays("stamp"));
    const { recompiler, asked } = rig(() => compiled(onMessages()));

    const tick = await recompiler.tick();
    expect(tick).toEqual({ started: "w-1", notRecompilable: 0, idle: false });
    await recompiler.settled();

    expect(asked).toHaveLength(1);
    // The owner's request, then what the gateway adds. The request comes first
    // and whole, so the compiler reads what was asked before what changed.
    expect(asked[0]!.request.startsWith(`${REQUEST}\n\n`)).toBe(true);
    expect(asked[0]!.request.endsWith(ITEM_RECOMPILE_NOTE)).toBe(true);
    expect(asked[0]!.replaces).toBe("w-1");
    expect(asked[0]!.authoredBy).toBe("operator");
    expect(asked[0]!.ontology.fingerprint).toBe((await liveOntology()).fingerprint);
  });

  it("is compiled as its asker when an integration installed it", async () => {
    addWatch(onDays("stamp"), { compileRunId: null, requestKey: "agent:budget-1" });
    const { recompiler, asked } = rig(() => compiled(onMessages()));
    await look(recompiler);
    expect(asked[0]!.authoredBy).toBe("integration");
  });

  it.each([
    [
      "its source declares no items",
      () => {
        publish("fictional-chat", CHAT);
        publish("fictional-journal", { ...CHAT, items: ITEMS });
        return onDays("stamp");
      },
    ],
    [
      "its document node has no text condition",
      () => {
        const dsl = onDays("stamp") as { watch: { nodes: Record<string, unknown>[] } };
        delete dsl.watch.nodes[0]!["recall"];
        delete dsl.watch.nodes[0]!["judge"];
        return dsl;
      },
    ],
    [
      "it listens only for deleted documents",
      () => {
        const dsl = onDays("stamp") as { watch: { nodes: { filter: { event: string[] } }[] } };
        dsl.watch.nodes[0]!.filter.event = ["deleted"];
        return dsl;
      },
    ],
    ["it already reads items", () => ({ watch: { ...(onMessages() as { watch: object }).watch } })],
    ["this build cannot parse it", () => ({ watch: { name: "from-a-newer-build", nodes: 7 } })],
  ])("leaves a watch alone when %s", async (_label, build) => {
    addWatch(build());
    const before = everythingAbout("w-1");
    const { recompiler, asked } = rig(() => compiled(onMessages()));

    const tick = await look(recompiler);

    expect(tick).toEqual({ started: null, notRecompilable: 0, idle: true });
    expect(asked).toHaveLength(0);
    expect(definitions.itemRecompiles("w-1")).toEqual([]);
    expect(everythingAbout("w-1")).toBe(before);
  });

  it.each(["paused", "retired"] as const)("leaves a %s watch alone", async (status) => {
    addWatch(onDays("stamp"), { status, note: "paused by its owner" });
    const { recompiler, asked } = rig(() => compiled(onMessages()));
    expect((await look(recompiler)).started).toBeNull();
    expect(asked).toHaveLength(0);
    expect(definitions.itemRecompiles("w-1")).toEqual([]);
  });

  it("does nothing at all on an install where no source declares items", async () => {
    publish("fictional-chat", CHAT);
    addWatch(onDays("stamp"));
    const { recompiler, asked } = rig(() => compiled(onMessages()));
    expect(await look(recompiler)).toEqual({ started: null, notRecompilable: 0, idle: true });
    expect(asked).toHaveLength(0);
  });

  it("names a source among several when only one of them has items", async () => {
    publish("fictional-journal", CHAT);
    addWatch(onDays("stamp", {}, ["fictional-journal", "fictional-chat"]));
    const { recompiler, asked } = rig(() => compiled(onMessages()));
    expect((await look(recompiler)).started).toBe("w-1");
    expect(asked).toHaveLength(1);
  });
});

describe("a recompile that produced a watch on items", () => {
  it("swaps the definition and keeps everything that is the watch's own", async () => {
    const stored = addWatch(
      onDays("stamp", {
        expires_at: "2027-06-01T00:00:00.000Z",
        delivery: { kind: "omnesis-notify", title: "Budget", body: "Maya brought it up." },
      }),
      { fromSeq: 41, requestKey: "agent:budget-1" },
    );
    const { recompiler } = rig(() => compiled(onMessages()));

    await look(recompiler);

    const after = definitions.get("w-1")!;
    // The watch.
    expect(after.id).toBe(stored.id);
    expect(after.name).toBe("budget-talk");
    expect(after.status).toBe("active");
    expect(after.note).toBeNull();
    expect(after.addedAt).toBe(stored.addedAt);
    expect(after.fromSeq, "the start of the watch moved").toBe(41);
    expect(after.requestKey).toBe("agent:budget-1");
    // What its owner chose, over what the compiler answered.
    const watch = dslOf("w-1").watch;
    expect(watch["name"]).toBe("budget-talk");
    expect(watch["nl_query"], "the gateway's note was stored as the owner's request").toBe(REQUEST);
    expect(watch["firing_policy"]).toBe("stays_active");
    expect(watch["expires_at"]).toBe("2027-06-01T00:00:00.000Z");
    expect(watch["delivery"]).toEqual({
      kind: "omnesis-notify",
      title: "Budget",
      body: "Maya brought it up.",
    });
    // The plan, which is the compiler's.
    expect(watch.nodes.map((node) => node.type)).toEqual(["source.document_item"]);
    expect(watch["ontology_fingerprint"]).toBe((await liveOntology()).fingerprint);
    expect(after.compileRunId, "the watch does not lead to the run that wrote its plan").toBe(
      "run-2",
    );
  });

  it("drops what the stored watch does not have rather than taking the compiler's", async () => {
    addWatch(onDays("stamp"));
    const { recompiler } = rig(() => compiled(onMessages()));
    await look(recompiler);
    const watch = dslOf("w-1").watch;
    expect(watch).not.toHaveProperty("expires_at");
    expect(watch).not.toHaveProperty("delivery");
  });

  it("is on record as a revision that leads to both compile runs", async () => {
    const stored = addWatch(onDays("stamp"));
    const { recompiler } = rig(() => compiled(onMessages()));
    await look(recompiler);

    // What the watch's read API spreads: the latest revision, on the watch.
    expect(definitions.get("w-1")!.revision).toEqual({
      revision: 1,
      at: new Date(nowMs).toISOString(),
      reason: "items",
      note: ITEM_REVISION_NOTE,
      compileRunId: "run-2",
      previousCompileRunId: "run-1",
    });
    expect(definitions.list().find((watch) => watch.id === "w-1")?.revision?.revision).toBe(1);
    // And the definition it replaced, kept whole.
    const [record] = definitions.revisions("w-1");
    expect(record?.previousDsl).toEqual(stored.dsl);
  });

  it("records the surface it was validated against, so the next pass does not hold it", async () => {
    addWatch(onDays("stamp"));
    const { recompiler } = rig(() => compiled(onMessages()));
    await look(recompiler);

    // What the next evaluation would compute for the document now stored.
    const after = definitions.get("w-1")!;
    const reading = watchSurfaceReading(after.dsl, await liveOntology());
    expect(validateWatch(after.dsl, reading).valid).toBe(true);
    expect(after.referenceDigest, "the old plan's surface was left on the new plan").toBe(
      reading.digest(),
    );
    expect(after.referenceEntries).toEqual(reading.surfaceEntries());
  });

  it("is recorded once and never looked at again", async () => {
    addWatch(onDays("stamp"));
    const { recompiler, asked } = rig(() => compiled(onMessages()));
    await look(recompiler);

    const key = itemSurfaceKey(watchDslSchema.parse(onDays("stamp")).watch, await liveOntology());
    expect(definitions.itemRecompiles("w-1")).toEqual([
      {
        watchId: "w-1",
        surfaceKey: key,
        outcome: "upgraded",
        detail: null,
        compileRunId: "run-2",
        at: new Date(nowMs).toISOString(),
      },
    ]);

    nowMs += 48 * HOUR;
    expect(await look(recompiler)).toEqual({ started: null, notRecompilable: 0, idle: true });
    expect(asked).toHaveLength(1);
  });

  it("is installed between evaluation passes and under the write lease", async () => {
    addWatch(onDays("stamp"));
    const held: string[] = [];
    const passes = new WriteLease();
    const writes = new WriteLease();
    const { recompiler } = rig(() => compiled(onMessages()), {
      writes: {
        run: <T>(work: () => Promise<T>) =>
          writes.run(async () => {
            held.push("write");
            return work();
          }),
      } as WriteLease,
      betweenPasses: (work) =>
        passes.run(async () => {
          held.push("between-passes");
          return work();
        }),
    });

    // A pass is running when the compile answers.
    const pass = deferred<void>();
    const running = passes.run(() => pass.promise);
    await recompiler.tick();
    // stability-ok: gives a wrong early action time to happen; a slow runner cannot fail the check below
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(dslOf("w-1").watch.nodes[0]!.type, "the plan was swapped under a running pass").toBe(
      "source.document_event",
    );

    pass.resolve();
    await running;
    await recompiler.settled();
    expect(dslOf("w-1").watch.nodes[0]!.type).toBe("source.document_item");
    expect(held).toEqual(["between-passes", "write"]);
  });
});

describe("a recompile that produced nothing to install", () => {
  const BROKEN: [string, () => Promise<CompileResult> | CompileResult, string, RegExp][] = [
    [
      "the compiler refuses",
      () => ({
        status: "refused",
        reasons: ["It cannot be told from the documents."],
        codes: ["UNWATCHABLE_SOURCE"] as never,
        compileRunId: "run-2",
      }),
      "failed",
      /^refused:UNWATCHABLE_SOURCE$/,
    ],
    [
      "the compile runs out of time",
      () => ({ status: "timed-out", compileRunId: "run-2" }),
      "failed",
      /^timed-out$/,
    ],
    [
      "the compile throws",
      () => Promise.reject(new Error("the backend closed the connection")),
      "failed",
      /^error$/,
    ],
    ["the answer is not a document", () => compiled(null), "failed", /^invalid:unparseable$/],
    [
      "the answer is a document this build cannot parse",
      () => compiled({ watch: { name: "x", nodes: "none" } }),
      "failed",
      /^invalid:unparseable$/,
    ],
    [
      "the answer still reads whole documents",
      () => compiled(onDays("whatever")),
      "unchanged",
      /^no-item-node$/,
    ],
    [
      "the answer asks for a flag the source does not declare",
      () => compiled(onMessages({ flags: { required: ["repliesToSelf"] } })),
      "failed",
      /^invalid:[A-Z_]+(,[A-Z_]+)*$/,
    ],
    [
      "the answer names a source that does not exist",
      () => {
        const document = onMessages() as { watch: { nodes: { filter: { source: string } }[] } };
        document.watch.nodes[0]!.filter.source = "nowhere";
        return compiled(document);
      },
      "failed",
      /^invalid:[A-Z_]+(,[A-Z_]+)*$/,
    ],
  ];

  it.each(BROKEN)(
    "leaves the watch byte-identical when %s, and does not ask again",
    async (_label, answer, outcome, detail) => {
      addWatch(onDays("stamp", { delivery: { kind: "omnesis-notify", title: "Budget" } }), {
        fromSeq: 41,
      });
      const before = everythingAbout("w-1");
      const { recompiler, asked } = rig(answer);

      await look(recompiler);

      expect(everythingAbout("w-1"), "a recompile that failed changed the watch").toBe(before);
      const attempts = definitions.itemRecompiles("w-1");
      expect(attempts).toHaveLength(1);
      expect(attempts[0]!.outcome).toBe(outcome);
      expect(attempts[0]!.detail).toMatch(detail);

      // Later looks, well past any wait: the same key is never attempted twice.
      for (let later = 0; later < 3; later += 1) {
        nowMs += 6 * HOUR;
        expect(await look(recompiler)).toEqual({ started: null, notRecompilable: 0, idle: true });
      }
      expect(asked, "a recorded attempt was made again").toHaveLength(1);
      expect(definitions.itemRecompiles("w-1")).toHaveLength(1);
      expect(everythingAbout("w-1")).toBe(before);
    },
  );

  it("is not asked again by a recompiler started after a restart", async () => {
    addWatch(onDays("stamp"));
    await look(rig(() => compiled(onDays("whatever"))).recompiler);

    const second = rig(() => compiled(onMessages()));
    expect((await look(second.recompiler)).started).toBeNull();
    expect(second.asked).toHaveLength(0);
    expect(dslOf("w-1").watch.nodes[0]!.type).toBe("source.document_event");
  });

  it("keeps the run a failed compile left behind", async () => {
    addWatch(onDays("stamp"));
    await look(rig(() => compiled(onDays("whatever"), "run-9")).recompiler);
    expect(definitions.itemRecompiles("w-1")[0]!.compileRunId).toBe("run-9");
    expect(
      definitions.get("w-1")!.compileRunId,
      "the watch was pointed at a run it does not run",
    ).toBe("run-1");
  });

  it("holds a wake's evidence as it was approved", async () => {
    // The stored plan's document node feeds nothing the sink reads, so a wake
    // was approved for it as carrying no documents. A plan that reads items
    // would carry them.
    const dsl = onDays("stamp", {
      delivery: { kind: "agent-wake", integration: "fictional-harness", instruction: "Look." },
      sink: { input: "nothing_here" },
    });
    addWatch(dsl);
    const before = everythingAbout("w-1");
    const { recompiler } = rig(() => compiled(onMessages()));

    await look(recompiler);

    expect(everythingAbout("w-1")).toBe(before);
    const [attempt] = definitions.itemRecompiles("w-1");
    expect(attempt).toMatchObject({ outcome: "failed", detail: "wake-evidence" });
  });
});

describe("a recompile that decided nothing", () => {
  it("records nothing while no model is assigned, and compiles once one is", async () => {
    addWatch(onDays("stamp"));
    const before = everythingAbout("w-1");
    let assigned = false;
    const { recompiler, asked } = rig(() =>
      assigned ? compiled(onMessages()) : { status: "no-model" },
    );

    await look(recompiler);
    await look(recompiler);
    expect(definitions.itemRecompiles("w-1")).toEqual([]);
    expect(everythingAbout("w-1")).toBe(before);

    assigned = true;
    await look(recompiler);
    expect(asked).toHaveLength(3);
    expect(definitions.itemRecompiles("w-1")[0]?.outcome).toBe("upgraded");
  });

  it("records nothing on an install with no compiler at all", async () => {
    addWatch(onDays("stamp"));
    const { recompiler } = rig(null);
    expect(await look(recompiler)).toEqual({ started: null, notRecompilable: 0, idle: true });
    expect(definitions.itemRecompiles("w-1")).toEqual([]);
  });

  it("records nothing for a compile that was withdrawn", async () => {
    addWatch(onDays("stamp"));
    const before = everythingAbout("w-1");
    const { recompiler } = rig(() => ({ status: "withdrawn", compileRunId: null }));
    await look(recompiler);
    expect(definitions.itemRecompiles("w-1")).toEqual([]);
    expect(everythingAbout("w-1")).toBe(before);
  });

  it.each([
    ["its owner paused it", () => definitions.setStatus("w-1", "paused", "paused by its owner")],
    ["its owner removed it", () => void definitions.remove("w-1")],
    [
      "its owner rewrote it",
      () => {
        const dsl = onDays("stamp") as { watch: { nodes: { judge: { proposition: string } }[] } };
        dsl.watch.nodes[0]!.judge.proposition = "Maya Reeves mentions next year's budget";
        addWatch(dsl, { compileRunId: "run-owner" });
      },
    ],
  ])("sets the answer aside when %s while it compiled", async (_label, meanwhile) => {
    addWatch(onDays("stamp"));
    const answer = deferred<CompileResult>();
    const { recompiler } = rig(() => answer.promise);

    await recompiler.tick();
    meanwhile();
    const before = definitions.get("w-1") === null ? null : everythingAbout("w-1");
    answer.resolve(compiled(onMessages()));
    await recompiler.settled();

    if (before === null) expect(definitions.get("w-1")).toBeNull();
    else expect(everythingAbout("w-1"), "a watch its owner changed was replaced").toBe(before);
    expect(definitions.itemRecompiles("w-1")).toEqual([]);
  });

  it("is attempted again once the watch runs again", async () => {
    addWatch(onDays("stamp"));
    const first = deferred<CompileResult>();
    let answers = 0;
    const { recompiler, asked } = rig(() => {
      answers += 1;
      return answers === 1 ? first.promise : compiled(onMessages());
    });

    await recompiler.tick();
    definitions.setStatus("w-1", "paused", "paused by its owner");
    first.resolve(compiled(onMessages()));
    await recompiler.settled();
    expect(await look(recompiler), "a paused watch was recompiled").toMatchObject({
      started: null,
    });

    definitions.setStatus("w-1", "active", null);
    await look(recompiler);
    expect(asked).toHaveLength(2);
    expect(dslOf("w-1").watch.nodes[0]!.type).toBe("source.document_item");
  });

  it("is not set aside by a re-stamp, which changes no definition", async () => {
    addWatch(onDays("stamp"));
    const answer = deferred<CompileResult>();
    const { recompiler } = rig(() => answer.promise);

    await recompiler.tick();
    definitions.restamp("w-1", "a-later-stamp");
    answer.resolve(compiled(onMessages()));
    await recompiler.settled();

    expect(dslOf("w-1").watch.nodes[0]!.type).toBe("source.document_item");
  });
});

describe("a watch written by hand", () => {
  it.each([
    ["with no request", {}],
    ["with a description but no record of a compile", { nl_query: REQUEST }],
  ])("is recorded once as not recompilable, %s", async (_label, more) => {
    const dsl = onDays("stamp") as { watch: Record<string, unknown> };
    delete dsl.watch["nl_query"];
    Object.assign(dsl.watch, more);
    addWatch(dsl, { compileRunId: null, requestKey: null });
    const before = everythingAbout("w-1");
    const { recompiler, asked } = rig(() => compiled(onMessages()));

    expect(await look(recompiler)).toEqual({ started: null, notRecompilable: 1, idle: true });
    expect(await look(recompiler)).toEqual({ started: null, notRecompilable: 0, idle: true });

    expect(asked, "a watch nobody compiled was sent to the compiler").toHaveLength(0);
    expect(everythingAbout("w-1")).toBe(before);
    const attempts = definitions.itemRecompiles("w-1");
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      outcome: "not-recompilable",
      detail: "not-compiled",
      compileRunId: null,
    });
  });

  it("is recorded even where nothing can compile, and does not hold up one that can be", async () => {
    const byHand = onDays("stamp") as { watch: Record<string, unknown> };
    delete byHand.watch["nl_query"];
    addWatch(byHand, { id: "w-hand", compileRunId: null });
    addWatch(onDays("stamp"), { id: "w-compiled" });
    const { recompiler, asked } = rig(() => compiled(onMessages()));

    expect(await look(recompiler)).toEqual({
      started: "w-compiled",
      notRecompilable: 1,
      idle: false,
    });
    expect(asked[0]!.replaces).toBe("w-compiled");
    expect(definitions.itemRecompiles("w-hand")[0]?.outcome).toBe("not-recompilable");
  });
});

describe("one at a time, in the background", () => {
  it("starts one compile, returns, and starts the next only when it has ended", async () => {
    addWatch(onDays("stamp"), { id: "w-1" });
    addWatch(onDays("stamp"), { id: "w-2", name: "second" });
    const answers = [deferred<CompileResult>(), deferred<CompileResult>()];
    const { recompiler, asked, inFlight } = rig(() => answers[asked.length - 1]!.promise);

    const first = await recompiler.tick();
    expect(first.started).not.toBeNull();
    expect(inFlight.size, "the recompile is not among the compiles a stop drains").toBe(1);

    // Looks while it runs start nothing and say they are not idle.
    for (let again = 0; again < 3; again += 1) {
      expect(await recompiler.tick()).toEqual({ started: null, notRecompilable: 0, idle: false });
    }
    // stability-ok: gives a wrong early action time to happen; a slow runner cannot fail the check below
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(asked).toHaveLength(1);

    answers[0]!.resolve(compiled(onMessages()));
    await recompiler.settled();
    expect(inFlight.size).toBe(0);

    const second = await recompiler.tick();
    expect(second.started).not.toBeNull();
    expect(second.started).not.toBe(first.started);
    answers[1]!.resolve(compiled(onMessages()));
    await recompiler.settled();

    expect(asked.map((input) => input.replaces).sort()).toEqual(["w-1", "w-2"]);
    expect(dslOf("w-1").watch.nodes[0]!.type).toBe("source.document_item");
    expect(dslOf("w-2").watch.nodes[0]!.type).toBe("source.document_item");
    expect(await look(recompiler)).toMatchObject({ started: null, idle: true });
  });

  it("waits out a fault before spending another watch's attempt", async () => {
    addWatch(onDays("stamp"), { id: "w-1" });
    addWatch(onDays("stamp"), { id: "w-2", name: "second" });
    let down = true;
    const { recompiler, asked } = rig(() =>
      down ? { status: "timed-out", compileRunId: null } : compiled(onMessages()),
    );

    await look(recompiler);
    expect(asked).toHaveLength(1);
    down = false;

    nowMs += 30 * 60_000;
    expect(await look(recompiler), "the next watch was tried during the outage").toMatchObject({
      started: null,
    });
    expect(asked).toHaveLength(1);

    nowMs += 31 * 60_000;
    expect((await look(recompiler)).started).not.toBeNull();
    expect(asked).toHaveLength(2);
    // One spent its attempt on the outage; the other was recompiled.
    const outcomes = ["w-1", "w-2"].map((id) => definitions.itemRecompiles(id)[0]?.outcome).sort();
    expect(outcomes).toEqual(["failed", "upgraded"]);
  });

  it("does not wait after a compiler's own no", async () => {
    addWatch(onDays("stamp"), { id: "w-1" });
    addWatch(onDays("stamp"), { id: "w-2", name: "second" });
    const { recompiler, asked } = rig(() => compiled(onDays("whatever")));
    await look(recompiler);
    await look(recompiler);
    expect(asked).toHaveLength(2);
  });
});

describe("the Watches gate and a stopping gateway", () => {
  it("starts nothing while Watches is off", async () => {
    addWatch(onDays("stamp"));
    let on = false;
    const { recompiler, asked } = rig(() => compiled(onMessages()), { enabled: () => on });

    expect(await look(recompiler)).toEqual({ started: null, notRecompilable: 0, idle: true });
    expect(asked).toHaveLength(0);
    expect(definitions.itemRecompiles("w-1")).toEqual([]);

    on = true;
    expect((await look(recompiler)).started).toBe("w-1");
  });

  it("records no hand-written watch while Watches is off", async () => {
    const dsl = onDays("stamp") as { watch: Record<string, unknown> };
    delete dsl.watch["nl_query"];
    addWatch(dsl, { compileRunId: null });
    const { recompiler } = rig(() => compiled(onMessages()), { enabled: () => false });
    await look(recompiler);
    expect(definitions.itemRecompiles("w-1")).toEqual([]);
  });

  it("installs nothing when Watches is turned off while it compiled", async () => {
    addWatch(onDays("stamp"));
    const before = everythingAbout("w-1");
    let on = true;
    const answer = deferred<CompileResult>();
    const { recompiler } = rig(() => answer.promise, { enabled: () => on });

    await recompiler.tick();
    on = false;
    answer.resolve(compiled(onMessages()));
    await recompiler.settled();

    expect(everythingAbout("w-1")).toBe(before);
    expect(definitions.itemRecompiles("w-1")).toEqual([]);
  });

  it("starts nothing once the gateway is stopping", async () => {
    addWatch(onDays("stamp"));
    const { recompiler, asked, inFlight } = rig(() => compiled(onMessages()));
    inFlight.close();
    expect(await look(recompiler)).toEqual({ started: null, notRecompilable: 0, idle: true });
    expect(asked).toHaveLength(0);
  });

  it.each([
    [
      "answers",
      (answer: ReturnType<typeof deferred<CompileResult>>) =>
        answer.resolve(compiled(onMessages())),
    ],
    [
      "is cut off",
      (answer: ReturnType<typeof deferred<CompileResult>>) =>
        answer.reject(new Error("the gateway is restarting")),
    ],
  ])("decides nothing about a compile that %s after the stop began", async (_label, end) => {
    addWatch(onDays("stamp"));
    const before = everythingAbout("w-1");
    const answer = deferred<CompileResult>();
    const { recompiler, inFlight } = rig(() => answer.promise);

    await recompiler.tick();
    inFlight.close();
    end(answer);
    await recompiler.settled();

    expect(everythingAbout("w-1")).toBe(before);
    expect(definitions.itemRecompiles("w-1"), "a stop spent the watch's one attempt").toEqual([]);
    expect(inFlight.size).toBe(0);
  });
});

describe("a watch on a source whose producers do not all write items", () => {
  const COVERED: ItemCoverage = { covered: true, lastPlainMs: 0 };
  const PLAIN_AT = Date.UTC(2026, 2, 9, 8);
  const UNCOVERED: ItemCoverage = { covered: false, lastPlainMs: PLAIN_AT };

  it("is not recompiled, and nothing is recorded, while one of them writes plain documents", async () => {
    addWatch(onDays("stamp"));
    const before = everythingAbout("w-1");
    const { recompiler, asked } = rig(() => compiled(onMessages()), {
      coverage: () => UNCOVERED,
    });
    expect(await look(recompiler)).toEqual({ started: null, notRecompilable: 0, idle: true });
    expect(asked).toHaveLength(0);
    expect(definitions.itemRecompiles("w-1")).toEqual([]);
    expect(everythingAbout("w-1")).toBe(before);
  });

  it("is recompiled once they all do, under a key that names the last plain write", async () => {
    addWatch(onDays("stamp"));
    let coverage = UNCOVERED;
    const { recompiler, asked } = rig(() => compiled(onMessages()), {
      coverage: () => coverage,
    });
    await look(recompiler);
    expect(asked).toHaveLength(0);

    coverage = { covered: true, lastPlainMs: PLAIN_AT };
    await look(recompiler);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.ontology.source("fictional-chat")?.profile.items).toEqual(ITEMS);
    const [attempt] = definitions.itemRecompiles("w-1");
    expect(attempt?.outcome).toBe("upgraded");
    const watch = watchDslSchema.parse(onDays("stamp")).watch;
    const ontology = await liveOntology();
    expect(attempt?.surfaceKey).toBe(itemSurfaceKey(watch, ontology, () => coverage));
    expect(attempt?.surfaceKey).not.toBe(itemSurfaceKey(watch, ontology));
  });

  it("offers the compiler no items on a source it names that is not covered", async () => {
    publish("fictional-journal", { ...CHAT, items: { ...ITEMS, noun: "entry" } });
    addWatch(
      onDays((await liveOntology()).fingerprint, {}, ["fictional-chat", "fictional-journal"]),
    );
    const { recompiler, asked } = rig(() => compiled(onMessages()), {
      coverage: (type) => (type === "fictional-chat" ? COVERED : UNCOVERED),
    });
    await look(recompiler);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.ontology.source("fictional-chat")?.profile.items).toEqual(ITEMS);
    expect(asked[0]!.ontology.source("fictional-journal")?.profile.items).toBeUndefined();
  });

  it("leaves the watch as it was when a producer wrote plain documents while it compiled", async () => {
    addWatch(onDays("stamp"));
    const before = everythingAbout("w-1");
    let coverage = COVERED;
    const { recompiler } = rig(
      () => {
        coverage = UNCOVERED;
        return compiled(onMessages());
      },
      { coverage: () => coverage },
    );
    await look(recompiler);
    expect(everythingAbout("w-1")).toBe(before);
    expect(definitions.itemRecompiles("w-1")).toMatchObject([
      { outcome: "failed", detail: "uncovered" },
    ]);
  });

  it("leaves the watch as it was when the answer stops reading a source it read", async () => {
    publish("fictional-mail", { ...CHAT });
    addWatch(onDays((await liveOntology()).fingerprint, {}, ["fictional-chat", "fictional-mail"]));
    const before = everythingAbout("w-1");
    const { recompiler } = rig(() => compiled(onMessages()), { coverage: () => COVERED });
    await look(recompiler);
    expect(everythingAbout("w-1")).toBe(before);
    expect(definitions.itemRecompiles("w-1")).toMatchObject([
      { outcome: "failed", detail: "dropped-source" },
    ]);
  });

  it("finds a plan usable only when its item nodes read covered sources and it drops none", async () => {
    publish("fictional-mail", { ...CHAT });
    const ontology = await liveOntology();
    const covered = coveredOntology(ontology, () => COVERED);
    const uncovered = coveredOntology(ontology, () => UNCOVERED);
    const previous = watchDslSchema.parse(
      onDays("s", {}, ["fictional-chat", "fictional-mail"]),
    ).watch;
    const messages = watchDslSchema.parse(onMessages()).watch;
    const both = watchDslSchema.parse({
      watch: {
        ...(onMessages() as { watch: Record<string, unknown> }).watch,
        nodes: [
          { id: "msg", type: "source.document_item", filter: { source: "fictional-chat" } },
          {
            id: "mail",
            type: "source.document_event",
            filter: { source: "fictional-mail", event: ["created"] },
          },
          {
            id: "any",
            type: "stateless.or",
            inputs: { msg: { role: "arm" }, mail: { role: "arm" } },
          },
        ],
        sink: { input: "any" },
      },
    }).watch;
    expect(itemPlanProblem(previous, both, covered)).toBeNull();
    expect(itemPlanProblem(previous, messages, covered)).toBe("dropped-source");
    expect(itemPlanProblem(previous, both, uncovered)).toBe("uncovered");
  });
});

describe("the key an attempt is recorded under", () => {
  const watch = () => watchDslSchema.parse(onDays("stamp")).watch;

  it("holds through a move of the ontology that leaves the items alone", async () => {
    const before = await liveOntology();
    publish("fictional-ledger", {
      documentTypes: ["receipt"],
      personRoles: [],
      metadataFields: [],
    });
    publish("fictional-chat", {
      ...CHAT,
      metadataFields: [
        ...CHAT.metadataFields,
        { path: "extra.topic", type: "string", description: "topic" },
      ],
      items: ITEMS,
    });
    const after = await liveOntology();

    expect(after.fingerprint).not.toBe(before.fingerprint);
    expect(itemSurfaceKey(watch(), after)).toBe(itemSurfaceKey(watch(), before));
  });

  it("moves when the items declaration does", async () => {
    const before = itemSurfaceKey(watch(), await liveOntology());
    publish("fictional-chat", { ...CHAT, items: { ...ITEMS, threaded: false } });
    expect(itemSurfaceKey(watch(), await liveOntology())).not.toBe(before);
  });

  it("does not read the declarations of sources the watch does not name", async () => {
    const before = itemSurfaceKey(watch(), await liveOntology());
    publish("fictional-journal", { ...CHAT, items: { ...ITEMS, noun: "entry" } });
    expect(itemSurfaceKey(watch(), await liveOntology())).toBe(before);
  });

  it("is the same whichever order a watch names its sources in", async () => {
    publish("fictional-journal", { ...CHAT, items: { ...ITEMS, noun: "entry" } });
    const ontology = await liveOntology();
    const one = watchDslSchema.parse(
      onDays("s", {}, ["fictional-chat", "fictional-journal"]),
    ).watch;
    const other = watchDslSchema.parse(
      onDays("s", {}, ["fictional-journal", "fictional-chat"]),
    ).watch;
    expect(itemSurfaceKey(one, ontology)).toBe(itemSurfaceKey(other, ontology));
  });

  it("lets a watch be attempted once more when its source's declaration changes", async () => {
    addWatch(onDays("stamp"));
    let answers = 0;
    const { recompiler, asked } = rig(() => {
      answers += 1;
      return answers === 1 ? compiled(onDays("whatever")) : compiled(onMessages());
    });

    await look(recompiler);
    await look(recompiler);
    expect(asked).toHaveLength(1);

    // An unrelated move starts nothing.
    publish("fictional-ledger", {
      documentTypes: ["receipt"],
      personRoles: [],
      metadataFields: [],
    });
    await look(recompiler);
    expect(asked).toHaveLength(1);

    publish("fictional-chat", {
      ...CHAT,
      items: { ...ITEMS, flags: [...ITEMS.flags, "repliesToSelf"] },
    });
    await look(recompiler);
    expect(asked).toHaveLength(2);
    expect(
      definitions
        .itemRecompiles("w-1")
        .map((attempt) => attempt.outcome)
        .sort(),
    ).toEqual(["unchanged", "upgraded"]);
  });
});

/**
 * The tables of the runtime's state that belong to the watch, whichever plan
 * it runs: what it has said, where it has read to, whether it is running and
 * how much of the day's allowance it has spent.
 */
const WATCH_STATE_TABLES = [
  "watch_firings",
  "watch_deliveries",
  "consumer_cursor",
  "watch_state",
  "delivery_counts",
  "wake_counts",
];

/** A plan with these nodes, as the runtime reads one. */
function plan(nodes: unknown[], sink: string): WatchDefinition {
  return watchDslSchema.parse({
    watch: {
      name: "budget-talk",
      nl_query: REQUEST,
      firing_policy: "stays_active",
      ontology_fingerprint: "any",
      nodes,
      sink: { input: sink },
    },
  }).watch;
}

const MAIL_NODE = {
  id: "mail",
  type: "source.document_event",
  filter: { source: "fictional-mail", event: ["created", "updated"], documentType: "email" },
  recall: { lexical: { terms: ["budget"], match: "token" } },
  judge: { proposition: "The email is about the budget", output_schema: { because: "string" } },
};
const DAY_NODE = {
  id: "day",
  type: "source.document_event",
  filter: { source: "fictional-chat", event: ["created", "updated"], documentType: "chat-day" },
  recall: { semantic: { query: "the budget", threshold: 0.1 } },
  judge: { proposition: "Maya Reeves mentions the budget", output_schema: { because: "string" } },
};
const MESSAGE_NODE = {
  id: "msg",
  type: "source.document_item",
  filter: { source: "fictional-chat" },
};
const either = (...inputs: string[]) => ({
  id: "any",
  type: "stateless.or",
  inputs: Object.fromEntries(inputs.map((input) => [input, { role: "arm" }])),
});

describe("which nodes a new plan has as the old one did", () => {
  it("is a node with the same id and the same definition", () => {
    const before = plan([MAIL_NODE, DAY_NODE, either("mail", "day")], "any");
    const after = plan([MAIL_NODE, MESSAGE_NODE, either("mail", "msg")], "any");
    expect([...survivingNodeIds(before, after)]).toEqual(["mail"]);
  });

  it("is not a node whose definition moved under the same id", () => {
    const moved = { ...MAIL_NODE, recall: { lexical: { terms: ["invoice"], match: "token" } } };
    expect([...survivingNodeIds(plan([MAIL_NODE], "mail"), plan([moved], "mail"))]).toEqual([]);
  });

  it("is not a node the compiler gave another id", () => {
    const renamed = { ...MAIL_NODE, id: "email" };
    expect([...survivingNodeIds(plan([MAIL_NODE], "mail"), plan([renamed], "email"))]).toEqual([]);
  });

  it("is not a node that reads, at any distance, from one that changed", () => {
    const relay = { id: "relay", type: "stateless.or", inputs: { any: { role: "arm" } } };
    const before = plan([MAIL_NODE, DAY_NODE, either("mail", "day"), relay], "relay");
    const moved = { ...DAY_NODE, recall: { semantic: { query: "the budget", threshold: 0.5 } } };
    const after = plan([MAIL_NODE, moved, either("mail", "day"), relay], "relay");
    expect([...survivingNodeIds(before, after)]).toEqual(["mail"]);
  });

  it("is every node of a plan that did not change, whatever order its fields are in", () => {
    const { judge, recall, ...rest } = MAIL_NODE;
    const reordered = { judge, recall, ...rest };
    expect(Object.keys(reordered)).not.toEqual(Object.keys(MAIL_NODE));
    const before = plan([MAIL_NODE, DAY_NODE, either("mail", "day")], "any");
    const after = plan([DAY_NODE, reordered, either("day", "mail")], "any");
    expect([...survivingNodeIds(before, after)].sort()).toEqual(["any", "day", "mail"]);
  });
});

describe("what a replaced plan leaves behind", () => {
  const columnsOf = (table: string) =>
    hostDb.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string }[];
  const count = (table: string, watchId: string, nodeId?: string) =>
    (
      hostDb
        .prepare(
          `SELECT COUNT(*) AS n FROM ${table} WHERE watch_id = ?${nodeId === undefined ? "" : " AND node_id = ?"}`,
        )
        .get(...(nodeId === undefined ? [watchId] : [watchId, nodeId])) as { n: number }
    ).n;

  /** One row in every per-watch table, for each of these nodes where the table has one. */
  function fill(watchId: string, nodeIds: readonly string[]): void {
    for (const table of [...PLAN_STATE_TABLES, ...WATCH_STATE_TABLES]) {
      const columns = columnsOf(table);
      const perNode = columns.some((column) => column.name === "node_id");
      for (const nodeId of perNode && PLAN_STATE_TABLES.includes(table as never)
        ? nodeIds
        : ["x"]) {
        const values = columns.map((column) =>
          column.name === "watch_id"
            ? watchId
            : column.name === "node_id"
              ? nodeId
              : /INT|REAL/i.test(column.type)
                ? 1
                : "x",
        );
        hostDb
          .prepare(
            `INSERT INTO ${table} (${columns.map((column) => column.name).join(", ")})
             VALUES (${columns.map(() => "?").join(", ")})`,
          )
          .run(...values);
      }
    }
  }

  it("classifies every table the runtime keeps per watch", () => {
    // A table the runtime gains has to be put on one side or the other: left
    // unlisted, a replaced plan's rows in it would be read by the new plan.
    const fresh = new Database(":memory:");
    WatchStateStore.on(fresh as unknown as EncryptedSqliteDatabase);
    const perWatch = (
      fresh.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[]
    )
      .map((table) => table.name)
      .filter((name) =>
        (fresh.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).some(
          (column) => column.name === "watch_id",
        ),
      );
    fresh.close();

    expect([...PLAN_STATE_TABLES, ...WATCH_STATE_TABLES].sort()).toEqual(perWatch.sort());
    expect(PLAN_STATE_TABLES.filter((table) => WATCH_STATE_TABLES.includes(table))).toEqual([]);
  });

  it("clears every node's rows for that watch, and nothing else, when no node is the same", () => {
    fill("w-1", ["day"]);
    fill("w-other", ["day"]);

    carryPlanState(hostDb, "w-1", plan([DAY_NODE], "day"), plan([MESSAGE_NODE], "msg"));

    for (const table of PLAN_STATE_TABLES) {
      expect(count(table, "w-1"), `${table} kept the replaced plan's rows`).toBe(0);
      expect(count(table, "w-other"), `${table} lost another watch's rows`).toBe(1);
    }
    for (const table of WATCH_STATE_TABLES) {
      expect(count(table, "w-1"), `${table} lost what the watch itself holds`).toBe(1);
    }
  });

  it("keeps the rows of a node that is the same, and clears those of one that changed or went", () => {
    fill("w-1", ["mail", "day", "any"]);
    const before = plan([MAIL_NODE, DAY_NODE, either("mail", "day")], "any");
    const after = plan([MAIL_NODE, MESSAGE_NODE, either("mail", "msg")], "any");

    carryPlanState(hostDb, "w-1", before, after);

    for (const table of PLAN_STATE_TABLES) {
      if (!columnsOf(table).some((column) => column.name === "node_id")) {
        // Not any one node's: kept while the plan has a node that was waiting.
        expect(count(table, "w-1"), table).toBe(1);
        continue;
      }
      expect(count(table, "w-1", "mail"), `${table} lost the unchanged node's rows`).toBe(1);
      expect(count(table, "w-1", "day"), `${table} kept a removed node's rows`).toBe(0);
      expect(count(table, "w-1", "any"), `${table} kept a changed node's rows`).toBe(0);
    }
  });

  it("starts a document node that is new to the plan on the documents the watch has fired on", () => {
    const looks = () =>
      hostDb
        .prepare(
          "SELECT node_id, doc_id, looked_on, matched FROM node_looks WHERE watch_id = 'w-1' ORDER BY node_id, doc_id",
        )
        .all();
    const look = hostDb.prepare(
      "INSERT INTO node_looks (watch_id, node_id, doc_id, looked_on, matched) VALUES ('w-1', ?, ?, ?, ?)",
    );
    look.run("mail", "fired-on", 7, 1);
    look.run("mail", "declined", 8, 0);
    look.run("day", "a-day", 9, 1);

    // The compiler wrote the same email node under another name.
    const renamed = { ...MAIL_NODE, id: "email" };
    carryPlanState(
      hostDb,
      "w-1",
      plan([MAIL_NODE, DAY_NODE, either("mail", "day")], "any"),
      plan([renamed, MESSAGE_NODE, either("email", "msg")], "any"),
    );

    expect(looks()).toEqual([
      { node_id: "email", doc_id: "a-day", looked_on: 9, matched: 1 },
      { node_id: "email", doc_id: "fired-on", looked_on: 7, matched: 1 },
    ]);
    expect(count("item_looks", "w-1"), "an item node was given document looks").toBe(0);
  });
});

describe("the watch, before and after, as the runtime runs it", () => {
  function chatDay(day: number, docId: string): NewJournalEvent[] {
    return [
      {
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
          people: [{ personId: MAYA, role: "participant", isSelf: false }],
        },
      },
      {
        kind: "doc.indexed",
        occurredAt: at(day),
        observedAt: at(day),
        payload: { docId, eventIndexedAt: at(day) },
      },
    ];
  }

  function message(
    day: number,
    hour: number,
    itemId: string,
    on: { docId?: string; streamId?: string } = {},
  ): NewJournalEvent {
    return {
      kind: "doc.item",
      occurredAt: at(day, hour),
      observedAt: at(day, hour),
      payload: {
        docId: on.docId ?? DAY_ONE,
        sourceId: "fictional-chat",
        ...(on.streamId === undefined ? {} : { streamId: on.streamId }),
        providerId: "example",
        documentType: "chat-day",
        title: "Planning",
        metadata: { extra: { channel: "planning" } },
        people: [{ personId: MAYA, role: "participant", isSelf: false }],
        item: {
          id: itemId,
          at: at(day, hour),
          change: "added",
          author: { personId: MAYA, isSelf: false, name: "Maya Reeves", kind: "person" },
          flags: [],
          fingerprint: `f-${itemId}`,
          hasText: true,
        },
      },
    };
  }

  function planRows(watchId: string): number {
    return PLAN_STATE_TABLES.reduce(
      (total, table) =>
        total +
        (
          hostDb
            .prepare<[string]>(`SELECT COUNT(*) AS n FROM ${table} WHERE watch_id = ?`)
            .get(watchId) as { n: number }
        ).n,
      0,
    );
  }

  function cursorOf(watchId: string): number | undefined {
    return (
      hostDb
        .prepare<[string]>("SELECT last_seq AS seq FROM consumer_cursor WHERE watch_id = ?")
        .get(watchId) as { seq: number } | undefined
    )?.seq;
  }

  it("fires on no item it had already been shown, and on the next one", async () => {
    const writes = new WriteLease();
    const host = new WatchEngineHost({
      db: hostDb,
      journal,
      definitions,
      analytics: { query: () => Promise.resolve({ rows: [], columns: [] } as never) },
      judge: { judge: () => ({ fired: true, output: { because: "it is" } }) },
      recall: { score: () => 1 },
      traces: new WatchTraceStore(hostDb),
      writes,
      ontology: { db, analyticsDb: null, semanticallyIndexed: () => true },
    });
    const live = await host.liveOntology();
    addWatch(onDays(live.fingerprint), { referenceDigest: null });

    // The old plan's life: the day arrives and it fires once; three messages
    // arrive and mean nothing to a plan that reads whole documents.
    journal.commit({
      events: [
        ...chatDay(1, DAY_ONE),
        message(1, 10, "m-1"),
        message(1, 11, "m-2"),
        message(1, 12, "m-3"),
      ],
    });
    const old = await host.evaluate();
    expect(old.firings, "the watch never ran on its old plan, so the case proves nothing").toBe(1);
    expect(planRows("w-1"), "the old plan held nothing to clear").toBeGreaterThan(0);
    const cursor = cursorOf("w-1");
    expect(cursor).toBe(5);
    const firedBefore = host.firings("w-1");

    const passes = new WriteLease();
    const recompiler = new ItemRecompiler({
      definitions,
      db: hostDb,
      ontology: () => host.liveOntology(),
      compile: () => Promise.resolve(compiled(onMessages())),
      inFlight: new InFlightRequests(),
      writes,
      betweenPasses: (work) => passes.run(work),
      now: () => nowMs,
    });
    await look(recompiler);
    expect(dslOf("w-1").watch.nodes[0]!.type).toBe("source.document_item");

    // Kept: where it has read to, and what it has said.
    expect(cursorOf("w-1"), "the watch was sent back over what it had read").toBe(cursor);
    expect(host.firings("w-1")).toEqual(firedBefore);
    // Dropped: what the old plan's nodes held.
    expect(planRows("w-1")).toBe(0);

    // The new plan, on a journal with nothing new in it: three messages it
    // would match are behind the cursor, and it says nothing about them.
    const quiet = await host.evaluate();
    expect(quiet.paused, "the swapped watch did not validate at its first pass").toBe(0);
    expect(quiet.firings, "the new plan fired on messages from before the swap").toBe(0);
    expect(definitions.get("w-1")?.status).toBe("active");

    // And the next message is its own firing.
    journal.commit({ events: [message(2, 9, "m-4")] });
    const next = await host.evaluate();
    expect(next.firings).toBe(1);
    expect(host.firings("w-1")).toHaveLength(firedBefore.length + 1);

    // Each further message too, which is what the old plan could not do.
    journal.commit({ events: [message(2, 10, "m-5"), message(2, 11, "m-6")] });
    expect((await host.evaluate()).firings).toBe(2);
  });

  /** Store a chat day in the corpus, with or without the item layout its producer declared. */
  function storeDay(docId: string, day: number, withItems: boolean): void {
    db.prepare(
      `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
                              metadata, source_created_at, source_updated_at, ingested_at, updated_at)
       VALUES (?, 'example', 'fictional-chat', ?, 'Planning', '', 'h', '{}', ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at`,
    ).run(docId, docId, at(day), at(day), at(day), at(day));
    db.prepare("DELETE FROM document_item_layouts WHERE document_id = ?").run(docId);
    if (withItems) {
      db.prepare(
        `INSERT INTO document_item_layouts
           (document_id, content_hash, items_hash, item_count, layout, changed_at)
         VALUES (?, 'h', 'i', 1, '[]', 0)`,
      ).run(docId);
    }
  }

  /** The same day sent again with its words unchanged. */
  function resent(events: NewJournalEvent[]): NewJournalEvent[] {
    return events.map((event) =>
      event.kind === "doc.event"
        ? ({
            ...event,
            payload: { ...event.payload, op: "updated", contentChanged: false },
          } as NewJournalEvent)
        : event,
    );
  }

  it("goes back to its document plan at the first plain document, and hears it once", async () => {
    const DAY_TWO = "d3333333-0000-4000-8000-000000000002";
    const DAY_THREE = "d3333333-0000-4000-8000-000000000003";
    const writes = new WriteLease();
    const host = new WatchEngineHost({
      db: hostDb,
      journal,
      definitions,
      analytics: { query: () => Promise.resolve({ rows: [], columns: [] } as never) },
      judge: { judge: () => ({ fired: true, output: { because: "it is" } }) },
      recall: { score: () => 1 },
      traces: new WatchTraceStore(hostDb),
      writes,
      ontology: { db, analyticsDb: null, semanticallyIndexed: () => true },
      itemFallback: {
        firstPlainWrite: (watch, events) => firstPlainWrite(db, watch, events),
        revert: (stored, ontology) =>
          writes.run(() =>
            Promise.resolve(
              revertItemRevision({ definitions, db: hostDb, at: at(3) }, stored, ontology),
            ),
          ),
      },
    });
    const live = await host.liveOntology();
    const original = onDays(live.fingerprint);
    addWatch(original, { referenceDigest: null });

    storeDay(DAY_ONE, 1, true);
    journal.commit({ events: chatDay(1, DAY_ONE) });
    expect((await host.evaluate()).firings).toBe(1);

    const recompiler = new ItemRecompiler({
      definitions,
      db: hostDb,
      ontology: () => host.liveOntology(),
      compile: () => Promise.resolve(compiled(onMessages())),
      inFlight: new InFlightRequests(),
      writes,
      betweenPasses: (work) => work(),
      now: () => nowMs,
    });
    await look(recompiler);
    expect(dslOf("w-1").watch.nodes[0]!.type).toBe("source.document_item");

    // A producer that writes items: day two, and a message in it.
    storeDay(DAY_TWO, 2, true);
    journal.commit({ events: [...chatDay(2, DAY_TWO), message(2, 9, "m-4", { docId: DAY_TWO })] });
    expect((await host.evaluate()).firings).toBe(1);
    expect(definitions.get("w-1")?.revision?.reason).toBe("items");

    // A producer on an older build writes day three without items. Its first
    // document is read by the plan that can hear it, and heard once.
    storeDay(DAY_THREE, 3, false);
    journal.commit({ events: chatDay(3, DAY_THREE) });
    const back = await host.evaluate();
    expect(back.paused, "the plan put back did not validate").toBe(0);
    expect(back.firings).toBe(1);
    expect(definitions.get("w-1")?.revision).toMatchObject({
      reason: "items-reverted",
      note: ITEM_REVERT_NOTE,
      compileRunId: "run-1",
      previousCompileRunId: "run-2",
    });
    expect(dslOf("w-1")).toEqual(original);
    expect(host.firings("w-1")).toHaveLength(3);

    // Nothing the watch has spoken about is spoken about again: the day it
    // fired on before the recompile, the day that fired through a message, and
    // the day just heard — each now sent again, words unchanged, without items.
    storeDay(DAY_ONE, 4, false);
    storeDay(DAY_TWO, 4, false);
    journal.commit({
      events: [
        ...resent(chatDay(4, DAY_ONE)),
        ...resent(chatDay(4, DAY_TWO)),
        ...resent(chatDay(4, DAY_THREE)),
      ],
    });
    expect((await host.evaluate()).firings).toBe(0);
    expect(host.firings("w-1")).toHaveLength(3);
  });

  it("stops a pass short of a plain document that follows events its item plan can read", async () => {
    const DAY_TWO = "d3333333-0000-4000-8000-000000000002";
    const writes = new WriteLease();
    const host = new WatchEngineHost({
      db: hostDb,
      journal,
      definitions,
      analytics: { query: () => Promise.resolve({ rows: [], columns: [] } as never) },
      judge: { judge: () => ({ fired: true, output: { because: "it is" } }) },
      recall: { score: () => 1 },
      traces: new WatchTraceStore(hostDb),
      writes,
      ontology: { db, analyticsDb: null, semanticallyIndexed: () => true },
      itemFallback: {
        firstPlainWrite: (watch, events) => firstPlainWrite(db, watch, events),
        revert: (stored, ontology) =>
          writes.run(() =>
            Promise.resolve(
              revertItemRevision({ definitions, db: hostDb, at: at(3) }, stored, ontology),
            ),
          ),
      },
    });
    addWatch(onDays((await host.liveOntology()).fingerprint), { referenceDigest: null });
    const recompiler = new ItemRecompiler({
      definitions,
      db: hostDb,
      ontology: () => host.liveOntology(),
      compile: () => Promise.resolve(compiled(onMessages())),
      inFlight: new InFlightRequests(),
      writes,
      betweenPasses: (work) => work(),
      now: () => nowMs,
    });
    await look(recompiler);

    storeDay(DAY_TWO, 2, false);
    journal.commit({ events: [message(2, 9, "m-1"), ...chatDay(2, DAY_TWO)] });
    const first = await host.evaluate();
    expect(first.firings, "the message before the plain day was not heard").toBe(1);
    expect(definitions.get("w-1")?.revision?.reason).toBe("items");
    expect(cursorOf("w-1")).toBe(1);

    const second = await host.evaluate();
    expect(second.firings, "the plain day was not heard by the plan put back").toBe(1);
    expect(definitions.get("w-1")?.revision?.reason).toBe("items-reverted");
  });

  it("fires on each of two devices' messages that carry the same id, and on neither twice", async () => {
    const host = new WatchEngineHost({
      db: hostDb,
      journal,
      definitions,
      analytics: { query: () => Promise.resolve({ rows: [], columns: [] } as never) },
      judge: { judge: () => ({ fired: true, output: { because: "it is" } }) },
      recall: { score: () => 1 },
      traces: new WatchTraceStore(hostDb),
      writes: new WriteLease(),
      ontology: { db, analyticsDb: null, semanticallyIndexed: () => true },
    });
    const plan = onMessages() as { watch: Record<string, unknown> };
    addWatch(
      {
        watch: {
          ...plan.watch,
          firing_policy: "stays_active",
          ontology_fingerprint: (await host.liveOntology()).fingerprint,
        },
      },
      { referenceDigest: null },
    );
    // Two phones of one partitioned source, each numbering its own messages.
    const onPhoneA = { docId: DAY_ONE, streamId: "phone-a" };
    const onPhoneB = { docId: "d3333333-0000-4000-8000-000000000009", streamId: "phone-b" };

    journal.commit({ events: [message(1, 10, "17", onPhoneA), message(1, 11, "17", onPhoneB)] });
    const first = await host.evaluate();
    expect(first.paused, "the watch did not validate").toBe(0);
    expect(first.firings, "one phone's message was taken for the other's").toBe(2);

    journal.commit({ events: [message(1, 10, "17", onPhoneA), message(1, 11, "17", onPhoneB)] });
    expect((await host.evaluate()).firings).toBe(0);
  });

  it("keeps running on its old plan while the compile is out, and after one that failed", async () => {
    const writes = new WriteLease();
    const host = new WatchEngineHost({
      db: hostDb,
      journal,
      definitions,
      analytics: { query: () => Promise.resolve({ rows: [], columns: [] } as never) },
      judge: { judge: () => ({ fired: true, output: { because: "it is" } }) },
      recall: { score: () => 1 },
      traces: new WatchTraceStore(hostDb),
      writes,
      ontology: { db, analyticsDb: null, semanticallyIndexed: () => true },
    });
    addWatch(onDays((await host.liveOntology()).fingerprint), { referenceDigest: null });
    const answer = deferred<CompileResult>();
    const passes = new WriteLease();
    const recompiler = new ItemRecompiler({
      definitions,
      db: hostDb,
      ontology: () => host.liveOntology(),
      compile: () => answer.promise,
      inFlight: new InFlightRequests(),
      writes,
      betweenPasses: (work) => passes.run(work),
      now: () => nowMs,
    });

    await recompiler.tick();
    journal.commit({ events: chatDay(1, DAY_ONE) });
    expect((await host.evaluate()).firings, "evaluation waited on the compile").toBe(1);

    answer.resolve({ status: "timed-out", compileRunId: null });
    await recompiler.settled();

    journal.commit({ events: chatDay(2, "d3333333-0000-4000-8000-000000000002") });
    const after = await host.evaluate();
    expect(after.paused).toBe(0);
    expect(after.firings).toBe(1);
    expect(host.firings("w-1")).toHaveLength(2);
  });
});

describe("a watch on an email source and a chat source, recompiled", () => {
  const EMAIL = "e4444444-0000-4000-8000-000000000001";

  function email(day: number, op: "created" | "updated"): NewJournalEvent[] {
    return [
      {
        kind: "doc.event",
        occurredAt: at(1),
        observedAt: at(day),
        payload: {
          op,
          docId: EMAIL,
          sourceId: "fictional-mail",
          providerId: "example",
          documentType: "email",
          title: "Budget review",
          contentHash: `h-${day}`,
          semanticTime: at(1),
          changedFields: op === "updated" ? ["contentHash"] : [],
          contentChanged: true,
          metadata: {},
          people: [{ personId: MAYA, role: "participant", isSelf: false }],
        },
      },
      {
        kind: "doc.indexed",
        occurredAt: at(day),
        observedAt: at(day),
        payload: { docId: EMAIL, eventIndexedAt: at(day) },
      },
    ];
  }

  function document(fingerprint: string, nodes: unknown[]): unknown {
    return {
      watch: {
        name: "budget-talk",
        nl_query: REQUEST,
        firing_policy: "stays_active",
        ontology_fingerprint: fingerprint,
        nodes,
        sink: { input: "any" },
      },
    };
  }

  /** Fire once on an email under the old plan, recompile to `nodes`, update the email. */
  async function firingsAfterTheEmailIsUpdated(nodes: unknown[]): Promise<number> {
    publish("fictional-mail", { ...CHAT, documentTypes: ["email"] });
    db.prepare(
      `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
                              metadata, source_created_at, source_updated_at, ingested_at, updated_at)
       VALUES (?, 'example', 'fictional-mail', 'seed-mail', 'seed', '', 'h', '{}', ?, ?, ?, ?)`,
    ).run(EMAIL, at(1), at(1), at(1), at(1));
    const writes = new WriteLease();
    const host = new WatchEngineHost({
      db: hostDb,
      journal,
      definitions,
      analytics: { query: () => Promise.resolve({ rows: [], columns: [] } as never) },
      judge: { judge: () => ({ fired: true, output: { because: "it is" } }) },
      recall: { score: () => 1 },
      documentText: () => Promise.resolve("The budget is due on Friday."),
      traces: new WatchTraceStore(hostDb),
      writes,
      ontology: { db, analyticsDb: null, semanticallyIndexed: () => true },
    });
    const live = await host.liveOntology();
    addWatch(document(live.fingerprint, [MAIL_NODE, DAY_NODE, either("mail", "day")]), {
      referenceDigest: null,
    });

    journal.commit({ events: email(1, "created") });
    const first = await host.evaluate();
    expect(first.paused, "the watch did not validate").toBe(0);
    expect(first.firings, "the watch never fired on the email, so the case proves nothing").toBe(1);
    // The old plan does not fire a second time on an email it fired on.
    journal.commit({ events: email(2, "updated") });
    expect((await host.evaluate()).firings).toBe(0);

    const passes = new WriteLease();
    const recompiler = new ItemRecompiler({
      definitions,
      db: hostDb,
      ontology: () => host.liveOntology(),
      compile: () => Promise.resolve(compiled(document("the-compiler's", nodes))),
      inFlight: new InFlightRequests(),
      writes,
      betweenPasses: (work) => passes.run(work),
      now: () => nowMs,
    });
    await look(recompiler);
    expect(
      dslOf("w-1").watch.nodes.map((node) => node.type),
      "the recompile was not installed",
    ).toContain("source.document_item");

    journal.commit({ events: email(3, "updated") });
    const after = await host.evaluate();
    expect(after.paused).toBe(0);
    return after.firings;
  }

  it("does not fire again on an email it had fired on, through the node the new plan kept", async () => {
    expect(
      await firingsAfterTheEmailIsUpdated([MAIL_NODE, MESSAGE_NODE, either("mail", "msg")]),
    ).toBe(0);
  });

  it("does not fire again on it when the compiler wrote the email node under another name", async () => {
    expect(
      await firingsAfterTheEmailIsUpdated([
        { ...MAIL_NODE, id: "email" },
        MESSAGE_NODE,
        either("email", "msg"),
      ]),
    ).toBe(0);
  });
});

describe("the request a watch was compiled from", () => {
  const watch = (more: Record<string, unknown> = {}) =>
    watchDslSchema.parse(onDays("stamp", more)).watch;
  const stored = (more: Partial<StoredWatch>): StoredWatch => ({
    id: "w-1",
    name: "budget-talk",
    status: "active",
    dsl: null,
    addedAt: at(1),
    fromSeq: 0,
    note: null,
    compileRunId: null,
    requestKey: null,
    referenceDigest: null,
    ...more,
  });

  it("is its request when a compile run or an asker's key is on record", () => {
    expect(recompilableRequest(stored({ compileRunId: "run-1" }), watch())).toBe(REQUEST);
    expect(recompilableRequest(stored({ requestKey: "agent:1" }), watch())).toBe(REQUEST);
  });

  it("is nothing without either, or without words", () => {
    expect(recompilableRequest(stored({}), watch())).toBeNull();
    expect(
      recompilableRequest(stored({ compileRunId: "run-1" }), watch({ nl_query: "   " })),
    ).toBeNull();
  });
});

describe("the compiled document as the watch it replaces", () => {
  it("does not change either document it was given", () => {
    const answer = onMessages();
    const previous = onDays("stamp", { delivery: { kind: "omnesis-notify", title: "Budget" } });
    const answerBefore = JSON.stringify(answer);
    const previousBefore = JSON.stringify(previous);

    const result = asTheSameWatch(answer, previous, "live") as {
      watch: { delivery: { title: string } };
    };
    result.watch.delivery.title = "changed on the copy";

    expect(JSON.stringify(answer)).toBe(answerBefore);
    expect(JSON.stringify(previous)).toBe(previousBefore);
  });

  it.each([
    ["nothing", null],
    ["a string", "watch"],
    ["an object with no watch", { nodes: [] }],
  ])("hands back %s for the parser to refuse", (_label, answer) => {
    expect(watchDslSchema.safeParse(asTheSameWatch(answer, onDays("stamp"), "live")).success).toBe(
      false,
    );
  });
});

describe("the recompiler as a scheduled task", () => {
  it("looks, starts, and returns without waiting for the compile", async () => {
    addWatch(onDays("stamp"));
    const answer = deferred<CompileResult>();
    const { recompiler } = rig(() => answer.promise);
    const task = itemRecompileTask(recompiler, { periodMs: 5, idlePeriodMs: 50, startDelayMs: 0 });

    const outcome = await task.run(undefined, {} as never);
    expect(outcome).toEqual({
      kind: "done",
      value: { started: "w-1", notRecompilable: 0, idle: false },
    });
    if (outcome.kind !== "done") throw new Error("the task did not finish");
    expect(task.isIdle?.(outcome.value)).toBe(false);
    expect(dslOf("w-1").watch.nodes[0]!.type).toBe("source.document_event");

    answer.resolve(compiled(onMessages()));
    await recompiler.settled();
    const next = await task.run(undefined, {} as never);
    if (next.kind !== "done") throw new Error("the task did not finish");
    expect(task.isIdle?.(next.value)).toBe(true);
  });

  it("reports an idle look rather than failing when the ontology cannot be read", async () => {
    const { recompiler } = rig(() => compiled(onMessages()), {
      ontology: () => Promise.reject(new Error("the corpus is closed")),
    });
    const outcome = await itemRecompileTask(recompiler).run(undefined, {} as never);
    expect(outcome).toEqual({
      kind: "done",
      value: { started: null, notRecompilable: 0, idle: true },
    });
  });
});
