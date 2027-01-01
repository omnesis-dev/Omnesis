// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Items beside everything that predates them, on real gateways.
 *
 * Two installs. The first is a fleet in transition: one collector on a build
 * that declares items and one that does not, both hosting the same replicated
 * chat source, plus a source only the old collector hosts and one whose
 * collector upgrades and resyncs. The second is one source living through its
 * own upgrade: its documents arrive without items, watches are compiled over
 * them, its profile then gains items, a message watch added that instant hears
 * the messages that arrive from then on and none the gateway already held, and
 * each eligible watch is recompiled to read messages by the gateway's own look.
 *
 * Substituted at the production inference seam: the `watch-compiler` model, by
 * a scripted server that answers each request with a fixed watch document and
 * counts what it was asked.
 */

import "./synth-env.js";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { HttpGatewayClient } from "@omnesis/gateway-client";
import beeper from "@omnesis/provider-beeper";
import { documentItemsProblem, type DocumentInput } from "@omnesis/types";
import {
  promptTextOf,
  startOpenAiServer,
  type OpenAiServerHandle,
} from "./brain-bench/openai-server.js";
import { MultiCollectorHarness, type PairedCollector } from "./multi-collector-harness.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import {
  addWatch,
  awaitEvaluated,
  awaitFiredItems,
  changes,
  DAVID,
  DAY_MS,
  dayExternalId,
  documentId,
  docEvents,
  documentWatch,
  firedItemIds,
  firingsOf,
  itemEvents,
  itemWatch,
  JAMIE,
  ledgerCaughtUp,
  ledgerSize,
  liveWindowStart,
  MAYA,
  MINUTE_MS,
  newChat,
  PLATFORMS,
  profileEntry,
  refusalCodes,
  renderChats,
  renderDay,
  reportSyncPhase,
  say,
  sourceIdOf,
  until,
  utcDay,
  watchStatus,
  type Chat,
  type ChatMessage,
  type ChatPlatform,
  type GatewayJson,
} from "./watch-items-helpers.js";
import type { DocumentEventProfilePublication } from "@omnesis/source-sdk";

const SLACK = PLATFORMS.slack;
const BEEPER = PLATFORMS.beeper;
const TELEGRAM = PLATFORMS.telegram;

type DocumentView = Record<string, unknown> & {
  id: string;
  content: string;
  items?: { id: string }[];
};

/** The fields of a document read that do not depend on when it was read. */
const STABLE_FIELDS = [
  "id",
  "title",
  "content",
  "contentHash",
  "externalId",
  "sourceId",
  "metadata",
];

/**
 * A document read with items differs from the same document read without them
 * by the fields items add and by nothing else.
 */
function expectSameDocument(withItems: DocumentView, without: DocumentView): void {
  const added = new Set(["items", "itemNoun", "continuation"]);
  const keys = (view: DocumentView): string[] =>
    Object.keys(view)
      .filter((key) => !added.has(key))
      .sort();
  expect(keys(withItems)).toEqual(keys(without));
  for (const field of STABLE_FIELDS) expect(withItems[field], field).toEqual(without[field]);
}

/**
 * How far past the moment of writing a message written "now" is dated, so that
 * a platform that keeps whole seconds still dates it after the gateway's last
 * store.
 */
const SOON_MS = 5_000;

/** Register an account of a platform's source as hosted by a collector. */
async function register(
  collector: PairedCollector,
  platform: ChatPlatform,
): Promise<{ errors?: unknown[] }> {
  const response = await fetch(`${collector.gatewayBase}/devices/sources/bulk-upsert`, {
    method: "POST",
    headers: { Authorization: `Bearer ${collector.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      sources: [{ type: platform.sourceType, accountId: platform.accountId, enabled: true }],
    }),
  });
  const body = (await response.json()) as { errors?: unknown[] };
  expect(response.ok, JSON.stringify(body)).toBe(true);
  return body;
}

describe("a fleet where one collector declares items and one does not", () => {
  let harness: MultiCollectorHarness;
  let oldBox: PairedCollector;
  let newBox: PairedCollector;
  let json: GatewayJson;
  let watchDb: string;
  let live: number;

  const slack = sourceIdOf(SLACK);
  const beeper = sourceIdOf(BEEPER);
  const telegram = sourceIdOf(TELEGRAM);

  const push = (collector: PairedCollector, documents: DocumentInput[]): Promise<void> =>
    new HttpGatewayClient(collector.gatewayBase, collector.token).upsertDocuments(documents);

  const stored = (sourceId: string, platform: ChatPlatform, chat: Chat, day: string): string => {
    const id = documentId(harness.getDbPath(), sourceId, dayExternalId(platform, chat, day));
    if (!id) throw new Error(`no stored document for ${chat.name} on ${day}`);
    return id;
  };
  const read = (id: string): Promise<DocumentView> => json<DocumentView>(`/documents/${id}`);

  async function foundIn(phrase: string): Promise<string[]> {
    const response = await json<{ results?: { id: string }[] }>(
      `/documents/search?q=${encodeURIComponent(phrase)}&limit=10`,
    );
    return (response.results ?? []).map((result) => result.id);
  }

  /** A message in a chat kept for the purpose, announced: the journal has drained to here. */
  let barrierChat: Chat;
  let barrierAt = 0;
  async function barrier(): Promise<void> {
    barrierAt += 1_000;
    const message = say(barrierChat, DAVID, live + 100 * MINUTE_MS + barrierAt, "Barrier line");
    await push(newBox, renderDay(SLACK, barrierChat, utcDay(message.at)));
    const id = SLACK.itemId(barrierChat, message);
    await until(
      `the barrier message ${id} to be announced`,
      () => itemEvents(watchDb, slack).filter((event) => event.item.id === id).length,
      (count) => count === 1,
    );
  }

  beforeAll(async () => {
    harness = new MultiCollectorHarness({ extraGatewayEnv: { OMNESIS_EXPERIMENTAL: "1" } });
    await harness.start();
    json = (path, init) => harness.json(path, init);
    watchDb = join(harness.gatewayConfigDir, "watch.db");
    await json("/admin/lab/watches", { method: "PUT", body: JSON.stringify({ enabled: true }) });
    await json("/admin/source-document-profiles", {
      method: "POST",
      // The chat source's profile comes from the collector that knows items;
      // the other source is described by a build that does not.
      body: JSON.stringify({
        entries: [
          profileEntry(SLACK),
          profileEntry(BEEPER, { items: false }),
          // This one's collector upgrades in the course of the suite.
          profileEntry(TELEGRAM, { items: false }),
        ],
      }),
    });
    const replicated = { [SLACK.sourceType]: "replicated" as const };
    newBox = await harness.addCollector({
      name: "new-build",
      hostableSourceTypes: [SLACK.sourceType, TELEGRAM.sourceType],
      multiDeviceModes: replicated,
      syncLease: true,
    });
    oldBox = await harness.addCollector({
      name: "old-build",
      hostableSourceTypes: [SLACK.sourceType, BEEPER.sourceType],
      multiDeviceModes: replicated,
      syncLease: true,
    });
    expect((await register(newBox, SLACK)).errors ?? []).toEqual([]);
    expect((await register(oldBox, SLACK)).errors ?? []).toEqual([]);
    expect((await register(oldBox, BEEPER)).errors ?? []).toEqual([]);
    expect((await register(newBox, TELEGRAM)).errors ?? []).toEqual([]);
    live = liveWindowStart();
    barrierChat = newChat("Barrier", false, [DAVID]);
  }, 240_000);

  afterAll(async () => {
    await harness.destroy();
  }, 60_000);

  test("the gateway says it serves document items", async () => {
    const status = await json<{ capabilities: Record<string, unknown> }>("/status");
    expect(status.capabilities["documentItems"]).toEqual({ min: 1, max: 1 });
    const health = (await (await fetch(`${harness.gatewayUrl}/health`)).json()) as {
      capabilities: Record<string, unknown>;
    };
    expect(health.capabilities["documentItems"]).toEqual({ min: 1, max: 1 });
  });

  test("documents from a collector that predates items are stored, found, and fire a document watch once each", async () => {
    const day = utcDay(live);
    const mayaChat = newChat("Maya Reeves", false, [MAYA]);
    const jamieChat = newChat("Jamie Lopez", false, [JAMIE]);
    const watch = await addWatch(
      json,
      documentWatch("old-build-locksmith", BEEPER.sourceType, "locksmith"),
    );
    expect(
      await refusalCodes(json, itemWatch("old-build-messages", BEEPER.sourceType)),
      "a message watch was accepted on a source that declares no items",
    ).toContain("ITEM_SOURCE_WITHOUT_ITEMS");

    say(mayaChat, MAYA, live + 1 * MINUTE_MS, "The locksmith comes at nine");
    say(jamieChat, JAMIE, live + 2 * MINUTE_MS, "Lunch at the corner place");
    const legacy = [
      ...renderDay(BEEPER, mayaChat, day, { items: false }),
      ...renderDay(BEEPER, jamieChat, day, { items: false }),
    ];
    for (const document of legacy) {
      expect(document).not.toHaveProperty("items");
      expect(document).not.toHaveProperty("continuation");
    }
    await push(oldBox, legacy);
    const mayaDay = stored(beeper, BEEPER, mayaChat, day);
    const jamieDay = stored(beeper, BEEPER, jamieChat, day);

    const view = await read(mayaDay);
    expect(view.content).toContain("The locksmith comes at nine");
    for (const field of ["items", "itemNoun", "continuation"]) {
      expect(view, field).not.toHaveProperty(field);
    }
    expect(await foundIn("locksmith comes at nine")).toEqual([mayaDay]);

    const fired = async (): Promise<string[][]> =>
      (await firingsOf(json, watch)).map((firing) => firing.documents.map((each) => each.id));
    await until("the document watch to fire on the day", fired, (found) => found.length === 1);

    // A second matching message in the same day is the same document: no
    // second firing. A matching message in another chat's day is another.
    say(mayaChat, MAYA, live + 3 * MINUTE_MS, "Tell the locksmith the side door too");
    await push(oldBox, renderDay(BEEPER, mayaChat, day, { items: false }));
    say(jamieChat, JAMIE, live + 4 * MINUTE_MS, "Is the locksmith still there");
    await push(oldBox, renderDay(BEEPER, jamieChat, day, { items: false }));
    // The other chat's message was pushed last, so a watch that has fired on
    // it has already been shown the second message of the first chat's day.
    await until("the document watch to fire on the other day", fired, (found) => found.length >= 2);
    await awaitEvaluated(json, watch);
    expect((await fired()).map((ids) => ids[0]).sort()).toEqual([mayaDay, jamieDay].sort());
    for (const firing of await firingsOf(json, watch)) expect(firing.items ?? []).toEqual([]);
    expect(itemEvents(watchDb, beeper), "a source without items journaled items").toEqual([]);
  }, 240_000);

  test("a re-send from the old collector keeps the items while the body is unchanged", async () => {
    const day = utcDay(live);
    const studio = newChat("Studio Northstar", true, [MAYA, JAMIE, DAVID]);
    say(studio, MAYA, live + 10 * MINUTE_MS, "Kiln is booked for Thursday");
    say(studio, JAMIE, live + 11 * MINUTE_MS, "I will bring the shelves");
    say(studio, "self", live + 12 * MINUTE_MS, "Thanks both");
    const prefix = `${SLACK.chatId(studio)}:`;

    // The old collector synced the day first, before anything knew its items.
    await push(oldBox, renderDay(SLACK, studio, day, { items: false }));
    const id = stored(slack, SLACK, studio, day);
    const plain = await read(id);
    expect(plain).not.toHaveProperty("items");

    await push(newBox, renderDay(SLACK, studio, day));
    const itemized = await read(id);
    expect(itemized.items?.map((item) => item.id)).toEqual(
      studio.messages.map((message) => SLACK.itemId(studio, message)),
    );
    expect(itemized["itemNoun"]).toBe("message");
    // Items are added to the document's read; nothing else about it moved.
    expectSameDocument(itemized, plain);

    await push(oldBox, renderDay(SLACK, studio, day, { items: false }));
    // Who wrote each item resolves to a person in its own time, so what is
    // compared is what the declaration itself says: the ids, in order.
    expect(
      (await read(id)).items?.map((item) => item.id),
      "an old collector's re-send dropped the items",
    ).toEqual(itemized.items?.map((item) => item.id));

    // The day arrived minutes old on a source that declares items, so the
    // messages it turned out to hold are news: each is announced, once, and
    // the old collector's re-send announces and removes nothing.
    await barrier();
    expect(
      changes(itemEvents(watchDb, slack).filter((event) => event.item.id.startsWith(prefix))),
    ).toEqual(studio.messages.map((message) => `added:${SLACK.itemId(studio, message)}`));
  }, 180_000);

  test("a new message reaches a message watch once, whichever collector delivers the day first", async () => {
    const day = utcDay(live);
    const crew = newChat("Trail Crew", true, [MAYA, JAMIE]);
    const first = say(crew, MAYA, live + 20 * MINUTE_MS, "Meet at the north gate");
    const watch = await addWatch(
      json,
      itemWatch("fleet-crew", SLACK.sourceType, {
        metadata: [{ path: SLACK.chatNameField, op: "eq", value: crew.name }],
      }),
    );
    await push(newBox, renderDay(SLACK, crew, day));
    await awaitFiredItems(json, watch, [SLACK.itemId(crew, first)], "the first message");
    const id = stored(slack, SLACK, crew, day);

    // The old collector is first with the next message: a newer body, no items.
    const second = say(crew, JAMIE, live + 21 * MINUTE_MS, "North gate, got it");
    await push(oldBox, renderDay(SLACK, crew, day, { items: false }));
    const stale = await read(id);
    expect(stale.content).toContain("North gate, got it");
    expect(stale, "items describing an older body were served").not.toHaveProperty("items");

    // The new collector delivers the same day: the items are back.
    await push(newBox, renderDay(SLACK, crew, day));
    expect((await read(id)).items).toHaveLength(2);
    await awaitFiredItems(
      json,
      watch,
      [SLACK.itemId(crew, first), SLACK.itemId(crew, second)],
      "both messages, once each",
      60_000,
    );
    await awaitEvaluated(json, watch);
    expect(await firedItemIds(json, watch)).toEqual(
      [SLACK.itemId(crew, first), SLACK.itemId(crew, second)].sort(),
    );
  }, 180_000);

  test("a day both members deliver in turn announces each message once and removes none", async () => {
    const day = utcDay(live);
    const choir = newChat("Example Choir", true, [MAYA, DAVID]);
    const prefix = `${SLACK.chatId(choir)}:`;
    const journaled = (): string[] =>
      changes(itemEvents(watchDb, slack).filter((event) => event.item.id.startsWith(prefix)));
    const watch = await addWatch(
      json,
      itemWatch("fleet-choir", SLACK.sourceType, {
        metadata: [{ path: SLACK.chatNameField, op: "eq", value: choir.name }],
      }),
    );

    // The member that declares items delivers the day's first message.
    const first = say(choir, MAYA, live + 25 * MINUTE_MS, "Rehearsal moved to the hall");
    await push(newBox, renderDay(SLACK, choir, day));
    await awaitFiredItems(json, watch, [SLACK.itemId(choir, first)], "the first message");
    const id = stored(slack, SLACK, choir, day);
    const bodiesJournaled = (): number =>
      docEvents(watchDb, slack).filter((event) => event.docId === id).length;
    const before = bodiesJournaled();

    // The member that does not is first with the second: a grown body and no
    // declaration, which the journal reads in a drain of its own.
    const second = say(choir, DAVID, live + 26 * MINUTE_MS, "Hall is fine, same time");
    await push(oldBox, renderDay(SLACK, choir, day, { items: false }));
    await until("the grown body to be journaled", bodiesJournaled, (count) => count > before);
    expect(await read(id)).not.toHaveProperty("items");
    expect(journaled(), "a body with no declaration was read as a statement about items").toEqual([
      `added:${SLACK.itemId(choir, first)}`,
    ]);

    // The declaring member sends the same day: the second message is news,
    // the first is the one the ledger already knew.
    await push(newBox, renderDay(SLACK, choir, day));
    const both = [SLACK.itemId(choir, first), SLACK.itemId(choir, second)];
    await awaitFiredItems(json, watch, both, "both messages, once each");
    await barrier();
    await awaitEvaluated(json, watch);
    expect(await firedItemIds(json, watch)).toEqual([...both].sort());
    expect(journaled(), "a message was removed and added again across the gap").toEqual(
      both.map((itemId) => `added:${itemId}`),
    );
    expect(ledgerSize(watchDb, slack, prefix)).toBe(2);
  }, 180_000);

  test("a declaration that does not describe the body is dropped and the document kept", async () => {
    const day = utcDay(live);
    const club = newChat("Clay Club", true, [MAYA, DAVID]);
    say(club, MAYA, live + 30 * MINUTE_MS, "Wedging table is free");
    say(club, DAVID, live + 31 * MINUTE_MS, "Reclaim bucket is full");
    const [sound] = renderDay(SLACK, club, day) as [DocumentInput];
    const broken = JSON.parse(JSON.stringify(sound)) as DocumentInput;
    const last = broken.items?.items.at(-1);
    if (!last) throw new Error("the day rendered no items");
    last.end = broken.content.length + 40;
    expect(documentItemsProblem(broken.content, broken.items)).not.toBeNull();

    await push(newBox, [broken]);
    const id = stored(slack, SLACK, club, day);
    const view = await read(id);
    expect(view.content).toBe(sound.content);
    expect(view).not.toHaveProperty("items");
    expect(await foundIn("Reclaim bucket is full")).toEqual([id]);

    // The same body with a sound declaration is all it takes to have items.
    await push(newBox, [sound]);
    expect((await read(id)).items).toHaveLength(2);
  }, 120_000);

  test("a resync after a collector's upgrade announces no message the gateway held, and hears each one written since", async () => {
    // Messages the gateway stores before the upgrade were written before it
    // stored them, as a collector's are.
    const written = Date.now() - 3 * MINUTE_MS;
    const day = utcDay(written);
    const garden = newChat("Example Garden", true, [MAYA, JAMIE]);
    const shed = newChat("Example Shed", true, [DAVID, JAMIE]);
    say(garden, MAYA, written, "Beans are up");
    say(garden, JAMIE, written + 1_000, "Watering can is by the tap");
    say(shed, DAVID, written + 2_000, "Rake is back on its hook");
    const prefixes = [garden, shed].map((chat) => `${TELEGRAM.chatId(chat)}:`);

    // Before its upgrade the collector sends days with no items, and the
    // journal carries them as documents.
    await push(newBox, renderChats(TELEGRAM, [garden, shed], { items: false }));
    const gardenDay = stored(telegram, TELEGRAM, garden, day);
    const shedDay = stored(telegram, TELEGRAM, shed, day);
    await until(
      "both days to be journaled as documents",
      () => new Set(docEvents(watchDb, telegram).map((event) => event.docId)),
      (journaled) => journaled.has(gardenDay) && journaled.has(shedDay),
    );
    expect(await read(gardenDay)).not.toHaveProperty("items");

    // The upgrade: the source's profile gains items, and a message watch is
    // added the moment it does.
    await json("/admin/source-document-profiles", {
      method: "POST",
      body: JSON.stringify({ entries: [profileEntry(TELEGRAM, { outputRevision: 2 })] }),
    });
    const watch = await addWatch(json, itemWatch("after-the-resync", TELEGRAM.sourceType), 0);

    // The upgraded collector resyncs: everything it holds, now with items.
    // One day gained a message since the gateway last stored anything of the
    // source, and it arrives as part of the replay: it is news all the same.
    await reportSyncPhase(json, newBox, telegram, "bootstrap");
    const duringResync = say(garden, JAMIE, Date.now() + SOON_MS, "Slugs got the lettuce");
    await push(newBox, renderChats(TELEGRAM, [garden, shed]));
    await until(
      "the journal to have read every resynced day",
      () => ledgerCaughtUp(harness.getDbPath(), watchDb, telegram),
      (caughtUp) => caughtUp,
    );
    await reportSyncPhase(json, newBox, telegram, "incremental");
    expect(
      prefixes.reduce((held, prefix) => held + ledgerSize(watchDb, telegram, prefix), 0),
      "the ledger did not learn what the resync delivered",
    ).toBe(4);

    await awaitFiredItems(
      json,
      watch,
      [TELEGRAM.itemId(garden, duringResync)],
      "the message written during the resync, and nothing the gateway held before it",
    );

    const liveMessage = say(shed, DAVID, Date.now() + SOON_MS, "Who has the loppers");
    await push(newBox, renderChats(TELEGRAM, [shed]));
    const heard = [TELEGRAM.itemId(garden, duringResync), TELEGRAM.itemId(shed, liveMessage)];
    await awaitFiredItems(json, watch, heard, "the two messages written since the upgrade");
    await awaitEvaluated(json, watch);
    expect((await firedItemIds(json, watch)).sort()).toEqual([...heard].sort());
    expect(
      changes(itemEvents(watchDb, telegram)).sort(),
      "a resync announced a message the gateway already held",
    ).toEqual(heard.map((id) => `added:${id}`).sort());
    expect(await watchStatus(json, watch)).toBe("active");
  }, 240_000);
});

// ── One source through its own upgrade ──────────────────────────────────────

const EXAMPLE: ChatPlatform = {
  ...PLATFORMS.beeper,
  sourceType: "example-chat",
  providerType: "example-chat",
  accountId: "main",
};

const KILN = "Tell me when somebody mentions the kiln in my example chats";
const FERRY = "Tell me when somebody mentions the ferry in my example chats";
const MAIL = "Tell me whenever a new fictional email arrives";
const GATEWAY_NOTE = "Note from the gateway: this request already runs as a watch";

function documentPlan(name: string, source: string, term: string | null): Record<string, unknown> {
  return {
    decision: "compile",
    watch: {
      name,
      firing_policy: "stays_active",
      nodes: [
        {
          id: "document",
          type: "source.document_event",
          filter: { source, event: term === null ? ["created"] : ["created", "updated"] },
          ...(term === null
            ? {}
            : { recall: { lexical: { terms: [term], match: "token", exact: true } } }),
          output_map: { doc: "$e.docId" },
        },
      ],
      sink: { input: "document", output_map: { doc: "$n.document.doc" } },
    },
  };
}

function itemPlan(
  name: string,
  term: string,
  flag?: string,
  source: string = EXAMPLE.sourceType,
): Record<string, unknown> {
  return {
    decision: "compile",
    watch: {
      name,
      firing_policy: "stays_active",
      nodes: [
        {
          id: "message",
          type: "source.document_item",
          filter: {
            source,
            ...(flag === undefined ? {} : { flags: { required: [flag] } }),
          },
          recall: { lexical: { terms: [term], match: "token", exact: true } },
          output_map: { doc: "$e.docId", item: "$e.item.id" },
        },
      ],
      sink: { input: "message", output_map: { doc: "$n.message.doc", item: "$n.message.item" } },
    },
  };
}

interface RecompileRow {
  watch_id: string;
  outcome: string;
  detail: string | null;
}

/** Every recompile ending a gateway has recorded. */
function recompilesIn(watchDb: string): RecompileRow[] {
  const db = new Database(watchDb, { readonly: true, fileMustExist: true, timeout: 10_000 });
  try {
    return db
      .prepare<[], RecompileRow>("SELECT watch_id, outcome, detail FROM watch_item_recompiles")
      .all();
  } finally {
    db.close();
  }
}

/** The reasons of a watch's revisions, oldest first. */
function revisionReasons(watchDb: string, watchId: string): string[] {
  const db = new Database(watchDb, { readonly: true, fileMustExist: true, timeout: 10_000 });
  try {
    return db
      .prepare<[string], { reason: string }>(
        "SELECT reason FROM watch_definition_revisions WHERE watch_id = ? ORDER BY revision",
      )
      .all(watchId)
      .map((row) => row.reason);
  } finally {
    db.close();
  }
}

/**
 * Take the recompiler's look now, as its periodic task would in its own time.
 * Answers the watch whose recompile the look started, or null.
 */
async function recompilerLook(json: GatewayJson): Promise<string | null> {
  const { result } = await json<{ result: unknown }>(
    "/admin/background/run/watchV2.itemRecompile.tick?timeoutMs=60000",
    { method: "POST" },
  );
  const tick = [result, (result as { value?: unknown } | null)?.value].find(
    (each): each is { started: string | null } =>
      typeof each === "object" && each !== null && "started" in each,
  );
  if (!tick) throw new Error(`the look answered ${JSON.stringify(result)}`);
  return tick.started;
}

describe("a source that starts declaring items", () => {
  let harness: SyntheticE2EHarness;
  let compiler: OpenAiServerHandle;
  let json: GatewayJson;
  let watchDb: string;
  let live: number;
  /** Every request the scripted compiler answered: which sentence, and whether the gateway's note was on it. */
  const asked: { request: string; noted: boolean }[] = [];

  const source = sourceIdOf(EXAMPLE);
  let workshop: Chat;
  let crew: Chat;
  /** A chat the collector does not re-send when it upgrades: held, and never read for items. */
  let pantry: Chat;
  let kiln: string;
  let ferry: string;
  let mail: string;
  let glaze: string;
  let everyMessage: string;
  const m: Record<string, ChatMessage> = {};

  async function push(documents: DocumentInput[]): Promise<void> {
    await harness.getGatewayClient().upsertDocuments(documents);
  }
  const stored = (chat: Chat, day: string): string => {
    const id = documentId(harness.getDbPath(), source, dayExternalId(EXAMPLE, chat, day));
    if (!id) throw new Error(`no stored document for ${chat.name} on ${day}`);
    return id;
  };
  const read = (id: string): Promise<DocumentView> => json<DocumentView>(`/documents/${id}`);
  const dslOf = async (id: string): Promise<string> =>
    JSON.stringify(
      (await json<{ watch: { dsl: unknown } }>(`/admin/watch/watches/${id}`)).watch.dsl,
    );
  const firingCount = async (id: string): Promise<number> => (await firingsOf(json, id)).length;
  const notedFor = (request: string): number =>
    asked.filter((call) => call.request === request && call.noted).length;

  async function compile(request: string): Promise<string> {
    const compiled = await json<{ compiled: boolean; watch: { id: string } }>(
      "/admin/watch/compile",
      { method: "POST", body: JSON.stringify({ request }) },
    );
    expect(compiled.compiled, request).toBe(true);
    return compiled.watch.id;
  }

  const recompiles = (): RecompileRow[] => recompilesIn(watchDb);
  const endingOf = (watchId: string): RecompileRow | undefined =>
    recompiles().find((row) => row.watch_id === watchId);
  const look = (): Promise<string | null> => recompilerLook(json);

  beforeAll(async () => {
    compiler = await startOpenAiServer({
      modelId: "scripted-watch-compiler",
      respond: (messages) => {
        const prompt = promptTextOf(messages);
        const request = [KILN, FERRY, MAIL].find((each) => prompt.includes(each));
        if (!request) return { kind: "text", text: "Nothing to do." };
        const noted = prompt.includes(GATEWAY_NOTE);
        asked.push({ request, noted });
        let plan: Record<string, unknown>;
        if (request === MAIL) plan = documentPlan("new-mail", "gmail", null);
        else if (request === KILN) {
          plan = noted
            ? itemPlan("kiln-mentions", "kiln")
            : documentPlan("kiln-mentions", EXAMPLE.sourceType, "kiln");
        } else {
          // Asked again with the note, this compiler writes a watch the source
          // cannot answer: its messages carry no `system` flag.
          plan = noted
            ? itemPlan("ferry-mentions", "ferry", "system")
            : documentPlan("ferry-mentions", EXAMPLE.sourceType, "ferry");
        }
        return { kind: "text", text: `\`\`\`json\n${JSON.stringify(plan, null, 2)}\n\`\`\`` };
      },
    });
    harness = new SyntheticE2EHarness({
      gatewayMode: "synthetic-experimental",
      labFeatures: { watches: true },
      universe: "e2e-minimal",
      extraInference: {
        backends: { "watch-compiler": { type: "http", url: compiler.url } },
        assignments: { "watch-compiler": `watch-compiler/${compiler.modelId}` },
      },
      extraGatewayConfig: {
        gateway: {
          watch: {
            drainIntervalMs: 250,
            idleIntervalMs: 250,
            evaluateIntervalMs: 250,
            idleEvaluateIntervalMs: 250,
          },
        },
      },
    });
    await harness.start();
    json = (path, init) => harness.gatewayJson(path, init);
    watchDb = join(harness.getConfigDir(), "watch.db");
    live = liveWindowStart();
    await json("/admin/source-document-profiles", {
      method: "POST",
      body: JSON.stringify({
        entries: [profileEntry(EXAMPLE, { items: false, outputRevision: 1 })],
      }),
    });
    await until(
      "the source to be in the ontology",
      async () =>
        (await json<{ sources: { sourceId: string }[] }>("/admin/watch/ontology")).sources.map(
          (each) => each.sourceId,
        ),
      (sources) => sources.includes(EXAMPLE.sourceType) && sources.includes("gmail"),
    );
  }, 300_000);

  afterAll(async () => {
    await harness?.destroy();
    await compiler?.close();
  }, 60_000);

  test("before items, a compiled watch answers once per day of a chat", async () => {
    const day = utcDay(live);
    workshop = newChat("Example Workshop", true, [MAYA, JAMIE, DAVID]);
    say(workshop, MAYA, live - DAY_MS + 60 * MINUTE_MS, "Shelves are stacked");
    say(workshop, "self", live - DAY_MS + 61 * MINUTE_MS, "Thank you");
    say(workshop, JAMIE, live + 1 * MINUTE_MS, "Morning all");
    // A day that is today's by the clock, so a message written later in this
    // run belongs to the same document.
    pantry = newChat("Example Pantry", true, [MAYA, DAVID]);
    const now = Date.now();
    const today = Date.parse(`${utcDay(now)}T00:00:00.000Z`);
    m.flour = say(pantry, MAYA, Math.max(today, now - 3_000), "Flour is on the top shelf");
    m.rice = say(pantry, DAVID, Math.max(today + 1, now - 2_000), "Rice bin is nearly empty");
    await push(renderChats(EXAMPLE, [workshop, pantry], { items: false }));

    kiln = await compile(KILN);
    ferry = await compile(FERRY);
    mail = await compile(MAIL);
    glaze = await addWatch(json, documentWatch("glaze-by-hand", EXAMPLE.sourceType, "glaze"));
    expect(await refusalCodes(json, itemWatch("too-early", EXAMPLE.sourceType))).toContain(
      "ITEM_SOURCE_WITHOUT_ITEMS",
    );

    m.kiln1 = say(workshop, MAYA, live + 2 * MINUTE_MS, "The kiln is loaded for tonight");
    m.ferry1 = say(workshop, DAVID, live + 3 * MINUTE_MS, "The ferry leaves at six");
    m.glaze1 = say(workshop, JAMIE, live + 4 * MINUTE_MS, "New glaze arrived");
    await push(renderDay(EXAMPLE, workshop, day, { items: false }));
    for (const [name, id] of [
      ["kiln", kiln],
      ["ferry", ferry],
      ["glaze", glaze],
    ] as const) {
      await until(
        `the ${name} watch to fire`,
        () => firingCount(id),
        (count) => count === 1,
        120_000,
      );
    }

    // Another message about the kiln the same day: the day already answered.
    // The message also says a word a watch added now is waiting for, and that
    // watch firing is the day's change having reached the journal.
    const latched = await addWatch(
      json,
      documentWatch("latched-by-hand", EXAMPLE.sourceType, "latched"),
    );
    m.kiln2 = say(workshop, JAMIE, live + 5 * MINUTE_MS, "Kiln door is latched");
    await push(renderDay(EXAMPLE, workshop, day, { items: false }));
    await until(
      "the day's change to be journaled",
      () => firingCount(latched),
      (count) => count === 1,
    );
    await awaitEvaluated(json, kiln);
    expect(await firingCount(kiln)).toBe(1);
    expect(await read(stored(workshop, day))).not.toHaveProperty("items");
    await json(`/admin/watch/watches/${latched}`, { method: "DELETE" });

    // What the compiled watch is before its source has items.
    expect(await dslOf(kiln)).toContain("source.document_event");
    expect(notedFor(KILN)).toBe(0);
  }, 300_000);

  test("gaining items pauses no watch, a message watch added that instant runs, and no message already held is announced", async () => {
    const day = utcDay(live);
    const before = await read(stored(workshop, day));
    const documentsJournaled = docEvents(watchDb, source).length;
    const fired = {
      kiln: await firingCount(kiln),
      ferry: await firingCount(ferry),
      glaze: await firingCount(glaze),
    };
    await json("/admin/source-document-profiles", {
      method: "POST",
      body: JSON.stringify({ entries: [profileEntry(EXAMPLE, { outputRevision: 2 })] }),
    });
    // Added the moment the profile changed: the engine last read the sources'
    // profiles before it did, and must not pause the watch for that.
    everyMessage = await addWatch(json, itemWatch("every-example-message", EXAMPLE.sourceType), 0);
    await awaitEvaluated(json, everyMessage);
    expect(await watchStatus(json, everyMessage), "a watch valid when added was paused").toBe(
      "active",
    );

    // The upgraded collector re-sends what it holds, now with items: the same
    // bodies, so nothing about the documents themselves changes.
    await push(renderChats(EXAMPLE, [workshop]));
    const after = await read(stored(workshop, day));
    expect(after.items).toHaveLength(5);
    expect(after["itemNoun"]).toBe("message");
    expectSameDocument(after, before);
    // The journal reads the declaration all the same, and says nothing.
    await until(
      "the journal to have read the days that gained a declaration",
      () => ledgerCaughtUp(harness.getDbPath(), watchDb, source),
      (caughtUp) => caughtUp,
    );
    expect(
      ledgerSize(watchDb, source, `${EXAMPLE.chatId(workshop)}:`),
      "the ledger did not learn the messages the days already held",
    ).toBe(workshop.messages.length);
    expect(changes(itemEvents(watchDb, source)), "a held message was announced").toEqual([]);
    expect(
      docEvents(watchDb, source),
      "a declaration was journaled as a change to its document",
    ).toHaveLength(documentsJournaled);
    for (const [name, id] of [
      ["kiln", kiln],
      ["ferry", ferry],
      ["glaze", glaze],
    ] as const) {
      await awaitEvaluated(json, id);
      expect(await firingCount(id), `the ${name} document watch fired on a declaration`).toBe(
        fired[name],
      );
    }

    // A message in a chat that starts today is news.
    crew = newChat("Trail Crew", true, [MAYA, JAMIE]);
    m.gate = say(crew, MAYA, live + 10 * MINUTE_MS, "Meet at the north gate");
    await push(renderDay(EXAMPLE, crew, day));
    await awaitFiredItems(
      json,
      everyMessage,
      [EXAMPLE.itemId(crew, m.gate)],
      "the first new message",
    );
    await awaitEvaluated(json, everyMessage);
    expect(await firedItemIds(json, everyMessage)).toEqual([EXAMPLE.itemId(crew, m.gate)]);
    expect(
      changes(itemEvents(watchDb, source)),
      "a message held before the source had items was announced",
    ).toEqual([`added:${EXAMPLE.itemId(crew, m.gate)}`]);

    for (const [name, id] of [
      ["kiln", kiln],
      ["ferry", ferry],
      ["mail", mail],
      ["glaze", glaze],
      ["message", everyMessage],
    ] as const) {
      expect(await watchStatus(json, id), `${name} watch`).toBe("active");
    }
  }, 240_000);

  test("the next message in a day whose declaration was re-sent is announced, alone", async () => {
    const day = utcDay(live);
    m.clay = say(workshop, MAYA, live + 12 * MINUTE_MS, "Clay delivery is here");
    await push(renderDay(EXAMPLE, workshop, day));
    const heard = [EXAMPLE.itemId(crew, m.gate as ChatMessage), EXAMPLE.itemId(workshop, m.clay)];
    await awaitFiredItems(json, everyMessage, heard, "the new message of the held day");
    await awaitEvaluated(json, everyMessage);
    expect(await firedItemIds(json, everyMessage)).toEqual([...heard].sort());
    expect(
      changes(itemEvents(watchDb, source)),
      "a message the day held before its source had items was announced",
    ).toEqual(heard.map((id) => `added:${id}`));
  }, 300_000);

  test("the message that arrives with a held day's first declaration is announced once, and the day's older messages never", async () => {
    // Upgrade day for a chat the collector never re-sent: the gateway holds
    // its day without items, and the first write to declare them is the one
    // that carries a message written just now.
    const held = pantry.messages.map((message) => EXAMPLE.itemId(pantry, message));
    const prefix = `${EXAMPLE.chatId(pantry)}:`;
    expect(ledgerSize(watchDb, source, prefix), "the held day was already read for items").toBe(0);
    m.oats = say(pantry, JAMIE, Date.now(), "Oats are restocked");
    const oats = EXAMPLE.itemId(pantry, m.oats);
    await push(renderChats(EXAMPLE, [pantry]));

    const heard = [
      EXAMPLE.itemId(crew, m.gate as ChatMessage),
      EXAMPLE.itemId(workshop, m.clay as ChatMessage),
      oats,
    ];
    await awaitFiredItems(json, everyMessage, heard, "the message written on upgrade day");
    await until(
      "the journal to have read the chat's days",
      () => ledgerCaughtUp(harness.getDbPath(), watchDb, source),
      (caughtUp) => caughtUp,
    );
    await awaitEvaluated(json, everyMessage);
    expect(await firedItemIds(json, everyMessage)).toEqual([...heard].sort());
    const announced = changes(itemEvents(watchDb, source)).filter((change) =>
      change.includes(prefix),
    );
    expect(announced, "upgrade day announced the wrong messages").toEqual([`added:${oats}`]);
    for (const id of held) expect(announced).not.toContain(`added:${id}`);
    expect(ledgerSize(watchDb, source, prefix)).toBe(pantry.messages.length);

    // Sent again as it stands, the day has nothing left to say.
    await push(renderChats(EXAMPLE, [pantry]));
    m.salt = say(pantry, MAYA, Date.now(), "Salt is on the list");
    await push(renderChats(EXAMPLE, [pantry]));
    await awaitFiredItems(
      json,
      everyMessage,
      [...heard, EXAMPLE.itemId(pantry, m.salt)],
      "the message after upgrade day",
    );
    await awaitEvaluated(json, everyMessage);
    expect(await firedItemIds(json, everyMessage)).toEqual(
      [...heard, EXAMPLE.itemId(pantry, m.salt)].sort(),
    );
  }, 300_000);

  test("an eligible watch is recompiled once to read messages, and keeps what it had", async () => {
    // One look starts one compile and the watches are taken in turn, by the
    // gateway's own periodic look as much as by the ones asked for here.
    await until(
      "every watch on the source to have its ending",
      async () => {
        await look();
        return [kiln, ferry, glaze].filter((id) => endingOf(id) === undefined);
      },
      (pending) => pending.length === 0,
      240_000,
    );
    expect(endingOf(kiln)).toMatchObject({ outcome: "upgraded" });
    const after = await dslOf(kiln);
    expect(after).toContain("source.document_item");
    expect(after).not.toContain("source.document_event");
    expect(after).toContain(KILN);
    expect(await watchStatus(json, kiln)).toBe("active");
    // What it said before the swap is still on record: one firing, on the
    // day. The two kiln messages that day holds fire nothing below.
    expect((await firingsOf(json, kiln)).filter((each) => !each.items?.length)).toHaveLength(1);

    // Now each message about the kiln is answered on its own.
    const day = utcDay(live);
    m.kiln3 = say(crew, JAMIE, live + 20 * MINUTE_MS, "Is the kiln cool yet");
    m.kiln4 = say(crew, MAYA, live + 21 * MINUTE_MS, "The kiln is at eighty degrees");
    await push(renderDay(EXAMPLE, crew, day));
    await awaitFiredItems(
      json,
      kiln,
      [EXAMPLE.itemId(crew, m.kiln3), EXAMPLE.itemId(crew, m.kiln4)],
      "the two new kiln messages",
    );
    await awaitEvaluated(json, kiln);
    expect(await firingCount(kiln)).toBe(3);
    const crewDay = stored(crew, day);
    for (const firing of (await firingsOf(json, kiln)).filter((each) => each.items?.length)) {
      expect(firing.items?.[0]?.docId).toBe(crewDay);
    }

    // It is not asked again, however many times the gateway looks.
    const compiles = notedFor(KILN);
    expect(compiles).toBeGreaterThanOrEqual(1);
    expect(await look()).toBeNull();
    expect(await look()).toBeNull();
    expect(notedFor(KILN)).toBe(compiles);
    expect(recompiles().filter((row) => row.watch_id === kiln)).toHaveLength(1);
  }, 420_000);

  test("a recompile that fails leaves the watch running as it was", async () => {
    const ending = endingOf(ferry);
    expect(ending?.outcome).toBe("failed");
    expect(notedFor(FERRY)).toBeGreaterThanOrEqual(1);
    const dsl = await dslOf(ferry);
    expect(dsl).toContain("source.document_event");
    expect(dsl).not.toContain("source.document_item");
    expect(await watchStatus(json, ferry)).toBe("active");

    const fired = await firingCount(ferry);
    m.ferry2 = say(crew, MAYA, live + 25 * MINUTE_MS, "The ferry is running late");
    await push(renderDay(EXAMPLE, crew, utcDay(live)));
    await until(
      "the ferry watch to fire on the day",
      () => firingCount(ferry),
      (count) => count === fired + 1,
    );
    const attempts = notedFor(FERRY);
    expect(await look(), "a failed recompile was tried again").toBeNull();
    expect(notedFor(FERRY)).toBe(attempts);
  }, 180_000);

  test("watches that are not eligible are left alone", async () => {
    // A watch on a source without items is never looked at.
    expect(endingOf(mail)).toBeUndefined();
    expect(notedFor(MAIL)).toBe(0);
    expect(await dslOf(mail)).toContain("source.document_event");
    expect(await watchStatus(json, mail)).toBe("active");

    // A watch written by hand has no request to compile from.
    expect(endingOf(glaze)).toMatchObject({ outcome: "not-recompilable" });
    expect(await dslOf(glaze)).toContain("source.document_event");
    expect(await watchStatus(json, glaze)).toBe("active");
    const fired = await firingCount(glaze);
    say(crew, JAMIE, live + 30 * MINUTE_MS, "Second coat of glaze is on");
    await push(renderDay(EXAMPLE, crew, utcDay(live)));
    await until(
      "the hand-written watch to fire",
      () => firingCount(glaze),
      (count) => count === fired + 1,
    );
  }, 180_000);
});

// ── Producers on both sides of an upgrade ───────────────────────────────────

const BEEPER_KILN = "Tell me when somebody mentions the kiln in my Beeper chats";
/** The Beeper revision v0.10.0 to v0.10.7 publish. */
const RELEASED_REVISION = 2;
const LINKEDIN: ChatPlatform = { ...BEEPER, accountId: "linkedin" };

describe("a compiled watch follows what every producer of its source writes", () => {
  let harness: MultiCollectorHarness;
  let compiler: OpenAiServerHandle;
  let json: GatewayJson;
  let watchDb: string;
  let live: number;
  /** A collector on the newer build that hosts no account of the source. */
  let newBuild: PairedCollector;
  let releasedBuild: PairedCollector;
  let signalHost: PairedCollector;
  let linkedinHost: PairedCollector;
  /** The profiles each build publishes, as `SourceManager` derives them. */
  let current: DocumentEventProfilePublication[];
  let revision: number;
  let released: DocumentEventProfilePublication[];
  let older: DocumentEventProfilePublication[];
  let kiln: string;
  /** Model requests that carried the gateway's recompile note. */
  let noted = 0;
  /** {@link noted} once the recompile had ended. */
  let compiledWith = 0;
  const signalChats: Chat[] = [];
  const linkedinChats: Chat[] = [];

  const client = (collector: PairedCollector): HttpGatewayClient =>
    new HttpGatewayClient(collector.gatewayBase, collector.token);
  const push = (collector: PairedCollector, documents: DocumentInput[]): Promise<void> =>
    client(collector).upsertDocuments(documents);
  const stored = (platform: ChatPlatform, chat: Chat): string => {
    const id = documentId(
      harness.getDbPath(),
      sourceIdOf(platform),
      dayExternalId(platform, chat, utcDay(live)),
    );
    if (!id) throw new Error(`no stored document for ${chat.name}`);
    return id;
  };
  const dslOf = async (id: string): Promise<string> =>
    JSON.stringify(
      (await json<{ watch: { dsl: unknown } }>(`/admin/watch/watches/${id}`)).watch.dsl,
    );
  /** The documents of each firing that named no item, in firing order. */
  const documentFirings = async (): Promise<string[]> =>
    (await firingsOf(json, kiln))
      .filter((firing) => !firing.items?.length)
      .sort((a, b) => a.seq - b.seq)
      .map((firing) => firing.documents[0]?.id ?? "");
  const endings = (): RecompileRow[] =>
    recompilesIn(watchDb).filter((row) => row.watch_id === kiln);
  async function beeperProfile(): Promise<{ outputRevision: number; items: boolean }> {
    const { entries } = await json<{
      entries: { sourceType: string; outputRevision: number; profile: { items?: unknown } }[];
    }>("/admin/source-document-profiles");
    const entry = entries.find((each) => each.sourceType === BEEPER.sourceType);
    if (!entry) throw new Error("no profile for the source");
    return { outputRevision: entry.outputRevision, items: entry.profile.items !== undefined };
  }

  /** A chat with one message nobody watches for, delivered by its host. */
  async function chatOn(
    host: PairedCollector,
    platform: ChatPlatform,
    name: string,
    at: number,
    items: boolean,
  ): Promise<Chat> {
    const chat = newChat(name, false, [MAYA]);
    say(chat, MAYA, at, "Shelves are stacked");
    await push(host, renderDay(platform, chat, utcDay(live), { items }));
    return chat;
  }

  /** A message in a chat of its own, which is a document of its own. */
  async function newMessage(
    host: PairedCollector,
    platform: ChatPlatform,
    name: string,
    at: number,
    words: string,
    items: boolean,
  ): Promise<{ chat: Chat; message: ChatMessage }> {
    const chat = newChat(name, false, [JAMIE]);
    const message = say(chat, JAMIE, at, words);
    await push(host, renderDay(platform, chat, utcDay(live), { items }));
    return { chat, message };
  }

  /** Re-send every chat a host holds, now with items: an upgraded collector's resync. */
  async function upgrade(host: PairedCollector, platform: ChatPlatform, chats: Chat[]) {
    for (const chat of chats) await push(host, renderDay(platform, chat, utcDay(live)));
    await until(
      `the journal to have read ${sourceIdOf(platform)}'s declarations`,
      () => ledgerCaughtUp(harness.getDbPath(), watchDb, sourceIdOf(platform)),
      (caughtUp) => caughtUp,
    );
  }

  beforeAll(async () => {
    compiler = await startOpenAiServer({
      modelId: "scripted-watch-compiler",
      respond: (messages) => {
        const prompt = promptTextOf(messages);
        if (!prompt.includes(BEEPER_KILN)) return { kind: "text", text: "Nothing to do." };
        const recompile = prompt.includes(GATEWAY_NOTE);
        if (recompile) noted += 1;
        const plan = recompile
          ? itemPlan("beeper-kiln", "kiln", undefined, BEEPER.sourceType)
          : documentPlan("beeper-kiln", BEEPER.sourceType, "kiln");
        return { kind: "text", text: `\`\`\`json\n${JSON.stringify(plan, null, 2)}\n\`\`\`` };
      },
    });
    harness = new MultiCollectorHarness({
      // Synthetic for the deterministic run of the recompiler's periodic look.
      extraGatewayEnv: { OMNESIS_EXPERIMENTAL: "1", OMNESIS_SYNTHETIC: "1" },
      gatewayConfig: {
        inference: {
          backends: { "watch-compiler": { type: "http", url: compiler.url } },
          assignments: { "watch-compiler": `watch-compiler/${compiler.modelId}` },
        },
        gateway: {
          watch: {
            drainIntervalMs: 250,
            idleIntervalMs: 250,
            evaluateIntervalMs: 250,
            idleEvaluateIntervalMs: 250,
          },
        },
      },
    });
    await harness.start();
    json = (path, init) => harness.json(path, init);
    watchDb = join(harness.gatewayConfigDir, "watch.db");
    await json("/admin/lab/watches", { method: "PUT", body: JSON.stringify({ enabled: true }) });
    newBuild = await harness.addCollector({ name: "new-build", hostableSourceTypes: ["beeper"] });
    releasedBuild = await harness.addCollector({
      name: "released-build",
      hostableSourceTypes: ["beeper"],
    });
    signalHost = await harness.addCollector({
      name: "signal-host",
      hostableSourceTypes: ["beeper"],
    });
    linkedinHost = await harness.addCollector({
      name: "linkedin-host",
      hostableSourceTypes: ["beeper"],
    });
    expect((await register(signalHost, BEEPER)).errors ?? []).toEqual([]);
    expect((await register(linkedinHost, LINKEDIN)).errors ?? []).toEqual([]);

    // What each build publishes: the newer one the source's real profile, the
    // released one what v0.10 ships (items, but no attachment documents) at
    // revision 2, the older one the first revision, which has no items.
    const { collectDocumentEventProfiles } = await import("../source-manager.js");
    current = collectDocumentEventProfiles([beeper]);
    expect(current).toHaveLength(1);
    revision = current[0]?.outputRevision ?? 0;
    expect(revision).toBeGreaterThan(RELEASED_REVISION);
    expect(current[0]?.profile).toHaveProperty("items");
    released = current.map(({ profile, ...entry }) => ({
      ...entry,
      outputRevision: RELEASED_REVISION,
      profile: { ...profile, documentTypes: ["conversation"], personRoles: ["participant"] },
    }));
    older = current.map(({ profile, ...entry }) => {
      const { items: _items, ...plain } = profile;
      return { ...entry, outputRevision: 1, profile: plain };
    });
    // The older build publishes first, the released one after it. The newer
    // one publishes once a watch is compiled.
    await client(signalHost).setDocumentEventProfiles(older);
    await client(releasedBuild).setDocumentEventProfiles(released);
    live = liveWindowStart();
  }, 300_000);

  afterAll(async () => {
    await harness?.destroy();
    await compiler?.close();
  }, 60_000);

  test("a newer collector that hosts nothing makes the grammar declare items, and the watch stays on documents", async () => {
    expect(await beeperProfile()).toEqual({ outputRevision: RELEASED_REVISION, items: true });
    signalChats.push(await chatOn(signalHost, BEEPER, "Example Studio", live + MINUTE_MS, false));
    linkedinChats.push(
      await chatOn(linkedinHost, LINKEDIN, "Example Office", live + 2 * MINUTE_MS, false),
    );

    const compiled = await json<{ compiled: boolean; watch: { id: string } }>(
      "/admin/watch/compile",
      { method: "POST", body: JSON.stringify({ request: BEEPER_KILN }) },
    );
    expect(compiled.compiled).toBe(true);
    kiln = compiled.watch.id;
    expect(await dslOf(kiln)).toContain("source.document_event");

    const first = await newMessage(
      signalHost,
      BEEPER,
      "Maya Reeves",
      live + 3 * MINUTE_MS,
      "The kiln is loaded for tonight",
      false,
    );
    signalChats.push(first.chat);
    await until("the watch to fire on the day", documentFirings, (found) => found.length === 1);
    expect(await documentFirings()).toEqual([stored(BEEPER, first.chat)]);

    expect(await recompilerLook(json)).toBeNull();
    // The build that adds attachments takes the grammar over, and the watch stays.
    await client(newBuild).setDocumentEventProfiles(current);
    expect(await beeperProfile()).toEqual({ outputRevision: revision, items: true });
    expect(await recompilerLook(json)).toBeNull();
    // Neither earlier build publishing again changes anything: the newest grammar stays.
    for (const [host, published] of [
      [signalHost, older],
      [releasedBuild, released],
    ] as const) {
      await client(host).setDocumentEventProfiles(published);
      expect(await beeperProfile()).toEqual({ outputRevision: revision, items: true });
    }
    expect(await recompilerLook(json)).toBeNull();
    expect(endings()).toEqual([]);
    expect(noted).toBe(0);
    await awaitEvaluated(json, kiln);
    expect(await documentFirings()).toHaveLength(1);
  }, 240_000);

  test("with one account writing items and the other plain days, the watch stays on documents", async () => {
    await upgrade(signalHost, BEEPER, signalChats);
    const next = await newMessage(
      signalHost,
      BEEPER,
      "Example Annex",
      live + 10 * MINUTE_MS,
      "Is the kiln cool yet",
      true,
    );
    signalChats.push(next.chat);
    await until("the watch to fire on the new day", documentFirings, (found) => found.length === 2);
    await awaitEvaluated(json, kiln);
    expect(await documentFirings()).toEqual([
      stored(BEEPER, signalChats[1] as Chat),
      stored(BEEPER, next.chat),
    ]);

    expect(await recompilerLook(json)).toBeNull();
    expect(endings()).toEqual([]);
    expect(noted).toBe(0);
    expect(await dslOf(kiln)).toContain("source.document_event");
  }, 240_000);

  test("once every account writes items the watch is moved onto messages, and the next message fires once", async () => {
    await upgrade(linkedinHost, LINKEDIN, linkedinChats);
    await awaitEvaluated(json, kiln);
    await until(
      "the watch to have its ending",
      async () => {
        await recompilerLook(json);
        return endings();
      },
      (rows) => rows.length > 0,
      240_000,
    );
    expect(endings()).toEqual([expect.objectContaining({ outcome: "upgraded" })]);
    expect(await dslOf(kiln)).toContain("source.document_item");
    expect(revisionReasons(watchDb, kiln)).toEqual(["items"]);
    // One compile, which may take the model more than one turn.
    expect(noted).toBeGreaterThanOrEqual(1);
    compiledWith = noted;

    const office = linkedinChats[0] as Chat;
    const message = say(office, JAMIE, live + 20 * MINUTE_MS, "The kiln door sticks again");
    await push(linkedinHost, renderDay(LINKEDIN, office, utcDay(live)));
    await awaitFiredItems(json, kiln, [LINKEDIN.itemId(office, message)], "the first message");
    await awaitEvaluated(json, kiln);
    expect(await firedItemIds(json, kiln)).toEqual([LINKEDIN.itemId(office, message)]);
    expect(await documentFirings()).toHaveLength(2);
  }, 420_000);

  test("a producer that writes plain days again moves the watch back at the first one, which fires once", async () => {
    const heard = await firedItemIds(json, kiln);
    const back = await newMessage(
      linkedinHost,
      LINKEDIN,
      "Example Pottery",
      live + 30 * MINUTE_MS,
      "The kiln needs a new element",
      false,
    );
    await until("the watch to fire on the plain day", documentFirings, (found) => found.length > 2);
    await awaitEvaluated(json, kiln);
    expect((await documentFirings()).slice(2)).toEqual([stored(LINKEDIN, back.chat)]);
    expect(await dslOf(kiln)).toContain("source.document_event");
    expect(revisionReasons(watchDb, kiln)).toEqual(["items", "items-reverted"]);
    expect(await watchStatus(json, kiln)).toBe("active");

    const after = await newMessage(
      linkedinHost,
      LINKEDIN,
      "Example Crew",
      live + 31 * MINUTE_MS,
      "Who fixed the kiln last time",
      false,
    );
    await until("the watch to fire on the next day", documentFirings, (found) => found.length > 3);
    await awaitEvaluated(json, kiln);
    expect((await documentFirings()).slice(2)).toEqual([
      stored(LINKEDIN, back.chat),
      stored(LINKEDIN, after.chat),
    ]);
    expect(await firedItemIds(json, kiln)).toEqual(heard);

    // The account still writes plain days, so the watch is not moved again.
    expect(await recompilerLook(json)).toBeNull();
    expect(endings()).toHaveLength(1);
    expect(noted).toBe(compiledWith);
  }, 240_000);
});
