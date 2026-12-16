// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Item nodes: a watch that fires on one message, not on the day it sits in.
 *
 * The world is small and invented — two chat sources whose messages are items,
 * a mail source that has none, five people. Every case builds its own journal,
 * so the events it turns on are in the case.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { watchDslSchema, type WatchDefinition } from "../dsl/schema.js";
import { Ontology } from "../ontology/snapshot.js";
import { AnalyticsDatabase } from "../universe/analytics.js";
import { validateWatch } from "../validator/validate.js";
import {
  ITEM_WORDS_UNAVAILABLE,
  ITEM_WORDS_WAIT_MS,
  WatchEngine,
  type ItemTextEvidence,
  type ItemTextReader,
} from "./engine.js";
import {
  ITEM_CONTEXT_NOTE,
  type ItemContextEntry,
  type ItemJudgeEvidence,
  type ItemRecallRequest,
  type JudgeProvider,
  type JudgeRequest,
  type JudgeVerdict,
  type RecallScorer,
} from "./providers.js";
import { WatchStateStore } from "./state.js";
import type { JournalEvent } from "../journal/event.js";
import type { WatchTrace } from "./trace.js";

const SELF = "0a000000-0000-4000-8000-000000000001";
const MAYA = "0a000000-0000-4000-8000-000000000002";
/** An earlier id for Maya, merged into {@link MAYA}. */
const MAYA_EARLIER = "0a000000-0000-4000-8000-000000000003";
const JAMIE = "0a000000-0000-4000-8000-000000000004";
/** The owner's manager. */
const DAVID = "0a000000-0000-4000-8000-000000000005";

const NAMES: Record<string, string> = {
  [SELF]: "Jordan Avery",
  [MAYA]: "Maya Reeves",
  [MAYA_EARLIER]: "M. Reeves",
  [JAMIE]: "Jamie Lopez",
  [DAVID]: "David Lin",
};

const WATCH_ID = "items";

function chatSource(sourceId: string) {
  return {
    sourceId,
    providerId: "example",
    semanticallyIndexed: true,
    profile: {
      documentTypes: ["chat"],
      personRoles: ["participant"],
      metadataFields: [
        { path: "extra.channel", type: "string", description: "The channel or chat." },
        { path: "extra.isGroup", type: "boolean", description: "Whether it is a group." },
      ],
      items: {
        noun: "message",
        authored: true,
        threaded: true,
        flags: ["fromSelf", "mentionsSelf", "repliesToSelf", "automated", "edited", "system"],
      },
    },
  };
}

const ontology = Ontology.parse({
  fingerprint: "items-1",
  sources: [
    chatSource("chat"),
    chatSource("team-chat"),
    {
      sourceId: "mail",
      providerId: "example",
      semanticallyIndexed: true,
      profile: { documentTypes: ["email"], personRoles: ["sender"], metadataFields: [] },
    },
  ],
  analyticsTables: [],
  people: Object.entries(NAMES).map(([id, canonicalName]) => ({
    id,
    canonicalName,
    aliases: [],
    isSelf: id === SELF,
    mergedInto: id === MAYA_EARLIER ? MAYA : null,
  })),
});

/** A validated watch. A fixture the validator refuses proves nothing about the engine. */
function watchOf(nodes: readonly unknown[], sink: unknown): WatchDefinition {
  const raw = {
    watch: {
      name: WATCH_ID,
      ontology_fingerprint: "items-1",
      firing_policy: "stays_active",
      nodes,
      sink,
    },
  };
  const result = validateWatch(raw, ontology);
  expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return watchDslSchema.parse(raw).watch;
}

/** An item node listening to `chat`, with whatever a case adds. */
function itemNode(
  extra: {
    id?: string;
    filter?: Record<string, unknown>;
    recall?: unknown;
    judge?: unknown;
    output_map?: Record<string, string>;
  } = {},
): Record<string, unknown> {
  return {
    id: extra.id ?? "msg",
    type: "source.document_item",
    filter: { source: "chat", ...(extra.filter ?? {}) },
    ...(extra.recall ? { recall: extra.recall } : {}),
    ...(extra.judge ? { judge: extra.judge } : {}),
    output_map: extra.output_map ?? { item: "$e.item.id" },
  };
}

/** A watch that is one item node and a sink reporting the item's id. */
function single(extra: Parameters<typeof itemNode>[0] = {}): WatchDefinition {
  return watchOf([itemNode(extra)], { input: "msg", output_map: { item: "$n.msg.item" } });
}

/** The document a chat's day lives in. Stable per (source, channel). */
function docOf(source: string, channel: string): string {
  const digits = [...`${source}/${channel}`].reduce(
    (sum, c) => (sum * 31 + c.charCodeAt(0)) % 1e12,
    7,
  );
  return `d0c00003-0000-4000-8000-${String(digits).padStart(12, "0")}`;
}

/** 1 June 2026 at the given minute past 09:00 UTC. */
function minute(n: number): string {
  return new Date(Date.UTC(2026, 5, 1, 9, 0) + n * 60_000).toISOString();
}

interface MessageSpec {
  readonly seq: number;
  readonly id: string;
  /** Minutes past 09:00 the message was written. Defaults to `seq`. */
  readonly at?: number;
  /** When the journal saw the change. Defaults to `at`. */
  readonly observedAt?: number;
  /** A person id, `"unresolved"` for an author no person matched, or `null` for no author. */
  readonly from?: string | null;
  readonly authorKind?: "person" | "agent";
  readonly change?: "added" | "edited" | "removed";
  readonly flags?: readonly string[];
  readonly parent?: { readonly itemId: string; readonly authorIsSelf?: boolean };
  readonly source?: string;
  /** The device stream of a partitioned source the message is in. */
  readonly stream?: string;
  readonly channel?: string;
  readonly group?: boolean;
  /** Changes exactly when the words do. Defaults to `<id>-1`. */
  readonly fingerprint?: string;
  readonly hasText?: boolean;
}

/** One `doc.item` journal event. */
function message(spec: MessageSpec): JournalEvent {
  const source = spec.source ?? "chat";
  const channel = spec.channel ?? "maya";
  const written = minute(spec.at ?? spec.seq);
  const from = spec.from === undefined ? MAYA : spec.from;
  const author =
    from === null
      ? null
      : from === "unresolved"
        ? { personId: null, isSelf: false, name: "Unknown number", kind: "person" as const }
        : {
            personId: from,
            isSelf: from === SELF,
            name: NAMES[from] ?? "Someone",
            kind: spec.authorKind ?? ("person" as const),
          };
  return {
    seq: spec.seq,
    kind: "doc.item",
    occurredAt: written,
    observedAt: minute(spec.observedAt ?? spec.at ?? spec.seq),
    payload: {
      docId: docOf(source, channel),
      sourceId: source,
      ...(spec.stream === undefined ? {} : { streamId: spec.stream }),
      providerId: "example",
      documentType: "chat",
      title: `${channel} — 1 June`,
      metadata: { extra: { channel, isGroup: spec.group ?? false } },
      people: [
        { personId: SELF, role: "participant", isSelf: true },
        { personId: MAYA, role: "participant", isSelf: false },
      ],
      item: {
        id: spec.id,
        at: written,
        change: spec.change ?? "added",
        author,
        flags: [...(spec.flags ?? (from === SELF ? ["fromSelf"] : []))],
        ...(spec.parent ? { parent: spec.parent } : {}),
        fingerprint: spec.fingerprint ?? `${spec.id}-1`,
        hasText: spec.hasText ?? true,
      },
    },
  };
}

/**
 * The words behind item events, keyed by fingerprint: a reader is asked for
 * the words one event saw, and an event whose words were since replaced or
 * removed gets null.
 */
class Words {
  private readonly byFingerprint = new Map<string, ItemTextEvidence>();
  readonly asked: string[] = [];

  set(fingerprint: string, text: string, context: readonly ItemContextEntry[] = []): this {
    this.byFingerprint.set(fingerprint, { text, context });
    return this;
  }

  forget(fingerprint: string): void {
    this.byFingerprint.delete(fingerprint);
    this.unreadable.delete(fingerprint);
  }

  /** Make words unreadable for now, as a document stored without its layout leaves them. */
  hide(fingerprint: string): void {
    this.unreadable.add(fingerprint);
  }

  /** Make hidden words readable again. */
  restore(fingerprint: string): void {
    this.unreadable.delete(fingerprint);
  }

  private readonly unreadable = new Set<string>();

  readonly read: ItemTextReader = ({ event }) => {
    this.asked.push(event.item.fingerprint);
    if (this.unreadable.has(event.item.fingerprint)) return ITEM_WORDS_UNAVAILABLE;
    return this.byFingerprint.get(event.item.fingerprint) ?? null;
  };
}

interface RunParts {
  readonly judge?: JudgeProvider;
  readonly recall?: RecallScorer;
  readonly words?: Words;
  readonly store?: WatchStateStore;
  readonly itemEvidenceChars?: number;
  readonly timeReachedMs?: number;
}

const NEVER_JUDGED: JudgeProvider = {
  judge: () => {
    throw new Error("this watch was not expected to ask a judge");
  },
};

function run(
  watch: WatchDefinition,
  journal: readonly JournalEvent[],
  parts: RunParts = {},
): Promise<WatchTrace> {
  return new WatchEngine({
    watch,
    ontology,
    journal,
    analytics: { query: () => Promise.resolve({ columns: [], rows: [] }) },
    judge: parts.judge ?? NEVER_JUDGED,
    recall: parts.recall ?? { score: () => 0 },
    ...(parts.words ? { itemText: parts.words.read } : {}),
    ...(parts.store ? { store: parts.store } : {}),
    ...(parts.itemEvidenceChars === undefined
      ? {}
      : { itemEvidenceChars: parts.itemEvidenceChars }),
    ...(parts.timeReachedMs === undefined ? {} : { timeReachedMs: parts.timeReachedMs }),
  }).run();
}

/** The item ids a trace fired on, in firing order. */
function firedItems(trace: WatchTrace): string[] {
  return trace.firings.flatMap((firing) => (firing.items ?? []).map((item) => item.id));
}

/** A judge that answers from a function and remembers what it was asked. */
function judgeWith(answer: (request: JudgeRequest) => JudgeVerdict) {
  const asked: JudgeRequest[] = [];
  const judge: JudgeProvider = {
    judge: (request) => {
      asked.push(request);
      return answer(request);
    },
  };
  return { judge, asked };
}

const YES: JudgeVerdict = { fired: true, output: {} };
const NO: JudgeVerdict = { fired: false, output: {} };

const LEXICAL_INVOICE = { lexical: { terms: ["invoice"], match: "token" } };
const EXACT_INVOICE = { lexical: { terms: ["invoice"], match: "token", exact: true } };
const ABOUT_INVOICE = { proposition: "This message is about an invoice", output_schema: {} };

function evidenceOf(request: JudgeRequest): ItemJudgeEvidence {
  return request.evidence as unknown as ItemJudgeEvidence;
}

function withStore<T>(work: (store: WatchStateStore) => Promise<T>): Promise<T> {
  const store = new WatchStateStore();
  return work(store).finally(() => store.close());
}

// ---------------------------------------------------------------------------

describe("an item node looks at each item once", () => {
  const fromMaya = single({ filter: { author: { person: MAYA } } });

  it("fires on the second and third matching message of one day, each on its own", async () => {
    const trace = await run(fromMaya, [
      message({ seq: 1, id: "m1" }),
      message({ seq: 2, id: "m2" }),
      message({ seq: 3, id: "m3" }),
    ]);

    expect(firedItems(trace)).toEqual(["m1", "m2", "m3"]);
    // One document for all three: what distinguishes the firings is the item.
    expect(new Set(trace.firings.flatMap((f) => f.documentIds))).toEqual(
      new Set([docOf("chat", "maya")]),
    );
    expect(trace.firings.map((f) => f.items)).toEqual(
      ["m1", "m2", "m3"].map((id, i) => [
        { id, docId: docOf("chat", "maya"), at: minute(i + 1), sourceId: "chat" },
      ]),
    );
  });

  it("fires on each of two devices' messages that carry the same id", () =>
    withStore(async (store) => {
      // Two phones of one partitioned source: each numbers its own messages,
      // so the same id on both is two messages, in two documents.
      const first = await run(
        fromMaya,
        [
          message({ seq: 1, id: "17", stream: "phone-a", channel: "maya" }),
          message({ seq: 2, id: "17", stream: "phone-b", channel: "maya-b" }),
        ],
        { store },
      );
      expect(first.firings.map((f) => (f.items ?? []).map((item) => item.docId))).toEqual([
        [docOf("chat", "maya")],
        [docOf("chat", "maya-b")],
      ]);

      // Each is still looked at once: delivered again, neither fires again.
      const again = await run(
        fromMaya,
        [
          message({ seq: 3, id: "17", stream: "phone-a", channel: "maya" }),
          message({ seq: 4, id: "17", stream: "phone-b", channel: "maya-b" }),
        ],
        { store },
      );
      expect(again.firings).toEqual([]);
    }));

  it("drops what it holds about one device's removed message and keeps the other's", () =>
    withStore(async (store) => {
      const words = new Words().set("18-1", "Nothing to see here");
      const watch = single({ recall: EXACT_INVOICE });
      await run(
        watch,
        [
          message({ seq: 1, id: "18", stream: "phone-a", channel: "maya" }),
          message({ seq: 2, id: "18", stream: "phone-b", channel: "maya-b" }),
        ],
        { store, words },
      );
      expect(store.itemLookCount(WATCH_ID)).toBe(2);

      await run(
        watch,
        [message({ seq: 3, id: "18", stream: "phone-b", channel: "maya-b", change: "removed" })],
        { store, words },
      );
      expect(store.itemLookCount(WATCH_ID)).toBe(1);
      expect(
        store.itemLook(WATCH_ID, "msg", { sourceId: "chat", streamId: "phone-a", itemId: "18" })
          ?.matched,
      ).toBe(false);
      expect(
        store.itemLook(WATCH_ID, "msg", { sourceId: "chat", streamId: "phone-b", itemId: "18" }),
      ).toBeNull();
    }));

  it("dates a firing when the message was written, not when the journal saw it", async () => {
    const trace = await run(fromMaya, [message({ seq: 1, id: "m1", at: 5, observedAt: 240 })]);

    expect(trace.firings.map((f) => f.firedAt)).toEqual([minute(5)]);
  });

  it("takes messages in the order they arrive, each with its own time", async () => {
    // A backfill: the later message is journalled first.
    const trace = await run(fromMaya, [
      message({ seq: 1, id: "late", at: 50, observedAt: 50 }),
      message({ seq: 2, id: "early", at: 10, observedAt: 51 }),
    ]);

    expect(firedItems(trace)).toEqual(["late", "early"]);
    expect(trace.firings.map((f) => f.firedAt)).toEqual([minute(50), minute(10)]);
  });

  it("does not fire twice when an identical event is delivered again", async () => {
    const trace = await run(fromMaya, [
      message({ seq: 1, id: "m1" }),
      message({ seq: 2, id: "m1", at: 1 }),
      message({ seq: 3, id: "m1", at: 1 }),
    ]);

    expect(firedItems(trace)).toEqual(["m1"]);
  });

  it("is idempotent when the journal is replayed from an earlier position over the same state", () =>
    withStore(async (store) => {
      const journal = [
        message({ seq: 1, id: "m1" }),
        message({ seq: 2, id: "m2" }),
        message({ seq: 3, id: "m3" }),
      ];
      expect(firedItems(await run(fromMaya, journal, { store }))).toEqual(["m1", "m2", "m3"]);

      // The whole journal again, and then its tail under later positions: the
      // cursor is not what keeps an item from firing twice.
      expect((await run(fromMaya, journal, { store })).firings).toEqual([]);
      const tail = [message({ seq: 4, id: "m2", at: 2 }), message({ seq: 5, id: "m3", at: 3 })];
      expect((await run(fromMaya, tail, { store })).firings).toEqual([]);
      expect(store.firings(WATCH_ID).map((f) => f.items.map((item) => item.id))).toEqual([
        ["m1"],
        ["m2"],
        ["m3"],
      ]);
    }));

  it("does not fire again when a message it fired on is edited", async () => {
    for (const changes of [["added"], ["added", "edited"]]) {
      const watch = single({ filter: { author: { person: MAYA }, changes } });
      const trace = await run(watch, [
        message({ seq: 1, id: "m1" }),
        message({ seq: 2, id: "m1", at: 1, change: "edited", fingerprint: "m1-2" }),
        message({ seq: 3, id: "m1", at: 1, change: "edited", fingerprint: "m1-3" }),
      ]);
      expect(firedItems(trace), changes.join("+")).toEqual(["m1"]);
    }
  });

  it("fires once when a message that did not match is edited into one that does", async () => {
    const words = new Words()
      .set("m1-1", "Are you free on Thursday?")
      .set("m1-2", "Are you free on Thursday? Also the invoice is wrong.")
      .set("m1-3", "Are you free on Thursday? Also the invoice is wrong!!");
    const trace = await run(
      single({ recall: EXACT_INVOICE }),
      [
        message({ seq: 1, id: "m1" }),
        message({ seq: 2, id: "m1", at: 1, change: "edited", fingerprint: "m1-2" }),
        message({ seq: 3, id: "m1", at: 1, change: "edited", fingerprint: "m1-3" }),
      ],
      { words },
    );

    expect(firedItems(trace)).toEqual(["m1"]);
    expect(trace.firings[0]!.seq).toBe(2);
    // The third revision was never read: the item had already fired.
    expect(words.asked).toEqual(["m1-1", "m1-2"]);
  });

  it("ignores an edit to a message it never saw added, unless it listens to edits", async () => {
    const edit = [message({ seq: 1, id: "old", change: "edited", fingerprint: "old-7" })];

    expect(firedItems(await run(fromMaya, edit))).toEqual([]);
    const listening = single({
      filter: { author: { person: MAYA }, changes: ["added", "edited"] },
    });
    expect(firedItems(await run(listening, edit))).toEqual(["old"]);
  });

  it("with only `edited`, stays silent on the message and fires on its first edit", async () => {
    const watch = single({ filter: { changes: ["edited"] } });
    const trace = await run(watch, [
      message({ seq: 1, id: "m1" }),
      message({ seq: 2, id: "m1", at: 1, change: "edited", fingerprint: "m1-2" }),
      message({ seq: 3, id: "m1", at: 1, change: "edited", fingerprint: "m1-3" }),
    ]);

    expect(trace.firings.map((f) => f.seq)).toEqual([2]);
  });

  it("drops what it holds about a removed message it never fired on", () =>
    withStore(async (store) => {
      const words = new Words().set("m1-1", "Nothing to see here").set("m2-1", "Nor here");
      const watch = single({ recall: EXACT_INVOICE });
      await run(watch, [message({ seq: 1, id: "m1" }), message({ seq: 2, id: "m2" })], {
        store,
        words,
      });
      expect(store.itemLookCount(WATCH_ID)).toBe(2);

      await run(watch, [message({ seq: 3, id: "m1", at: 1, change: "removed" })], { store, words });
      expect(store.itemLookCount(WATCH_ID)).toBe(1);
      expect(
        store.itemLook(WATCH_ID, "msg", { sourceId: "chat", streamId: "", itemId: "m1" }),
      ).toBeNull();
      expect(
        store.itemLook(WATCH_ID, "msg", { sourceId: "chat", streamId: "", itemId: "m2" }),
      ).not.toBeNull();
    }));

  it("never fires on a removal, and never again on a message that returns after firing", () =>
    withStore(async (store) => {
      const trace = await run(
        fromMaya,
        [
          message({ seq: 1, id: "m1" }),
          message({ seq: 2, id: "m1", at: 1, change: "removed" }),
          message({ seq: 3, id: "m1", at: 1 }),
        ],
        { store },
      );

      expect(trace.firings.map((f) => f.seq)).toEqual([1]);
    }));

  it("lets a removed message that never fired be looked at afresh if it returns", async () => {
    const words = new Words().set("m1-1", "No term").set("m1-2", "The invoice, finally");
    const trace = await run(
      single({ recall: EXACT_INVOICE }),
      [
        message({ seq: 1, id: "m1" }),
        message({ seq: 2, id: "m1", at: 1, change: "removed" }),
        message({ seq: 3, id: "m1", at: 1, fingerprint: "m1-2" }),
      ],
      { words },
    );

    expect(trace.firings.map((f) => f.seq)).toEqual([3]);
  });

  it("keeps one id on two sources apart, and one id within a source together", async () => {
    const both = watchOf([itemNode({ filter: { source: ["chat", "team-chat"] } })], {
      input: "msg",
      output_map: { item: "$n.msg.item" },
    });
    const trace = await run(both, [
      message({ seq: 1, id: "1700000000.0001", source: "chat" }),
      message({ seq: 2, id: "1700000000.0001", source: "team-chat" }),
      // The same item again, reported under another day's document.
      message({ seq: 3, id: "1700000000.0001", source: "chat", channel: "maya-next-day", at: 1 }),
    ]);

    expect(trace.firings.map((f) => f.seq)).toEqual([1, 2]);
  });

  it("holds state for the messages it looked at and for nothing it passed over", () =>
    withStore(async (store) => {
      await run(
        fromMaya,
        [
          message({ seq: 1, id: "theirs" }),
          message({ seq: 2, id: "mine", from: SELF }),
          message({ seq: 3, id: "jamies", from: JAMIE }),
        ],
        { store },
      );

      expect(store.itemLookCount(WATCH_ID)).toBe(1);
    }));
});

// ---------------------------------------------------------------------------

describe("who wrote it", () => {
  async function firedFor(filter: Record<string, unknown>, events: JournalEvent[]) {
    return firedItems(await run(single({ filter }), events));
  }

  const everyone = [
    message({ seq: 1, id: "maya" }),
    message({ seq: 2, id: "self", from: SELF }),
    message({ seq: 3, id: "jamie", from: JAMIE }),
    message({ seq: 4, id: "unresolved", from: "unresolved" }),
    message({ seq: 5, id: "system", from: null, flags: ["system"], hasText: false }),
    message({ seq: 6, id: "maya-earlier", from: MAYA_EARLIER }),
  ];

  it("a named person matches their messages and nobody else's", async () => {
    expect(await firedFor({ author: { person: MAYA } }, everyone)).toEqual([
      "maya",
      "maya-earlier",
    ]);
  });

  it("a person named by an id that was merged away still matches the same human", async () => {
    expect(await firedFor({ author: { person: MAYA_EARLIER } }, everyone)).toEqual([
      "maya",
      "maya-earlier",
    ]);
  });

  it("several named people match any of them", async () => {
    expect(await firedFor({ author: { person: [JAMIE, MAYA] } }, everyone)).toEqual([
      "maya",
      "jamie",
      "maya-earlier",
    ]);
  });

  it("an author no person matched is never a named person", async () => {
    for (const person of [MAYA, JAMIE, SELF, DAVID]) {
      expect(await firedFor({ author: { person } }, everyone)).not.toContain("unresolved");
    }
  });

  it("`isSelf: true` is the owner's own messages only", async () => {
    expect(await firedFor({ author: { isSelf: true } }, everyone)).toEqual(["self"]);
  });

  it("`isSelf: false` is everyone else who is an author, resolved or not", async () => {
    expect(await firedFor({ author: { isSelf: false } }, everyone)).toEqual([
      "maya",
      "jamie",
      "unresolved",
      "maya-earlier",
    ]);
  });

  it("a line with no author matches no author predicate, and matches where none is asked", async () => {
    expect(await firedFor({ author: { isSelf: false } }, everyone)).not.toContain("system");
    expect(await firedFor({ author: { isSelf: true } }, everyone)).not.toContain("system");
    expect(await firedFor({}, everyone)).toContain("system");
  });

  it("a person and a stance must both hold", async () => {
    expect(await firedFor({ author: { person: MAYA, isSelf: false } }, everyone)).toEqual([
      "maya",
      "maya-earlier",
    ]);
  });
});

describe("what the source says about it", () => {
  async function firedFor(filter: Record<string, unknown>, events: JournalEvent[]) {
    return firedItems(await run(single({ filter }), events));
  }

  const flagged = [
    message({ seq: 1, id: "plain" }),
    message({ seq: 2, id: "mention", flags: ["mentionsSelf"] }),
    message({ seq: 3, id: "bot", from: JAMIE, authorKind: "agent", flags: ["automated"] }),
    message({ seq: 4, id: "bot-mention", flags: ["automated", "mentionsSelf"] }),
    message({ seq: 5, id: "system", from: null, flags: ["system"], hasText: false }),
  ];

  it("required flags must all be set", async () => {
    expect(await firedFor({ flags: { required: ["mentionsSelf"] } }, flagged)).toEqual([
      "mention",
      "bot-mention",
    ]);
    expect(await firedFor({ flags: { required: ["mentionsSelf", "automated"] } }, flagged)).toEqual(
      ["bot-mention"],
    );
  });

  it("forbidden flags must all be clear", async () => {
    expect(await firedFor({ flags: { forbidden: ["automated", "system"] } }, flagged)).toEqual([
      "plain",
      "mention",
    ]);
  });

  it("required and forbidden compose", async () => {
    expect(
      await firedFor({ flags: { required: ["mentionsSelf"], forbidden: ["automated"] } }, flagged),
    ).toEqual(["mention"]);
  });

  const threaded = [
    message({ seq: 1, id: "root" }),
    message({ seq: 2, id: "to-me", parent: { itemId: "mine", authorIsSelf: true } }),
    message({ seq: 3, id: "to-jamie", parent: { itemId: "jamies", authorIsSelf: false } }),
    message({ seq: 4, id: "to-unknown", parent: { itemId: "gone" } }),
    message({ seq: 5, id: "flag-only", flags: ["repliesToSelf"] }),
  ];

  it("`replyTo: self` is an answer to something the owner wrote", async () => {
    expect(await firedFor({ replyTo: "self" }, threaded)).toEqual(["to-me", "flag-only"]);
  });

  it("`replyTo: any` is any answer, whoever wrote what it answers", async () => {
    expect(await firedFor({ replyTo: "any" }, threaded)).toEqual([
      "to-me",
      "to-jamie",
      "to-unknown",
    ]);
  });

  it("filters on the document the item sits in as a document node does", async () => {
    const events = [
      message({ seq: 1, id: "dm" }),
      message({ seq: 2, id: "ops", channel: "ops", group: true }),
      message({ seq: 3, id: "family", channel: "family", group: true }),
    ];

    expect(
      await firedFor({ metadata: [{ path: "extra.channel", op: "eq", value: "ops" }] }, events),
    ).toEqual(["ops"]);
    expect(
      await firedFor({ metadata: [{ path: "extra.isGroup", op: "eq", value: true }] }, events),
    ).toEqual(["ops", "family"]);
    expect(await firedFor({ documentType: "chat" }, events)).toHaveLength(3);
    expect(await firedFor({ people: [{ role: "participant", person: JAMIE }] }, events)).toEqual(
      [],
    );
  });

  it("does not hear another source's items", async () => {
    expect(await firedFor({}, [message({ seq: 1, id: "elsewhere", source: "team-chat" })])).toEqual(
      [],
    );
  });
});

// ---------------------------------------------------------------------------

describe("reading an item's words", () => {
  it("matches a literal term in the item's own words without a model", async () => {
    const words = new Words()
      .set("m1-1", "Lunch on Friday?")
      .set("m2-1", "Sending the INVOICE over now.")
      .set("m3-1", "Second invoice attached too");
    const trace = await run(
      single({ recall: EXACT_INVOICE }),
      [message({ seq: 1, id: "m1" }), message({ seq: 2, id: "m2" }), message({ seq: 3, id: "m3" })],
      { words },
    );

    expect(firedItems(trace)).toEqual(["m2", "m3"]);
  });

  it("does not match a term that only the surrounding context contains", async () => {
    const words = new Words().set("m1-1", "Yes, that one.", [
      { relation: "before", author: "Jordan Avery", at: minute(0), text: "Is it the invoice?" },
    ]);
    const { judge, asked } = judgeWith(() => YES);
    const trace = await run(
      single({ recall: LEXICAL_INVOICE, judge: ABOUT_INVOICE }),
      [message({ seq: 1, id: "m1" })],
      { words, judge },
    );

    expect(trace.firings).toEqual([]);
    expect(asked).toEqual([]);
  });

  it.each([
    ["an emoji", "🧾", "regex", "ok 🧾 sent 👍🏽"],
    ["CJK text", "請求書", "regex", "明日までに請求書を送ります"],
    ["right-to-left text", "فاتورة", "token", "أرسلت لك فاتورة اليوم"],
    ["a decomposed accent", "café", "token", "see you at the café at noon"],
  ])("matches %s", async (_what, term, match, text) => {
    const words = new Words().set("m1-1", text).set("m2-1", "nothing of the kind");
    const trace = await run(
      single({ recall: { lexical: { terms: [term], match, exact: true } } }),
      [message({ seq: 1, id: "m1" }), message({ seq: 2, id: "m2" })],
      { words },
    );

    expect(firedItems(trace)).toEqual(["m1"]);
  });

  it("matches a shape with a regular expression, per message", async () => {
    const words = new Words()
      .set("m1-1", "Your parcel is on its way")
      .set("m2-1", "Tracking: AB123456789GB, arriving Tuesday")
      .set("m3-1", "And the second one is CD987654321GB");
    const trace = await run(
      single({
        recall: { lexical: { terms: ["[A-Z]{2}\\d{9}[A-Z]{2}"], match: "regex", exact: true } },
      }),
      [message({ seq: 1, id: "m1" }), message({ seq: 2, id: "m2" }), message({ seq: 3, id: "m3" })],
      { words },
    );

    expect(firedItems(trace)).toEqual(["m2", "m3"]);
  });

  it("treats empty words as words that contain nothing", async () => {
    const words = new Words().set("m1-1", "");
    const { judge, asked } = judgeWith(() => YES);
    const trace = await run(
      single({ recall: LEXICAL_INVOICE, judge: ABOUT_INVOICE }),
      [message({ seq: 1, id: "m1" })],
      { words, judge },
    );

    expect(trace.firings).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("does not read or judge an item that has no words of its own", async () => {
    const words = new Words();
    const { judge, asked } = judgeWith(() => YES);
    const scoreItem = vi.fn(() => 0.9);
    const trace = await run(
      single({
        recall: { semantic: { query: "an invoice", threshold: 0.35 }, ...LEXICAL_INVOICE },
        judge: ABOUT_INVOICE,
      }),
      [message({ seq: 1, id: "joined", from: null, flags: ["system"], hasText: false })],
      { words, judge, recall: { score: () => 0, scoreItem } },
    );

    expect(trace.firings).toEqual([]);
    expect(words.asked).toEqual([]);
    expect(scoreItem).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  });

  it("does not fire when the host says the item's words are gone", () =>
    withStore(async (store) => {
      const words = new Words();
      const { judge, asked } = judgeWith(() => YES);
      const trace = await run(
        single({ recall: LEXICAL_INVOICE, judge: ABOUT_INVOICE }),
        [message({ seq: 1, id: "m1" })],
        { words, judge, store },
      );

      expect(trace.firings).toEqual([]);
      expect(asked).toEqual([]);
      expect(words.asked).toEqual(["m1-1"]);
      // Looked at, and found not to match: the same event again reads nothing.
      expect(
        store.itemLook(WATCH_ID, "msg", { sourceId: "chat", streamId: "", itemId: "m1" })?.matched,
      ).toBe(false);
      await run(
        single({ recall: LEXICAL_INVOICE, judge: ABOUT_INVOICE }),
        [message({ seq: 2, id: "m1", at: 1 })],
        { words, judge, store },
      );
      expect(words.asked).toEqual(["m1-1"]);
    }));

  it("matches nothing by its words when the host reads no item text at all", async () => {
    const { judge, asked } = judgeWith(() => YES);
    const trace = await run(
      single({ recall: LEXICAL_INVOICE, judge: ABOUT_INVOICE }),
      [message({ seq: 1, id: "m1" })],
      { judge },
    );

    expect(trace.firings).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe("semantic recall on an item", () => {
  const SEMANTIC = { semantic: { query: "an unpaid invoice", threshold: 0.4 } };

  it("judges short replies in the named conversation without a score", async () => {
    const words = new Words().set("m1-1", "Yes").set("m2-1", "Yes");
    const { judge, asked } = judgeWith(() => YES);
    const trace = await run(
      single({
        filter: { title: "maya — 1 June" },
        recall: { filtered: true },
        judge: ABOUT_INVOICE,
      }),
      [message({ seq: 1, id: "m1" }), message({ seq: 2, id: "m2", channel: "other" })],
      { words, judge },
    );
    expect(asked.map((r) => r.item?.id)).toEqual(["m1"]);
    expect(firedItems(trace)).toEqual(["m1"]);
  });

  it("scores the item's own words and judges those it nominates", async () => {
    const words = new Words().set("m1-1", "You still owe me for March").set("m2-1", "Lunch?");
    const requests: ItemRecallRequest[] = [];
    const recall: RecallScorer = {
      score: () => {
        throw new Error("an item is never scored as a document");
      },
      scoreItem: (request) => {
        requests.push(request);
        return request.itemId === "m1" ? 0.62 : 0.1;
      },
    };
    const { judge, asked } = judgeWith(() => YES);
    const trace = await run(
      single({ recall: SEMANTIC, judge: ABOUT_INVOICE }),
      [message({ seq: 1, id: "m1" }), message({ seq: 2, id: "m2" })],
      { words, judge, recall },
    );

    expect(firedItems(trace)).toEqual(["m1"]);
    expect(asked.map((r) => r.item?.id)).toEqual(["m1"]);
    expect(requests).toEqual([
      {
        nodeId: "msg",
        sourceId: "chat",
        documentId: docOf("chat", "maya"),
        itemId: "m1",
        fingerprint: "m1-1",
        query: "an unpaid invoice",
      },
      {
        nodeId: "msg",
        sourceId: "chat",
        documentId: docOf("chat", "maya"),
        itemId: "m2",
        fingerprint: "m2-1",
        query: "an unpaid invoice",
      },
    ]);
  });

  it("answers on the item's own event, without waiting for any index", async () => {
    const words = new Words().set("m1-1", "You still owe me for March");
    const trace = await run(
      single({ recall: SEMANTIC, judge: ABOUT_INVOICE }),
      [message({ seq: 1, id: "m1" })],
      {
        words,
        judge: judgeWith(() => YES).judge,
        recall: { score: () => 0, scoreItem: () => 0.9 },
      },
    );

    expect(trace.firings.map((f) => f.seq)).toEqual([1]);
  });

  it.each([
    ["a scorer that cannot score items", { score: () => 0.99 } satisfies RecallScorer],
    [
      "a scorer that has no score for this item",
      { score: () => 0.99, scoreItem: () => null } satisfies RecallScorer,
    ],
  ])("nominates nothing with %s", async (_what, recall) => {
    const words = new Words().set("m1-1", "You still owe me for March");
    const { judge, asked } = judgeWith(() => YES);
    const trace = await run(
      single({ recall: SEMANTIC, judge: ABOUT_INVOICE }),
      [message({ seq: 1, id: "m1" })],
      { words, judge, recall },
    );

    expect(trace.firings).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("falls back to the lexical arm when the score is too low", async () => {
    const words = new Words().set("m1-1", "re: invoice 12");
    const { judge, asked } = judgeWith(() => YES);
    const trace = await run(
      single({ recall: { ...SEMANTIC, ...LEXICAL_INVOICE }, judge: ABOUT_INVOICE }),
      [message({ seq: 1, id: "m1" })],
      { words, judge, recall: { score: () => 0, scoreItem: () => 0.05 } },
    );

    expect(firedItems(trace)).toEqual(["m1"]);
    expect(asked).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------

describe("what the judge is shown about an item", () => {
  const judged = watchOf(
    [
      itemNode({
        recall: LEXICAL_INVOICE,
        judge: {
          proposition: "This message asks for an invoice",
          output_schema: { tone: "string" },
        },
        output_map: { item: "$e.item.id", tone: "$judge.tone" },
      }),
    ],
    { input: "msg", output_map: { item: "$n.msg.item", tone: "$n.msg.tone" } },
  );

  it("labels the item's words as the thing judged and everything else as context only", async () => {
    const context: ItemContextEntry[] = [
      { relation: "parent", author: "Jordan Avery", at: minute(1), text: "What do you need?" },
      { relation: "before", author: "Maya Reeves", at: minute(2), text: "One sec" },
    ];
    const words = new Words().set("m3-1", "Can you send the invoice today?", context);
    const { judge, asked } = judgeWith(() => ({ fired: true, output: { tone: "polite" } }));
    const trace = await run(
      judged,
      [
        message({
          seq: 3,
          id: "m3",
          flags: ["repliesToSelf"],
          parent: { itemId: "m1", authorIsSelf: true },
        }),
      ],
      { words, judge },
    );

    expect(asked).toHaveLength(1);
    const request = asked[0]!;
    expect(request.proposition).toBe("This message asks for an invoice");
    expect(request.item).toEqual({ id: "m3", fingerprint: "m3-1" });
    expect(request.documentIds).toEqual([docOf("chat", "maya")]);
    expect(evidenceOf(request)).toEqual({
      judged: "item",
      docId: docOf("chat", "maya"),
      documentType: "chat",
      title: "maya — 1 June",
      item: {
        id: "m3",
        at: minute(3),
        author: { name: "Maya Reeves", isSelf: false, kind: "person" },
        flags: ["repliesToSelf"],
        isReply: true,
        text: "Can you send the invoice today?",
        textIsExcerpt: false,
      },
      contextOnly: { note: ITEM_CONTEXT_NOTE, entries: context, truncated: false },
      // Roles and stances only: a judge is not handed person ids.
      people: [
        { role: "participant", isSelf: true },
        { role: "participant", isSelf: false },
      ],
    });
    // The context is nowhere else in the request: not beside the words, not in them.
    expect(
      JSON.stringify({ ...request, evidence: { ...request.evidence, contextOnly: null } }),
    ).not.toContain("What do you need?");
    expect(trace.firings.map((f) => f.payload)).toEqual([{ item: "m3", tone: "polite" }]);
  });

  it("says the context must not decide the proposition", () => {
    expect(ITEM_CONTEXT_NOTE).toMatch(/context only/i);
    expect(ITEM_CONTEXT_NOTE).toContain("item.text alone");
  });

  it("gives the words the budget first and context what is left, nearest first", async () => {
    const context: ItemContextEntry[] = [
      { relation: "before", author: "A", at: minute(1), text: "a".repeat(30) },
      { relation: "before", author: "B", at: minute(2), text: "b".repeat(30) },
      { relation: "before", author: "C", at: minute(3), text: "c".repeat(30) },
      { relation: "parent", author: "P", at: minute(0), text: "p".repeat(20) },
    ];
    const words = new Words().set("m4-1", "invoice " + "w".repeat(12), context);
    const { judge, asked } = judgeWith(() => YES);
    await run(judged, [message({ seq: 4, id: "m4" })], { words, judge, itemEvidenceChars: 80 });

    const evidence = evidenceOf(asked[0]!);
    expect(evidence.item.text).toBe("invoice " + "w".repeat(12));
    expect(evidence.item.textIsExcerpt).toBe(false);
    // 80 - 20 for the words leaves 60: the parent whole, then the nearest
    // earlier message whole, then ten characters of the one before it.
    expect(evidence.contextOnly.entries.map((e) => [e.relation, e.author, e.text.length])).toEqual([
      ["parent", "P", 20],
      ["before", "B", 10],
      ["before", "C", 30],
    ]);
    expect(evidence.contextOnly.truncated).toBe(true);
    const shown =
      evidence.item.text.length +
      evidence.contextOnly.entries.reduce((sum, e) => sum + e.text.length, 0);
    expect(shown).toBeLessThanOrEqual(80);
  });

  it("shows an excerpt around the matched term when the words alone exceed the budget", async () => {
    const text = "x".repeat(500) + " the invoice is overdue " + "y".repeat(500);
    const words = new Words().set("m1-1", text, [
      { relation: "before", author: "A", at: minute(0), text: "earlier" },
    ]);
    const { judge, asked } = judgeWith(() => YES);
    await run(judged, [message({ seq: 1, id: "m1" })], { words, judge, itemEvidenceChars: 100 });

    const evidence = evidenceOf(asked[0]!);
    expect(evidence.item.text.length).toBeLessThanOrEqual(100);
    expect(evidence.item.text).toContain("invoice");
    expect(evidence.item.textIsExcerpt).toBe(true);
    expect(evidence.contextOnly).toEqual({ note: ITEM_CONTEXT_NOTE, entries: [], truncated: true });
  });

  it("never cuts a character in half at the edge of the budget", async () => {
    // Every emoji here is two UTF-16 units, so an odd budget lands mid-pair.
    const text = "invoice " + "🧾".repeat(40);
    const context: ItemContextEntry[] = [
      { relation: "before", author: "A", at: minute(0), text: "👍🏽".repeat(20) },
    ];
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    for (const budget of [15, 31, 51, 95, 101]) {
      const words = new Words().set("m1-1", text, context);
      const { judge, asked } = judgeWith(() => YES);
      await run(judged, [message({ seq: 1, id: "m1" })], {
        words,
        judge,
        itemEvidenceChars: budget,
      });
      const evidence = evidenceOf(asked[0]!);
      const all = [evidence.item.text, ...evidence.contextOnly.entries.map((e) => e.text)];
      for (const piece of all) expect(piece, `budget ${budget}`).not.toMatch(loneSurrogate);
      expect(all.join("").length, `budget ${budget}`).toBeLessThanOrEqual(budget);
    }
  });

  it("describes an item with no author, and one whose author has no name", async () => {
    const words = new Words().set("a-1", "invoice reminder").set("b-1", "invoice?");
    const { judge, asked } = judgeWith(() => NO);
    await run(
      judged,
      [message({ seq: 1, id: "a", from: null }), message({ seq: 2, id: "b", from: "unresolved" })],
      { words, judge },
    );

    expect(asked.map((r) => evidenceOf(r).item.author)).toEqual([
      null,
      { name: "Unknown number", isSelf: false, kind: "person" },
    ]);
    expect(evidenceOf(asked[0]!).item.isReply).toBe(false);
  });
});

describe("a judge that does not say yes", () => {
  const judged = single({ recall: LEXICAL_INVOICE, judge: ABOUT_INVOICE });

  it("judges each nominated message on its own, and a no for one is not a no for the next", async () => {
    const words = new Words()
      .set("m1-1", "invoice? no idea what you mean")
      .set("m2-1", "here is the invoice")
      .set("m3-1", "and a corrected invoice");
    const { judge, asked } = judgeWith((request) => (request.item?.id === "m1" ? NO : YES));
    const trace = await run(
      judged,
      [message({ seq: 1, id: "m1" }), message({ seq: 2, id: "m2" }), message({ seq: 3, id: "m3" })],
      { words, judge },
    );

    expect(firedItems(trace)).toEqual(["m2", "m3"]);
    expect(asked.map((r) => r.item?.id)).toEqual(["m1", "m2", "m3"]);
  });

  it("does not ask again about a declined message until its words change", () =>
    withStore(async (store) => {
      const words = new Words().set("m1-1", "invoice? no").set("m1-2", "invoice attached");
      const { judge, asked } = judgeWith((request) =>
        request.item?.fingerprint === "m1-2" ? YES : NO,
      );
      const parts = { words, judge, store };

      await run(judged, [message({ seq: 1, id: "m1" })], parts);
      await run(judged, [message({ seq: 2, id: "m1", at: 1 })], parts);
      expect(asked).toHaveLength(1);

      const trace = await run(
        judged,
        [message({ seq: 3, id: "m1", at: 1, change: "edited", fingerprint: "m1-2" })],
        parts,
      );
      expect(asked.map((r) => r.item?.fingerprint)).toEqual(["m1-1", "m1-2"]);
      expect(firedItems(trace)).toEqual(["m1"]);
    }));

  it("fails closed for the one item when the judge cannot answer, and fires once it can", () =>
    withStore(async (store) => {
      const words = new Words().set("m1-1", "the invoice").set("m2-1", "another invoice");
      const down = judgeWith((request) =>
        request.item?.id === "m1"
          ? { fired: false, output: {}, unanswered: { failure: "provider", reason: "no route" } }
          : YES,
      );
      const first = await run(
        judged,
        [message({ seq: 1, id: "m1" }), message({ seq: 2, id: "m2" })],
        {
          words,
          judge: down.judge,
          store,
        },
      );

      // The unanswered item did not fire and did not stop the next one.
      expect(firedItems(first)).toEqual(["m2"]);
      expect(store.pendingCount(WATCH_ID)).toBe(1);
      expect(
        store.itemLook(WATCH_ID, "msg", { sourceId: "chat", streamId: "", itemId: "m1" }),
      ).toBeNull();

      const up = judgeWith(() => YES);
      const later = await run(judged, [], {
        words,
        judge: up.judge,
        store,
        timeReachedMs: Date.parse(minute(600)),
      });
      expect(firedItems(later)).toEqual(["m1"]);
      // Dated when the message was written, not when the judge came back.
      expect(later.firings[0]!.firedAt).toBe(minute(1));
      expect(store.pendingCount(WATCH_ID)).toBe(0);

      const again = await run(judged, [message({ seq: 3, id: "m1", at: 1 })], {
        words,
        judge: up.judge,
        store,
      });
      expect(again.firings).toEqual([]);
    }));

  it("forgets a parked message that is removed before the judge comes back", () =>
    withStore(async (store) => {
      const words = new Words().set("m1-1", "the invoice");
      const down = judgeWith(() => ({
        fired: false,
        output: {},
        unanswered: { failure: "provider", reason: "no route" },
      }));
      await run(judged, [message({ seq: 1, id: "m1" })], { words, judge: down.judge, store });
      expect(store.pendingCount(WATCH_ID)).toBe(1);

      // The removal arrives while the judge is still out.
      await run(judged, [message({ seq: 2, id: "m1", at: 1, change: "removed" })], {
        words,
        judge: down.judge,
        store,
      });
      expect(store.pendingCount(WATCH_ID)).toBe(0);

      const up = judgeWith(() => YES);
      const trace = await run(judged, [], {
        words,
        judge: up.judge,
        store,
        timeReachedMs: Date.parse(minute(600)),
      });
      expect(trace.firings).toEqual([]);
      expect(up.asked).toEqual([]);
    }));

  it("settles a parked message as not matching when its words are gone by the retry", () =>
    withStore(async (store) => {
      const words = new Words().set("m1-1", "the invoice");
      const down = judgeWith(() => ({
        fired: false,
        output: {},
        unanswered: { failure: "provider", reason: "no route" },
      }));
      await run(judged, [message({ seq: 1, id: "m1" })], { words, judge: down.judge, store });
      words.forget("m1-1");

      const up = judgeWith(() => YES);
      const trace = await run(judged, [], {
        words,
        judge: up.judge,
        store,
        timeReachedMs: Date.parse(minute(600)),
      });
      expect(trace.firings).toEqual([]);
      expect(up.asked).toEqual([]);
      expect(store.pendingCount(WATCH_ID)).toBe(0);
    }));

  it("fires nothing when the judge throws", async () => {
    const words = new Words().set("m1-1", "the invoice");
    const trace = await run(judged, [message({ seq: 1, id: "m1" })], {
      words,
      judge: {
        judge: () => {
          throw new Error("the model client fell over");
        },
      },
    });

    expect(trace.firings).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe("an item whose words cannot be read for a while", () => {
  const judged = single({ recall: LEXICAL_INVOICE, judge: ABOUT_INVOICE });
  const exact = single({ recall: EXACT_INVOICE });
  const M1 = { sourceId: "chat", streamId: "", itemId: "m1" };
  const DOWN: JudgeVerdict = {
    fired: false,
    output: {},
    unanswered: { failure: "provider", reason: "no route" },
  };

  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-watch-item-words-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A store on disk, opened afresh for each pass as a restarted host does. */
  async function pass<T>(work: (store: WatchStateStore) => Promise<T>): Promise<T> {
    const store = new WatchStateStore(join(dir, "state.db"));
    try {
      return await work(store);
    } finally {
      store.close();
    }
  }

  it("fires exactly once when the words of an item a judge outage parked return, across a restart", async () => {
    const words = new Words().set("m1-1", "the invoice");
    await pass((store) =>
      run(judged, [message({ seq: 1, id: "m1" })], {
        words,
        judge: judgeWith(() => DOWN).judge,
        store,
      }),
    );

    // A replica that declares no items re-sends the day: the words cannot be
    // placed, but nothing says the message left it.
    words.hide("m1-1");
    const up = judgeWith(() => YES);
    const gap = await pass((store) =>
      run(judged, [], { words, judge: up.judge, store, timeReachedMs: Date.parse(minute(600)) }),
    );
    expect(gap.firings).toEqual([]);
    expect(up.asked).toEqual([]);
    await pass((store) => {
      expect(store.pendingCount(WATCH_ID)).toBe(1);
      expect(store.itemLook(WATCH_ID, "msg", M1)).toBeNull();
      return Promise.resolve();
    });

    // The newer replica restores the message unchanged. The journal says
    // nothing about an unchanged message, so the retry is what decides it.
    words.restore("m1-1");
    const restored = await pass((store) =>
      run(judged, [], { words, judge: up.judge, store, timeReachedMs: Date.parse(minute(700)) }),
    );
    expect(firedItems(restored)).toEqual(["m1"]);
    expect(restored.firings[0]!.firedAt).toBe(minute(1));

    const after = await pass(async (store) => {
      expect(store.pendingCount(WATCH_ID)).toBe(0);
      return run(judged, [message({ seq: 2, id: "m1", at: 1 })], {
        words,
        judge: up.judge,
        store,
        timeReachedMs: Date.parse(minute(800)),
      });
    });
    expect(after.firings).toEqual([]);
  });

  it("settles as not matching when the item turns out to be gone, and never fires", async () => {
    const words = new Words().set("m1-1", "the invoice");
    await pass((store) =>
      run(judged, [message({ seq: 1, id: "m1" })], {
        words,
        judge: judgeWith(() => DOWN).judge,
        store,
      }),
    );
    words.hide("m1-1");
    const up = judgeWith(() => YES);
    await pass((store) =>
      run(judged, [], { words, judge: up.judge, store, timeReachedMs: Date.parse(minute(600)) }),
    );

    // The declaration returns without the message: it was deleted.
    words.forget("m1-1");
    const settled = await pass((store) =>
      run(judged, [], { words, judge: up.judge, store, timeReachedMs: Date.parse(minute(700)) }),
    );
    expect(settled.firings).toEqual([]);
    expect(up.asked).toEqual([]);
    await pass((store) => {
      expect(store.pendingCount(WATCH_ID)).toBe(0);
      expect(store.itemLook(WATCH_ID, "msg", M1)?.matched).toBe(false);
      return Promise.resolve();
    });
  });

  it("drops the wait when the item's removal is journaled", async () => {
    const words = new Words().set("m1-1", "the invoice");
    words.hide("m1-1");
    await pass((store) => run(exact, [message({ seq: 1, id: "m1" })], { words, store }));
    await pass((store) =>
      run(exact, [message({ seq: 2, id: "m1", at: 1, change: "removed" })], { words, store }),
    );
    words.restore("m1-1");

    const later = await pass((store) =>
      run(exact, [], { words, store, timeReachedMs: Date.parse(minute(700)) }),
    );
    expect(later.firings).toEqual([]);
    await pass((store) => {
      expect(store.pendingCount(WATCH_ID)).toBe(0);
      return Promise.resolve();
    });
  });

  it("decides a literal term read in the gap once the words return, firing once", async () => {
    const words = new Words().set("m1-1", "the invoice is attached");
    words.hide("m1-1");
    const first = await pass((store) =>
      run(exact, [message({ seq: 1, id: "m1" })], {
        words,
        store,
        timeReachedMs: Date.parse(minute(1)),
      }),
    );
    expect(first.firings).toEqual([]);
    await pass((store) => {
      expect(store.pendingCount(WATCH_ID)).toBe(1);
      expect(store.itemLook(WATCH_ID, "msg", M1)).toBeNull();
      return Promise.resolve();
    });

    // Not due yet: nothing is read again.
    const asked = words.asked.length;
    await pass((store) => run(exact, [], { words, store, timeReachedMs: Date.parse(minute(1)) }));
    expect(words.asked).toHaveLength(asked);

    words.restore("m1-1");
    const restored = await pass((store) =>
      run(exact, [], { words, store, timeReachedMs: Date.parse(minute(3)) }),
    );
    expect(firedItems(restored)).toEqual(["m1"]);
    const again = await pass((store) =>
      run(exact, [], { words, store, timeReachedMs: Date.parse(minute(300)) }),
    );
    expect(again.firings).toEqual([]);
  });

  it("gives up on words that stay unreadable past the wait", async () => {
    const words = new Words().set("m1-1", "the invoice is attached");
    words.hide("m1-1");
    const start = Date.parse(minute(1));
    await pass((store) =>
      run(exact, [message({ seq: 1, id: "m1" })], { words, store, timeReachedMs: start }),
    );

    const expired = await pass((store) =>
      run(exact, [], { words, store, timeReachedMs: start + ITEM_WORDS_WAIT_MS + 1 }),
    );
    expect(expired.firings).toEqual([]);
    await pass((store) => {
      expect(store.pendingCount(WATCH_ID)).toBe(0);
      expect(store.itemLook(WATCH_ID, "msg", M1)?.matched).toBe(false);
      return Promise.resolve();
    });
  });

  it("does not hold back a nomination parked behind it for the judge", async () => {
    const words = new Words().set("m1-1", "the invoice").set("m2-1", "another invoice");
    words.hide("m1-1");
    const down = judgeWith(() => DOWN);
    await pass((store) =>
      run(judged, [message({ seq: 1, id: "m1" }), message({ seq: 2, id: "m2" })], {
        words,
        judge: down.judge,
        store,
        timeReachedMs: Date.parse(minute(2)),
      }),
    );
    expect(down.asked.map((request) => request.item?.id)).toEqual(["m2"]);

    // m1 is not due for another reading; m2's judge is back.
    const up = judgeWith(() => YES);
    const trace = await pass((store) =>
      run(judged, [], {
        words,
        judge: up.judge,
        store,
        timeReachedMs: Date.parse(minute(2)) + 1_000,
      }),
    );
    expect(firedItems(trace)).toEqual(["m2"]);
  });
});

describe("item nodes feeding stateful nodes", () => {
  const fromMayaNode = itemNode({
    filter: { author: { person: MAYA } },
    output_map: { item: "$e.item.id", author: "$e.item.author.personId" },
  });

  it("a cooldown lets the first message through and holds the burst behind it", async () => {
    const watch = watchOf(
      [
        fromMayaNode,
        {
          id: "calm",
          type: "stateful.cooldown",
          inputs: { msg: { role: "arm", key: { author: ".author" } } },
          min_interval: "30 minutes",
          output_map: { item: "$n.msg.item" },
        },
      ],
      { input: "calm", output_map: { item: "$n.calm.item" } },
    );
    const trace = await run(watch, [
      message({ seq: 1, id: "m1", at: 0 }),
      message({ seq: 2, id: "m2", at: 5 }),
      message({ seq: 3, id: "m3", at: 10 }),
      message({ seq: 4, id: "m4", at: 45 }),
    ]);

    expect(trace.firings.map((f) => f.payload.item)).toEqual(["m1", "m4"]);
    expect(firedItems(trace)).toEqual(["m1", "m4"]);
  });

  it("a threshold over two item nodes fires when both kinds of message have arrived", async () => {
    const watch = watchOf(
      [
        itemNode({ id: "mention", filter: { flags: { required: ["mentionsSelf"] } } }),
        itemNode({ id: "reply", filter: { replyTo: "self" } }),
        {
          id: "both",
          type: "stateful.threshold",
          inputs: {
            mention: { role: "arm", key: { all: "'all'" } },
            reply: { role: "arm", key: { all: "'all'" } },
          },
          n: 2,
          deadline: "1 hours",
          on_collision: "ignore",
        },
      ],
      { input: "both" },
    );
    const trace = await run(watch, [
      message({ seq: 1, id: "a", flags: ["mentionsSelf"] }),
      message({ seq: 2, id: "b", flags: ["mentionsSelf"] }),
      message({ seq: 3, id: "c", parent: { itemId: "x", authorIsSelf: true } }),
    ]);

    expect(trace.firings.map((f) => f.seq)).toEqual([3]);
    // Both messages that satisfied it are the firing's evidence.
    expect(firedItems(trace).sort()).toEqual(["a", "c"]);
  });

  it("a sequence needs the first kind of message before the second", async () => {
    const watch = watchOf(
      [
        itemNode({ id: "asked", filter: { author: { isSelf: true } } }),
        itemNode({ id: "answered", filter: { replyTo: "self" } }),
        {
          id: "exchange",
          type: "stateful.sequence",
          inputs: {
            asked: { role: "arm", key: { all: "'all'" } },
            answered: { role: "arm", key: { all: "'all'" } },
          },
          order: ["asked", "answered"],
          deadline: "1 hours",
          on_collision: "ignore",
        },
      ],
      { input: "exchange" },
    );
    const reply = (seq: number, id: string) =>
      message({ seq, id, parent: { itemId: "q", authorIsSelf: true } });

    expect((await run(watch, [reply(1, "early")])).firings).toEqual([]);
    const trace = await run(watch, [
      reply(1, "early"),
      message({ seq: 2, id: "q", from: SELF }),
      reply(3, "a"),
    ]);
    expect(trace.firings.map((f) => f.seq)).toEqual([3]);
  });

  it("a wait armed by one message and cancelled by another fires only on silence", async () => {
    const watch = watchOf(
      [
        itemNode({ id: "mine", filter: { author: { isSelf: true } } }),
        itemNode({ id: "theirs", filter: { author: { isSelf: false } } }),
        {
          id: "silence",
          type: "stateful.wait",
          inputs: {
            mine: { role: "arm", key: { all: "'all'" } },
            theirs: { role: "cancel", key: { all: "'all'" } },
          },
          duration: "2 hours",
          on_collision: "reset",
        },
      ],
      { input: "silence" },
    );

    const answered = await run(watch, [
      message({ seq: 1, id: "q", from: SELF, at: 0 }),
      message({ seq: 2, id: "a", at: 30 }),
      message({ seq: 3, id: "later", from: JAMIE, at: 400, channel: "jamie" }),
    ]);
    expect(answered.firings).toEqual([]);

    const unanswered = await run(watch, [
      message({ seq: 1, id: "q", from: SELF, at: 0 }),
      message({ seq: 2, id: "unrelated", from: SELF, at: 400, source: "team-chat" }),
    ]);
    expect(unanswered.firings).toHaveLength(1);
    expect(firedItems(unanswered)).toEqual(["q"]);
  });
});

// ---------------------------------------------------------------------------

describe("document nodes on a journal that also carries items", () => {
  function chatDay(seq: number, op: "created" | "updated"): JournalEvent[] {
    const at = minute(seq);
    const docId = docOf("chat", "maya");
    return [
      {
        seq,
        kind: "doc.event",
        occurredAt: at,
        observedAt: at,
        payload: {
          op,
          docId,
          sourceId: "chat",
          providerId: "example",
          documentType: "chat",
          title: "maya — 1 June",
          contentHash: `day-${seq}`,
          semanticTime: at,
          contentChanged: op === "updated",
          changedFields: op === "updated" ? ["content"] : [],
          metadata: { extra: { channel: "maya", isGroup: false } },
          people: [
            { personId: SELF, role: "participant", isSelf: true },
            { personId: MAYA, role: "participant", isSelf: false },
          ],
        },
      },
    ];
  }

  const documentWatch = watchOf(
    [
      {
        id: "day",
        type: "source.document_event",
        filter: { source: "chat", event: ["created", "updated"] },
        output_map: { doc: "$e.docId" },
      },
    ],
    { input: "day", output_map: { doc: "$n.day.doc" } },
  );

  it("fires exactly as it does on the same journal without them", async () => {
    const documentsOnly = [...chatDay(1, "created"), ...chatDay(4, "updated")];
    const withItems = [
      ...chatDay(1, "created"),
      message({ seq: 2, id: "m1" }),
      message({ seq: 3, id: "m2" }),
      ...chatDay(4, "updated"),
      message({ seq: 5, id: "m1", at: 2, change: "edited", fingerprint: "m1-2" }),
      message({ seq: 6, id: "m2", at: 3, change: "removed" }),
    ];

    const plain = await run(documentWatch, documentsOnly);
    const mixed = await run(documentWatch, withItems);
    expect(mixed.firings).toEqual(plain.firings);
    expect(mixed.records).toEqual(plain.records);
    expect(mixed.firings.map((f) => f.seq)).toEqual([1, 4]);
    // A document firing names no item.
    expect(mixed.firings.every((f) => !("items" in f))).toBe(true);
  });

  it("an item node on that journal hears only the items", async () => {
    const trace = await run(single(), [
      ...chatDay(1, "created"),
      message({ seq: 2, id: "m1" }),
      ...chatDay(3, "updated"),
    ]);

    expect(trace.firings.map((f) => f.seq)).toEqual([2]);
  });

  it("both kinds of node in one watch each hear their own events", async () => {
    const watch = watchOf(
      [
        {
          id: "day",
          type: "source.document_event",
          filter: { source: "chat", event: ["created"] },
        },
        itemNode({ filter: { author: { person: MAYA } } }),
        {
          id: "either",
          type: "stateless.or",
          inputs: { day: { role: "arm" }, msg: { role: "arm" } },
        },
      ],
      { input: "either", output_map: { via: "$n.either.$fired_by" } },
    );
    const trace = await run(watch, [
      ...chatDay(1, "created"),
      message({ seq: 2, id: "m1" }),
      message({ seq: 3, id: "mine", from: SELF }),
    ]);

    expect(trace.firings.map((f) => [f.seq, f.payload.via])).toEqual([
      [1, "day"],
      [2, "msg"],
    ]);
    expect(trace.firings.map((f) => f.items?.map((i) => i.id))).toEqual([undefined, ["m1"]]);
  });
});

describe("events an item watch has no use for", () => {
  it("records nothing for items no node could match", () =>
    withStore(async (store) => {
      const watch = single({ filter: { author: { person: MAYA } }, recall: EXACT_INVOICE });
      const words = new Words();
      const trace = await run(
        watch,
        [
          message({ seq: 1, id: "a", from: JAMIE }),
          message({ seq: 2, id: "b", source: "team-chat" }),
          message({ seq: 3, id: "c", from: SELF, change: "edited" }),
        ],
        { words, store },
      );

      expect(trace.records).toEqual([]);
      expect(words.asked).toEqual([]);
      expect(store.itemLookCount(WATCH_ID)).toBe(0);
    }));
});

// ---------------------------------------------------------------------------

/**
 * Requests people actually make of a chat, each written out as the watch a
 * compiler should produce and run against a journal that contains the message
 * it is for and the near misses around it.
 */
describe("requests about single messages", () => {
  it("when Maya messages me about the invoice", async () => {
    const watch = single({
      filter: { author: { person: MAYA } },
      recall: {
        semantic: { query: "the invoice, billing, payment owed", threshold: 0.4 },
        lexical: { terms: ["invoice"], match: "token" },
      },
      judge: { proposition: "This message is about an invoice", output_schema: {} },
    });
    const words = new Words()
      .set("lunch-1", "Lunch on Friday?")
      .set("ask-1", "Did you get my invoice for the May work?")
      .set("mine-1", "Yes, the invoice arrived, paying it today")
      .set("jamie-1", "Unrelated, but my invoice template is broken")
      .set("bill-1", "Still waiting to be paid for May, by the way")
      .set("joke-1", "I will invoice you for that joke");
    const { judge, asked } = judgeWith((request) => (request.item?.id === "joke" ? NO : YES));
    const trace = await run(
      watch,
      [
        message({ seq: 1, id: "lunch" }),
        message({ seq: 2, id: "ask" }),
        message({ seq: 3, id: "mine", from: SELF }),
        message({ seq: 4, id: "jamie", from: JAMIE, channel: "jamie" }),
        message({ seq: 5, id: "bill" }),
        message({ seq: 6, id: "joke" }),
      ],
      {
        words,
        judge,
        // Only the message that never says the word is close in meaning.
        recall: { score: () => 0, scoreItem: (r) => (r.itemId === "bill" ? 0.7 : 0.1) },
      },
    );

    expect(firedItems(trace)).toEqual(["ask", "bill"]);
    // The owner's and Jamie's messages were never read, let alone judged.
    expect(asked.map((r) => r.item?.id)).toEqual(["ask", "bill", "joke"]);
    expect(words.asked).not.toContain("mine-1");
    expect(words.asked).not.toContain("jamie-1");
  });

  it("when anyone mentions me in #ops", async () => {
    const watch = watchOf(
      [
        itemNode({
          filter: {
            source: "team-chat",
            metadata: [{ path: "extra.channel", op: "eq", value: "ops" }],
            author: { isSelf: false },
            flags: { required: ["mentionsSelf"] },
          },
        }),
      ],
      { input: "msg", output_map: { item: "$n.msg.item" } },
    );
    const inOps = { source: "team-chat", channel: "ops", group: true };
    const trace = await run(watch, [
      message({ seq: 1, id: "plain", ...inOps, from: JAMIE }),
      message({ seq: 2, id: "mention", ...inOps, from: JAMIE, flags: ["mentionsSelf"] }),
      message({
        seq: 3,
        id: "self-mention",
        ...inOps,
        from: SELF,
        flags: ["fromSelf", "mentionsSelf"],
      }),
      message({
        seq: 4,
        id: "elsewhere",
        source: "team-chat",
        channel: "random",
        group: true,
        flags: ["mentionsSelf"],
      }),
      message({ seq: 5, id: "other-app", channel: "ops", group: true, flags: ["mentionsSelf"] }),
      message({ seq: 6, id: "bot", ...inOps, from: null, flags: ["mentionsSelf", "automated"] }),
      message({ seq: 7, id: "again", ...inOps, from: DAVID, flags: ["mentionsSelf"] }),
    ]);

    // The bot's mention has no author, so "anyone" — someone who is not the
    // owner — does not cover it.
    expect(firedItems(trace)).toEqual(["mention", "again"]);
  });

  it("when someone replies to my message in the family group", async () => {
    const watch = single({
      filter: {
        metadata: [{ path: "extra.channel", op: "eq", value: "family" }],
        author: { isSelf: false },
        replyTo: "self",
      },
    });
    const family = { channel: "family", group: true };
    const trace = await run(watch, [
      message({ seq: 1, id: "mine", ...family, from: SELF }),
      message({ seq: 2, id: "reply", ...family, parent: { itemId: "mine", authorIsSelf: true } }),
      message({ seq: 3, id: "chatter", ...family, from: JAMIE }),
      message({
        seq: 4,
        id: "reply-to-jamie",
        ...family,
        parent: { itemId: "chatter", authorIsSelf: false },
      }),
      message({
        seq: 5,
        id: "my-own-follow-up",
        ...family,
        from: SELF,
        parent: { itemId: "mine", authorIsSelf: true },
      }),
      message({ seq: 6, id: "dm-reply", parent: { itemId: "x", authorIsSelf: true } }),
      message({
        seq: 7,
        id: "second-reply",
        ...family,
        from: JAMIE,
        parent: { itemId: "mine", authorIsSelf: true },
      }),
    ]);

    expect(firedItems(trace)).toEqual(["reply", "second-reply"]);
  });

  it("when my manager messages me after 6pm", async () => {
    const raw = {
      watch: {
        name: WATCH_ID,
        ontology_fingerprint: "items-1",
        firing_policy: "stays_active",
        nodes: [
          itemNode({
            filter: { author: { person: DAVID } },
            output_map: { item: "$e.item.id", sent_at: "$e.item.at" },
          }),
          {
            id: "after_six",
            type: "stateless.transform",
            inputs: { msg: { role: "arm" } },
            query: "SELECT (hour($n.msg.sent_at) >= 18) AS fires",
            output_map: { item: "$n.msg.item" },
          },
        ],
        sink: { input: "after_six", output_map: { item: "$n.after_six.item" } },
      },
    };
    const validated = validateWatch(raw, ontology);
    expect(validated.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), "omnesis-watch-items-"));
    const analytics = await AnalyticsDatabase.materialize(ontology, dir);
    try {
      // `minute` counts from 09:00 UTC, so 540 minutes is 18:00.
      const trace = await new WatchEngine({
        watch: watchDslSchema.parse(raw).watch,
        ontology,
        journal: [
          message({ seq: 1, id: "morning", from: DAVID, at: 30 }),
          message({ seq: 2, id: "five-to-six", from: DAVID, at: 535 }),
          message({ seq: 3, id: "six", from: DAVID, at: 540 }),
          message({ seq: 4, id: "maya-late", at: 600 }),
          message({ seq: 5, id: "late", from: DAVID, at: 700 }),
        ],
        analytics,
        ...(validated.types ? { valueTypes: validated.types } : {}),
        judge: NEVER_JUDGED,
        recall: { score: () => 0 },
      }).run();

      expect(trace.firings.map((f) => f.payload.item)).toEqual(["six", "late"]);
      expect(firedItems(trace)).toEqual(["six", "late"]);
    } finally {
      analytics.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("when a bot posts a failed build", async () => {
    const watch = watchOf(
      [
        itemNode({
          filter: { source: "team-chat", flags: { required: ["automated"] } },
          recall: { lexical: { terms: ["build failed"], match: "phrase", exact: true } },
        }),
      ],
      { input: "msg", output_map: { item: "$n.msg.item" } },
    );
    const ci = { source: "team-chat", channel: "ci", group: true };
    const bot = { from: JAMIE, authorKind: "agent" as const, flags: ["automated"] };
    const words = new Words()
      .set("green-1", "Build passed on main (#4127)")
      .set("red-1", "Build failed on main (#4128): 3 tests")
      .set("human-1", "ugh, the build failed again")
      .set("red2-1", "BUILD FAILED on release/2.1 (#4131)");
    const trace = await run(
      watch,
      [
        message({ seq: 1, id: "green", ...ci, ...bot }),
        message({ seq: 2, id: "red", ...ci, ...bot }),
        message({ seq: 3, id: "human", ...ci, from: DAVID }),
        message({ seq: 4, id: "red2", ...ci, ...bot }),
      ],
      { words },
    );

    expect(firedItems(trace)).toEqual(["red", "red2"]);
    expect(words.asked).not.toContain("human-1");
  });

  it("when a message contains a tracking number", async () => {
    const watch = watchOf(
      [
        itemNode({
          filter: { source: ["chat", "team-chat"] },
          recall: {
            lexical: { terms: ["\\b[A-Z]{2}\\d{9}[A-Z]{2}\\b"], match: "regex", exact: true },
          },
        }),
      ],
      { input: "msg", output_map: { item: "$n.msg.item" } },
    );
    const words = new Words()
      .set("a-1", "It shipped! RR123456785GB")
      .set("b-1", "order number 123456785, no tracking yet")
      .set("c-1", "two parcels: LZ000111222CN and LZ000111223CN")
      .set("d-1", "RR12345GB is not long enough");
    const trace = await run(
      watch,
      [
        message({ seq: 1, id: "a" }),
        message({ seq: 2, id: "b" }),
        message({ seq: 3, id: "c", source: "team-chat" }),
        message({ seq: 4, id: "d" }),
      ],
      { words },
    );

    expect(firedItems(trace)).toEqual(["a", "c"]);
  });

  it("when Jamie hasn't replied to my message within 2 hours", async () => {
    const withJamie = [{ path: "extra.channel", op: "eq", value: "jamie" }];
    const watch = watchOf(
      [
        itemNode({
          id: "mine",
          filter: { metadata: withJamie, author: { isSelf: true } },
          output_map: { item: "$e.item.id", chat: "$e.metadata.extra.channel" },
        }),
        itemNode({
          id: "jamies",
          filter: { metadata: withJamie, author: { person: JAMIE } },
          output_map: { chat: "$e.metadata.extra.channel" },
        }),
        {
          id: "unanswered",
          type: "stateful.wait",
          inputs: {
            mine: { role: "arm", key: { chat: ".chat" } },
            jamies: { role: "cancel", key: { chat: ".chat" } },
          },
          duration: "2 hours",
          on_collision: "ignore",
          output_map: { item: "$n.mine.item" },
        },
      ],
      { input: "unanswered", output_map: { item: "$n.unanswered.item" } },
    );
    const jamie = { channel: "jamie" };
    const trace = await run(watch, [
      // Answered within the two hours.
      message({ seq: 1, id: "q1", ...jamie, from: SELF, at: 0 }),
      message({ seq: 2, id: "a1", ...jamie, from: JAMIE, at: 45 }),
      // Not answered: Maya writing elsewhere is not Jamie replying.
      message({ seq: 3, id: "q2", ...jamie, from: SELF, at: 200 }),
      message({ seq: 4, id: "maya", at: 230 }),
      message({ seq: 5, id: "late", ...jamie, from: JAMIE, at: 400 }),
    ]);

    expect(trace.firings.map((f) => f.payload.item)).toEqual(["q2"]);
    // Due two hours after the message was written, on the message's own clock.
    expect(trace.firings[0]!.firedAt).toBe(minute(320));
    expect(firedItems(trace)).toEqual(["q2"]);
  });

  it("when I get three messages from the same person within ten minutes", async () => {
    const watch = watchOf(
      [
        itemNode({
          filter: { author: { isSelf: false } },
          output_map: { item: "$e.item.id", author: "$e.item.author.personId" },
        }),
        {
          id: "burst",
          type: "stateful.persistence",
          inputs: { msg: { role: "arm", key: { author: "coalesce(.author, 'unknown')" } } },
          duration: "10 minutes",
          min_events: 3,
          output_map: { author: "$n.msg.author" },
        },
      ],
      { input: "burst", output_map: { author: "$n.burst.author" } },
    );
    const trace = await run(watch, [
      // Three people, one message each: three messages, no one person's burst.
      message({ seq: 1, id: "m1", at: 0 }),
      message({ seq: 2, id: "j1", from: JAMIE, at: 1 }),
      message({ seq: 3, id: "d1", from: DAVID, at: 2 }),
      // Jamie's second and third, the third outside ten minutes of the first.
      message({ seq: 4, id: "j2", from: JAMIE, at: 6 }),
      message({ seq: 5, id: "j3", from: JAMIE, at: 14 }),
      // Maya's burst, the owner's own message in the middle of it.
      message({ seq: 6, id: "m2", at: 30 }),
      message({ seq: 7, id: "mine", from: SELF, at: 31 }),
      message({ seq: 8, id: "m3", at: 32 }),
      message({ seq: 9, id: "m4", at: 33 }),
    ]);

    expect(trace.firings.map((f) => [f.seq, f.payload.author])).toEqual([[9, MAYA]]);
    // A persistence firing is evidenced by the arm that completed it.
    expect(firedItems(trace)).toEqual(["m4"]);
  });

  it("counts a redelivered message once towards such a burst", async () => {
    const watch = watchOf(
      [
        itemNode({
          filter: { author: { isSelf: false } },
          output_map: { author: "$e.item.author.personId" },
        }),
        {
          id: "burst",
          type: "stateful.persistence",
          inputs: { msg: { role: "arm", key: { author: "coalesce(.author, 'unknown')" } } },
          duration: "10 minutes",
          min_events: 3,
        },
      ],
      { input: "burst" },
    );
    const trace = await run(watch, [
      message({ seq: 1, id: "m1", at: 0 }),
      message({ seq: 2, id: "m1", at: 0 }),
      message({ seq: 3, id: "m1", at: 0, change: "edited", fingerprint: "m1-2" }),
      message({ seq: 4, id: "m2", at: 1 }),
    ]);

    expect(trace.firings).toEqual([]);
  });
});

describe("a host that answers off the main thread", () => {
  const judged = single({
    recall: {
      semantic: { query: "an invoice", threshold: 0.4 },
      lexical: { terms: ["invoice"], match: "token" },
    },
    judge: ABOUT_INVOICE,
  });
  const later = <T>(value: T): Promise<T> =>
    new Promise((resolve) => setImmediate(() => resolve(value)));

  it("waits for words, a score and a verdict that each arrive later", () =>
    withStore(async (store) => {
      const judge: JudgeProvider = {
        judge: (request) => later(request.item?.id === "m2" ? NO : YES),
      };
      const trace = await new WatchEngine({
        watch: judged,
        ontology,
        journal: [
          message({ seq: 1, id: "m1" }),
          message({ seq: 2, id: "m2" }),
          message({ seq: 3, id: "m3" }),
        ],
        analytics: { query: () => Promise.resolve({ columns: [], rows: [] }) },
        judge,
        recall: { score: () => 0, scoreItem: (r) => later(r.itemId === "m3" ? 0.8 : 0.1) },
        itemText: ({ event }) =>
          later({
            text: event.item.id === "m3" ? "you owe me for March" : "about the invoice",
            context: [],
          }),
        store,
      }).run();

      expect(firedItems(trace)).toEqual(["m1", "m3"]);
      expect(store.firings(WATCH_ID)).toHaveLength(2);
      expect(
        store.itemLook(WATCH_ID, "msg", { sourceId: "chat", streamId: "", itemId: "m2" })?.matched,
      ).toBe(false);
    }));

  it("fires nothing, and marks nothing as looked at, when reading the words fails", () =>
    withStore(async (store) => {
      const { judge, asked } = judgeWith(() => YES);
      const trace = await new WatchEngine({
        watch: judged,
        ontology,
        journal: [message({ seq: 1, id: "m1" })],
        analytics: { query: () => Promise.resolve({ columns: [], rows: [] }) },
        judge,
        recall: { score: () => 0, scoreItem: () => 0.9 },
        itemText: () => Promise.reject(new Error("the document store is locked")),
        store,
      }).run();

      expect(trace.firings).toEqual([]);
      expect(asked).toEqual([]);
      // Not settled as a message that did not match: nobody read it.
      expect(
        store.itemLook(WATCH_ID, "msg", { sourceId: "chat", streamId: "", itemId: "m1" }),
      ).toBeNull();
    }));
});
