// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Items beside everything that predates them, on real gateways.
 *
 * Two installs. The first is a fleet in transition: one collector on a build
 * that declares items and one that does not, both hosting the same replicated
 * chat source, plus a source only the old collector hosts. The second is one
 * source living through its own upgrade: its documents arrive without items,
 * watches are compiled over them, its profile then gains items, and each
 * eligible watch is recompiled to read messages by the gateway's own look.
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
  documentWatch,
  firedItemIds,
  firingsOf,
  itemEvents,
  itemWatch,
  JAMIE,
  liveWindowStart,
  MAYA,
  MINUTE_MS,
  newChat,
  ontologyFingerprint,
  PLATFORMS,
  profileEntry,
  refusalCodes,
  renderChats,
  renderDay,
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

const SLACK = PLATFORMS.slack;
const BEEPER = PLATFORMS.beeper;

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

describe("a fleet where one collector declares items and one does not", () => {
  let harness: MultiCollectorHarness;
  let oldBox: PairedCollector;
  let newBox: PairedCollector;
  let json: GatewayJson;
  let watchDb: string;
  let live: number;

  const slack = sourceIdOf(SLACK);
  const beeper = sourceIdOf(BEEPER);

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
        entries: [profileEntry(SLACK), profileEntry(BEEPER, { items: false })],
      }),
    });
    const replicated = { [SLACK.sourceType]: "replicated" as const };
    newBox = await harness.addCollector({
      name: "new-build",
      hostableSourceTypes: [SLACK.sourceType],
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

function itemPlan(name: string, term: string, flag?: string): Record<string, unknown> {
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
            source: EXAMPLE.sourceType,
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

  /** Every recompile ending the gateway has recorded. */
  function recompiles(): RecompileRow[] {
    const db = new Database(watchDb, { readonly: true, fileMustExist: true, timeout: 10_000 });
    try {
      return db
        .prepare<[], RecompileRow>("SELECT watch_id, outcome, detail FROM watch_item_recompiles")
        .all();
    } finally {
      db.close();
    }
  }
  const endingOf = (watchId: string): RecompileRow | undefined =>
    recompiles().find((row) => row.watch_id === watchId);

  /**
   * Take the recompiler's look now, as its periodic task would in its own
   * time. Answers the watch whose recompile the look started, or null.
   */
  async function look(): Promise<string | null> {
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
    await push(renderChats(EXAMPLE, [workshop], { items: false }));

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

  test("gaining items pauses no watch and announces no message already held", async () => {
    const day = utcDay(live);
    const before = await read(stored(workshop, day));
    await json("/admin/source-document-profiles", {
      method: "POST",
      body: JSON.stringify({ entries: [profileEntry(EXAMPLE, { outputRevision: 2 })] }),
    });
    await until(
      "the ontology to show the source's items",
      async () =>
        (
          await json<{ sources: { sourceId: string; profile: { items?: unknown } }[] }>(
            "/admin/watch/ontology",
          )
        ).sources.find((each) => each.sourceId === EXAMPLE.sourceType)?.profile.items,
      (items) => items !== undefined,
    );
    // The upgraded collector re-sends what it holds, now with items.
    await push(renderChats(EXAMPLE, [workshop]));
    const after = await read(stored(workshop, day));
    expect(after.items).toHaveLength(5);
    expect(after["itemNoun"]).toBe("message");
    expectSameDocument(after, before);

    // The engine reads the sources' profiles on its own clock, a minute apart,
    // and validates every watch against what it last read. A watch it holds
    // on another source carries the new fingerprint once it has read the items.
    const fingerprint = await ontologyFingerprint(json);
    await until(
      "the engine to have read the source's new profile",
      () => dslOf(mail),
      (dsl) => dsl.includes(fingerprint),
      180_000,
    );
    everyMessage = await addWatch(json, itemWatch("every-example-message", EXAMPLE.sourceType), 0);

    // A message in a chat that starts today is news.
    crew = newChat("Trail Crew", true, [MAYA, JAMIE]);
    m.gate = say(crew, MAYA, live + 10 * MINUTE_MS, "Meet at the north gate");
    await push(renderDay(EXAMPLE, crew, day));
    await until(
      "the new chat's message to be journaled",
      () => changes(itemEvents(watchDb, source)),
      (journaled) => journaled.includes(`added:${EXAMPLE.itemId(crew, m.gate as ChatMessage)}`),
    );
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
    ] as const) {
      expect(await watchStatus(json, id), `${name} watch`).toBe("active");
    }
  }, 240_000);

  // A re-send that changes nothing but the declaration stores the items and
  // is not journaled, so the journal first reads the held day when its next
  // message arrives, and takes everything in it for what was always there.
  test.fails(
    "the next message in a day that was already held is announced",
    async () => {
      const day = utcDay(live);
      m.clay = say(workshop, MAYA, live + 12 * MINUTE_MS, "Clay delivery is here");
      await push(renderDay(EXAMPLE, workshop, day));
      // A later message in the chat that started with items: once the watch has
      // fired on it, the held day's change is behind it in the journal.
      m.after = say(crew, JAMIE, live + 13 * MINUTE_MS, "On my way to the gate");
      await push(renderDay(EXAMPLE, crew, day));
      await until(
        "the later message to fire the watch",
        () => firedItemIds(json, everyMessage),
        (fired) => fired.includes(EXAMPLE.itemId(crew, m.after as ChatMessage)),
        120_000,
      );
      await awaitEvaluated(json, everyMessage);
      expect(await firedItemIds(json, everyMessage)).toContain(EXAMPLE.itemId(workshop, m.clay));
    },
    300_000,
  );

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
