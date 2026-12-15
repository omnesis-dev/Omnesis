// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Days too large for one document, on a real gateway.
 *
 * A chat source splits such a day into parts: documents `<day>`,
 * `<day>#part-2`, … each naming its place in the whole. The days here are
 * rendered through the same renderer the sources use and pushed through
 * `POST /documents`: one with more messages than a document may declare, one
 * holding a single message larger than a part, and one that is re-split as it
 * grows and shrinks.
 *
 * What is held: every message stays findable in the part that holds it, the
 * parts know each other, a message moving between parts is no news, deleting
 * any part deletes the whole day, and a watch that fires on a message names
 * the part the message is in.
 */

import "./synth-env.js";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { DOCUMENT_ITEM_LIMITS, ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import { SyntheticE2EHarness } from "./synth-harness.js";
import {
  addWatch,
  awaitFiredItems,
  changes,
  DAVID,
  DAY_MS,
  dayExternalId,
  documentCount,
  documentId,
  firedItemIds,
  firingsOf,
  itemEvents,
  itemWatch,
  JAMIE,
  ledgerCaughtUp,
  ledgerDocuments,
  ledgerSize,
  liveWindowStart,
  MAYA,
  MINUTE_MS,
  newChat,
  PLATFORMS,
  renderDay,
  say,
  awaitEvaluated,
  sourceIdOf,
  until,
  utcDay,
  type Chat,
  type ChatMessage,
  type GatewayJson,
  type ItemEvent,
} from "./watch-items-helpers.js";

const WHATSAPP = PLATFORMS.whatsapp;
const SLACK = PLATFORMS.slack;

interface ContinuationView {
  part: number;
  parts: number;
  documents: { id: string; part: number }[];
}

interface DocumentView {
  id: string;
  content: string;
  itemNoun?: string;
  continuation?: ContinuationView;
  items?: {
    id: string;
    textStart?: number;
    textEnd?: number;
    parent?: { id: string; documentId?: string | null } | null;
  }[];
}

describe("a day stored as several documents", () => {
  let harness: SyntheticE2EHarness;
  let json: GatewayJson;
  let watchDb: string;
  let live: number;

  const whatsapp = sourceIdOf(WHATSAPP);
  const slack = sourceIdOf(SLACK);

  async function push(documents: DocumentInput[]): Promise<void> {
    await harness.getGatewayClient().upsertDocuments(documents);
  }

  async function journaled(sourceId: string, timeoutMs = 240_000): Promise<void> {
    await until(
      `the journal to have read every document of ${sourceId}`,
      () => ledgerCaughtUp(harness.getDbPath(), watchDb, sourceId),
      (caughtUp) => caughtUp,
      timeoutMs,
    );
  }

  const idOfDocument = (sourceId: string, externalId: string): string | null =>
    documentId(harness.getDbPath(), sourceId, externalId);

  function storedIds(sourceId: string, documents: readonly DocumentInput[]): string[] {
    return documents.map((document) => {
      const id = idOfDocument(sourceId, document.externalId);
      if (!id) throw new Error(`${document.externalId} is not stored`);
      return id;
    });
  }

  const read = (id: string): Promise<DocumentView> => json<DocumentView>(`/documents/${id}`);

  /** The stored documents a literal string is found in, by the document search. */
  async function foundIn(phrase: string): Promise<string[]> {
    const response = await json<{ results?: { id: string }[] }>(
      `/documents/search?q=${encodeURIComponent(phrase)}&limit=10`,
    );
    return (response.results ?? []).map((result) => result.id);
  }

  /** The item events about one chat's messages journaled after `seq`. */
  const about = (sourceId: string, prefix: string, seq: number): ItemEvent[] =>
    itemEvents(watchDb, sourceId).filter(
      (event) => event.seq > seq && event.item.id.startsWith(prefix),
    );
  const head = (): number => itemEvents(watchDb).at(-1)?.seq ?? 0;

  /** A message in a chat kept for the purpose, announced: the journal has drained to here. */
  let barrierChat: Chat;
  let barrierAt = 0;
  async function barrier(): Promise<void> {
    barrierAt += 1_000;
    const message = say(barrierChat, DAVID, live + 100 * MINUTE_MS + barrierAt, "Barrier line");
    await push(renderDay(SLACK, barrierChat, utcDay(message.at)));
    const id = SLACK.itemId(barrierChat, message);
    await until(
      `the barrier message ${id} to be announced`,
      () => itemEvents(watchDb, slack).filter((event) => event.item.id === id).length,
      (count) => count === 1,
    );
  }

  beforeAll(async () => {
    harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      labFeatures: { watches: true },
      universe: "e2e-minimal",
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
    barrierChat = newChat("Barrier", false, [DAVID]);
  }, 300_000);

  afterAll(async () => {
    await harness?.destroy();
  }, 60_000);

  test("a day of more messages than one document may declare arrives as parts, every message findable", async () => {
    const total = DOCUMENT_ITEM_LIMITS.items + 400;
    const day = live - 10 * DAY_MS;
    const start = Date.parse(`${utcDay(day)}T06:00:00.000Z`);
    const volunteers = newChat("Open Studio Volunteers", true, [MAYA, JAMIE, DAVID]);
    const cast = [MAYA, JAMIE, DAVID];
    for (let index = 0; index < total; index += 1) {
      say(
        volunteers,
        cast[index % 3] ?? MAYA,
        start + index * 2_000,
        `Tally mark${index}end counted`,
      );
    }
    const parts = renderDay(WHATSAPP, volunteers, utcDay(start));
    expect(parts.map((part) => part.items?.items.length)).toEqual([
      DOCUMENT_ITEM_LIMITS.items,
      400,
    ]);
    expect(parts.map((part) => part.externalId)).toEqual([
      dayExternalId(WHATSAPP, volunteers, utcDay(start)),
      `${dayExternalId(WHATSAPP, volunteers, utcDay(start))}#part-2`,
    ]);
    for (const part of parts) expect(part.content.length).toBeLessThan(WHATSAPP.maxPartChars);

    const before = head();
    await push(parts);
    const [first, second] = storedIds(whatsapp, parts) as [string, string];
    await journaled(whatsapp);

    // Ten days old: recorded, and announced to nobody.
    const prefix = `${WHATSAPP.chatId(volunteers)}:`;
    expect(ledgerSize(watchDb, whatsapp, prefix)).toBe(total);
    expect(about(whatsapp, prefix, before)).toEqual([]);

    // Each part names the whole it belongs to.
    const firstView = await read(first);
    expect(firstView.continuation).toEqual({
      part: 1,
      parts: 2,
      documents: [
        { id: first, part: 1 },
        { id: second, part: 2 },
      ],
    });
    expect(firstView.itemNoun).toBe("message");
    expect(firstView.items).toHaveLength(DOCUMENT_ITEM_LIMITS.items);
    const secondView = await read(second);
    expect(secondView.continuation).toMatchObject({ part: 2, parts: 2 });
    expect(secondView.items).toHaveLength(400);

    // The first and last message of each part are found in that part only.
    for (const [index, holder] of [
      [0, first],
      [DOCUMENT_ITEM_LIMITS.items - 1, first],
      [DOCUMENT_ITEM_LIMITS.items, second],
      [total - 1, second],
    ] as const) {
      expect(await foundIn(`mark${index}end`), `message ${index}`).toEqual([holder]);
      const view = holder === first ? firstView : secondView;
      const item = view.items?.find(
        (each) =>
          each.id === WHATSAPP.itemId(volunteers, volunteers.messages[index] as ChatMessage),
      );
      expect(view.content.slice(item?.textStart, item?.textEnd)).toBe(
        `Tally mark${index}end counted`,
      );
    }

    // And by the index: a word of the second part's last message reaches that part.
    const hits = await until(
      "the search index to hold the second part",
      async () =>
        (
          await json<{ results?: { documentId: string }[] }>("/search", {
            method: "POST",
            body: JSON.stringify({ text: `mark${total - 1}end`, limit: 10 }),
          })
        ).results ?? [],
      (results) => results.some((result) => result.documentId === second),
      240_000,
    );
    expect(hits.map((hit) => hit.documentId)).not.toContain(first);
  }, 600_000);

  test("one message larger than a part takes a part to itself, and a watch names the part its message is in", async () => {
    const day = utcDay(live);
    const letters = newChat("Maya Reeves", false, [MAYA]);
    const everyMessage = await addWatch(
      json,
      itemWatch("continuation-every-message", WHATSAPP.sourceType, {
        metadata: [{ path: WHATSAPP.chatNameField, op: "eq", value: letters.name }],
      }),
    );
    const invoice = await addWatch(
      json,
      itemWatch(
        "continuation-invoice",
        WHATSAPP.sourceType,
        {},
        { recall: { lexical: { terms: ["invoice"], match: "token", exact: true } } },
      ),
    );

    const early = [
      say(letters, MAYA, live + 1 * MINUTE_MS, "Sending you the full transcript now"),
      say(letters, "self", live + 2 * MINUTE_MS, "Go ahead"),
    ];
    await push(renderDay(WHATSAPP, letters, day));
    await awaitFiredItems(
      json,
      everyMessage,
      early.map((message) => WHATSAPP.itemId(letters, message)),
      "the first two messages",
    );

    // Three megabytes of one message: more than a part holds, and never cut.
    const paragraph = "The committee met and agreed the minutes of the previous meeting. ";
    const half = paragraph.repeat(Math.ceil(1_500_000 / paragraph.length));
    const huge = say(
      letters,
      MAYA,
      live + 3 * MINUTE_MS,
      `${half}The keystone7731 clause was read aloud. ${half}`,
    );
    expect(huge.words.length).toBeGreaterThan(3_000_000);
    const late = [
      say(letters, "self", live + 4 * MINUTE_MS, "Got it, thank you"),
      say(letters, MAYA, live + 5 * MINUTE_MS, "The invoice follows tomorrow"),
    ];
    const parts = renderDay(WHATSAPP, letters, day);
    expect(parts.map((part) => part.items?.items.length)).toEqual([2, 1, 2]);
    expect(parts[1]?.content.length).toBeGreaterThan(WHATSAPP.maxPartChars);
    await push(parts);
    const [first, second, third] = storedIds(whatsapp, parts) as [string, string, string];

    const all = [...early, huge, ...late].map((message) => WHATSAPP.itemId(letters, message));
    await awaitFiredItems(json, everyMessage, all, "every message of the split day", 240_000);
    await awaitFiredItems(
      json,
      invoice,
      [WHATSAPP.itemId(letters, late[1] as ChatMessage)],
      "the invoice message in the third part",
    );
    await awaitEvaluated(json, everyMessage);
    expect(await firedItemIds(json, everyMessage)).toEqual([...all].sort());

    // Each firing names the document that holds its message now.
    const holderOf = new Map<string, string>([
      [WHATSAPP.itemId(letters, early[0] as ChatMessage), first],
      [WHATSAPP.itemId(letters, early[1] as ChatMessage), first],
      [WHATSAPP.itemId(letters, huge), second],
      [WHATSAPP.itemId(letters, late[0] as ChatMessage), third],
      [WHATSAPP.itemId(letters, late[1] as ChatMessage), third],
    ]);
    const [fired] = await firingsOf(json, invoice);
    expect(fired?.items).toHaveLength(1);
    expect(fired?.items?.[0]).toMatchObject({
      id: WHATSAPP.itemId(letters, late[1] as ChatMessage),
      docId: third,
    });
    expect(fired?.payload).toMatchObject({ doc: third });
    for (const firing of await firingsOf(json, everyMessage)) {
      const item = firing.items?.[0];
      // The two early messages fired while the day was one document, which is
      // still the first part.
      expect(item?.docId, item?.id).toBe(holderOf.get(item?.id ?? ""));
    }

    // The huge message is whole in its part, and found there.
    const view = await read(second);
    expect(view.continuation).toMatchObject({ part: 2, parts: 3 });
    const item = view.items?.[0];
    expect((item?.textEnd ?? 0) - (item?.textStart ?? 0)).toBe(huge.words.length);
    expect(await foundIn("keystone7731")).toEqual([second]);
    expect(await foundIn("invoice follows tomorrow")).toEqual([third]);
    await json(`/admin/watch/watches/${everyMessage}`, { method: "DELETE" });
    await json(`/admin/watch/watches/${invoice}`, { method: "DELETE" });
  }, 600_000);

  test("parts that grow, shrink and vanish move messages without announcing or removing any", async () => {
    const day = utcDay(live);
    const rota = newChat("Allotment Rota", true, [MAYA, JAMIE, DAVID]);
    const cast = [MAYA, JAMIE, DAVID];
    for (let index = 0; index < 60; index += 1) {
      say(
        rota,
        cast[index % 3] ?? MAYA,
        live + 10 * MINUTE_MS + index * 20_000,
        `Plot ${index} is watered and the gate marker${index}x is shut`,
      );
    }
    const prefix = `${SLACK.chatId(rota)}:`;
    const everyMessage = await addWatch(
      json,
      itemWatch("continuation-rota", SLACK.sourceType, {
        metadata: [{ path: SLACK.chatNameField, op: "eq", value: rota.name }],
      }),
    );
    const whole = renderDay(SLACK, rota, day);
    expect(whole).toHaveLength(1);
    await push(whole);
    const all = rota.messages.map((message) => SLACK.itemId(rota, message));
    await awaitFiredItems(json, everyMessage, all, "the sixty messages of the day", 180_000);
    const mark = head();
    const base = storedIds(slack, whole)[0] as string;
    const dayId = dayExternalId(SLACK, rota, day);
    const partsStored = (): number => documentCount(harness.getDbPath(), slack, dayId);

    /** Re-send the day cut at `maxChars` and check nothing was said about it. */
    async function resplit(maxChars: number | undefined, what: string): Promise<DocumentInput[]> {
      const parts = renderDay(SLACK, rota, day, maxChars === undefined ? {} : { maxChars });
      await push(parts);
      await until(
        `the gateway to hold exactly the parts of ${what}`,
        partsStored,
        (count) => count === parts.length,
      );
      await journaled(slack);
      await barrier();
      expect(changes(about(slack, prefix, mark)), what).toEqual([]);
      expect(ledgerSize(watchDb, slack, prefix), what).toBe(60);
      expect(ledgerDocuments(watchDb, slack, prefix).sort(), what).toEqual(
        storedIds(slack, parts).sort(),
      );
      // Part 1 keeps the day's own document; every part lists the others in order.
      const ids = storedIds(slack, parts);
      expect(ids[0], what).toBe(base);
      for (const [index, id] of ids.entries()) {
        const view = await read(id);
        if (parts.length === 1) expect(view, what).not.toHaveProperty("continuation");
        else {
          expect(view.continuation, what).toEqual({
            part: index + 1,
            parts: parts.length,
            documents: ids.map((each, position) => ({ id: each, part: position + 1 })),
          });
        }
      }
      return parts;
    }

    const three = await resplit(2_600, "a day split into parts");
    expect(three.length).toBeGreaterThanOrEqual(3);
    const many = await resplit(900, "a day split into more parts");
    expect(many.length).toBeGreaterThan(three.length);
    const fewer = await resplit(4_000, "a day split into fewer parts");
    expect(fewer.length).toBeLessThan(three.length);
    expect(fewer.length).toBeGreaterThan(1);
    // The parts the day no longer has are gone, not left behind.
    for (const stale of many.slice(fewer.length)) {
      expect(idOfDocument(slack, stale.externalId), stale.externalId).toBeNull();
    }

    // Every message is still found, in the part that holds it now.
    const ids = storedIds(slack, fewer);
    for (const index of [0, 29, 59]) {
      const holder = fewer.findIndex((part) => part.content.includes(`marker${index}x`));
      expect(await foundIn(`marker${index}x`), `message ${index}`).toEqual([ids[holder]]);
    }

    // A reply in the last part to a message in the first resolves across them.
    const root = rota.messages[0] as ChatMessage;
    const reply = say(rota, JAMIE, live + 40 * MINUTE_MS, "Plot 0 gate is locked now", {
      replyTo: root.n,
    });
    const grown = renderDay(SLACK, rota, day, { maxChars: 4_000 });
    await push(grown);
    const replyId = SLACK.itemId(rota, reply);
    await awaitFiredItems(json, everyMessage, [...all, replyId], "the reply", 120_000);
    const grownIds = storedIds(slack, grown);
    const last = await read(grownIds.at(-1) as string);
    expect(last.items?.find((item) => item.id === replyId)?.parent).toMatchObject({
      id: SLACK.itemId(rota, root),
      documentId: grownIds[0],
    });

    await resplitWhole();
    async function resplitWhole(): Promise<void> {
      const one = renderDay(SLACK, rota, day);
      expect(one).toHaveLength(1);
      await push(one);
      await until("the later parts to be removed", partsStored, (count) => count === 1);
      await journaled(slack);
      await barrier();
      expect(changes(about(slack, prefix, mark))).toEqual([`added:${replyId}`]);
      expect(ledgerDocuments(watchDb, slack, prefix)).toEqual([base]);
      expect(await read(base)).not.toHaveProperty("continuation");
    }

    // Through all of it, each message fired the watch once.
    await awaitEvaluated(json, everyMessage);
    expect(await firedItemIds(json, everyMessage)).toEqual([...all, replyId].sort());
    await json(`/admin/watch/watches/${everyMessage}`, { method: "DELETE" });
  }, 600_000);

  test("deleting any one part deletes the whole day, and removes each message once", async () => {
    const day = utcDay(live);
    const swap = newChat("Book Swap", true, [MAYA, JAMIE]);
    for (let index = 0; index < 30; index += 1) {
      say(
        swap,
        index % 2 === 0 ? MAYA : JAMIE,
        live + 60 * MINUTE_MS + index * 20_000,
        `Shelf ${index} has a spare copy for whoever wants it`,
      );
    }
    const prefix = `${SLACK.chatId(swap)}:`;
    const parts = renderDay(SLACK, swap, day, { maxChars: 900 });
    expect(parts.length).toBeGreaterThanOrEqual(3);
    await push(parts);
    await until(
      "the thirty messages to be announced",
      () => about(slack, prefix, 0).filter((event) => event.item.change === "added").length,
      (count) => count === 30,
      180_000,
    );
    const ids = storedIds(slack, parts);
    const mark = head();

    // The source names only the second part.
    await harness
      .getGatewayClient()
      .deleteDocuments(ProviderId(`${SLACK.providerType}:${SLACK.accountId}`), SourceId(slack), [
        parts[1]?.externalId as string,
      ]);
    for (const part of parts) {
      expect(idOfDocument(slack, part.externalId), part.externalId).toBeNull();
    }
    const removed = await until(
      "every message of the deleted day to be removed",
      () => about(slack, prefix, mark),
      (events) => events.length >= 30,
      180_000,
    );
    await barrier();
    const after = about(slack, prefix, mark);
    expect(after.every((event) => event.item.change === "removed")).toBe(true);
    expect(after.map((event) => event.item.id).sort()).toEqual(
      swap.messages.map((message) => SLACK.itemId(swap, message)).sort(),
    );
    expect(new Set(removed.map((event) => event.docId))).toEqual(new Set(ids));
    expect(ledgerSize(watchDb, slack, prefix)).toBe(0);
    for (const id of ids) {
      expect((await harness.gatewayFetch(`/documents/${id}`)).status).toBe(404);
    }
  }, 300_000);
});
