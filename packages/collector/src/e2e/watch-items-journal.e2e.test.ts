// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The item ledger, driven through real ingestion on a real gateway.
 *
 * Pseudo-collectors push days of chats to `POST /documents` with the
 * production gateway client, each day rendered with its item declaration the
 * way a chat source renders one. What is read back is the watch journal: the
 * `doc.item` events the materializer derived by comparing each stored day with
 * its ledger.
 *
 * Every case is a way a re-sent day could be misread: a first sync announced
 * as news, a message announced twice, an edit of nothing, a day split into
 * parts read as deletions and arrivals, a restart between a write and its
 * journaling, two phones holding one item id.
 */

import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { HttpGatewayClient } from "@omnesis/gateway-client";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import { MultiCollectorHarness, type PairedCollector } from "./multi-collector-harness.js";
import {
  changes,
  DAVID,
  dayExternalId,
  DAY_MS,
  documentCount,
  documentId,
  generateHistory,
  HOUR_MS,
  itemEvents,
  JAMIE,
  ledgerCaughtUp,
  ledgerDocuments,
  ledgerSize,
  liveWindowStart,
  MAYA,
  MINUTE_MS,
  newChat,
  PLATFORMS,
  profileEntry,
  renderChats,
  renderDay,
  reportSyncPhase,
  SARAH,
  say,
  sourceIdOf,
  until,
  utcDay,
  type Chat,
  type ChatPlatform,
  type ItemEvent,
} from "./watch-items-helpers.js";

const WHATSAPP = PLATFORMS.whatsapp;
const BEEPER = PLATFORMS.beeper;
const TELEGRAM = PLATFORMS.telegram;
const SLACK = PLATFORMS.slack;

describe("the item ledger over real ingestion", () => {
  let harness: MultiCollectorHarness;
  let desk: PairedCollector;
  let phoneA: PairedCollector;
  let phoneB: PairedCollector;
  let watchDb: string;
  let live: number;

  const whatsapp = sourceIdOf(WHATSAPP);
  const beeper = sourceIdOf(BEEPER);
  const telegram = sourceIdOf(TELEGRAM);
  const slack = sourceIdOf(SLACK);

  const clientOf = (collector: PairedCollector): HttpGatewayClient =>
    new HttpGatewayClient(collector.gatewayBase, collector.token);

  async function push(collector: PairedCollector, documents: DocumentInput[]): Promise<void> {
    await clientOf(collector).upsertDocuments(documents);
  }

  /** Push documents and wait until the journal has read every document of the source. */
  async function pushAndJournal(
    collector: PairedCollector,
    sourceId: string,
    documents: DocumentInput[],
  ): Promise<void> {
    await push(collector, documents);
    await journaled(sourceId);
  }

  async function journaled(sourceId: string): Promise<void> {
    await until(
      `the journal to have read every document of ${sourceId}`,
      () => ledgerCaughtUp(harness.getDbPath(), watchDb, sourceId),
      (caughtUp) => caughtUp,
    );
  }

  /** The item events of a source journaled after `seq`. */
  const since = (sourceId: string, seq: number): ItemEvent[] =>
    itemEvents(watchDb, sourceId).filter((event) => event.seq > seq);

  const head = (): number => itemEvents(watchDb).at(-1)?.seq ?? 0;

  /**
   * Prove the journal has drained past everything pushed so far, when what was
   * pushed should have changed nothing: a new message in a chat kept for the
   * purpose is pushed and its announcement waited for.
   */
  const barrierChat = newChat("Barrier", false, [DAVID]);
  let barrierAt = 0;
  async function barrier(): Promise<void> {
    barrierAt += 1_000;
    const message = say(barrierChat, DAVID, live + 110 * MINUTE_MS + barrierAt, "Barrier line");
    await push(desk, renderDay(WHATSAPP, barrierChat, utcDay(message.at)));
    const id = WHATSAPP.itemId(barrierChat, message);
    await until(
      `the barrier message ${id} to be announced`,
      () => itemEvents(watchDb, whatsapp).filter((event) => event.item.id === id),
      (found) => found.length === 1,
    );
  }

  const reportPhase = (
    collector: PairedCollector,
    sourceId: string,
    phase: "bootstrap" | "incremental",
  ): Promise<void> =>
    reportSyncPhase((path, init) => harness.json(path, init), collector, sourceId, phase);

  async function register(collector: PairedCollector, platform: ChatPlatform): Promise<void> {
    const response = await fetch(`${collector.gatewayBase}/devices/sources/bulk-upsert`, {
      method: "POST",
      headers: { Authorization: `Bearer ${collector.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        sources: [{ type: platform.sourceType, accountId: platform.accountId, enabled: true }],
      }),
    });
    const body = (await response.json()) as { errors?: unknown[] };
    expect(response.ok, JSON.stringify(body)).toBe(true);
    expect(body.errors ?? []).toEqual([]);
  }

  beforeAll(async () => {
    harness = new MultiCollectorHarness({ extraGatewayEnv: { OMNESIS_EXPERIMENTAL: "1" } });
    await harness.start();
    watchDb = join(harness.gatewayConfigDir, "watch.db");
    await harness.json("/admin/lab/watches", {
      method: "PUT",
      body: JSON.stringify({ enabled: true }),
    });
    await harness.json("/admin/source-document-profiles", {
      method: "POST",
      body: JSON.stringify({
        entries: [
          profileEntry(WHATSAPP),
          profileEntry(BEEPER),
          profileEntry(TELEGRAM),
          profileEntry(SLACK),
        ],
      }),
    });
    desk = await harness.addCollector({
      name: "desk",
      hostableSourceTypes: [WHATSAPP.sourceType, BEEPER.sourceType, SLACK.sourceType],
    });
    const partitioned = { [TELEGRAM.sourceType]: "partitioned" as const };
    phoneA = await harness.addCollector({
      name: "phone-a",
      hostableSourceTypes: [TELEGRAM.sourceType],
      multiDeviceModes: partitioned,
    });
    phoneB = await harness.addCollector({
      name: "phone-b",
      hostableSourceTypes: [TELEGRAM.sourceType],
      multiDeviceModes: partitioned,
    });
    await register(desk, WHATSAPP);
    await register(desk, BEEPER);
    await register(desk, SLACK);
    await register(phoneA, TELEGRAM);
    await register(phoneB, TELEGRAM);
    live = liveWindowStart();
  }, 240_000);

  afterAll(async () => {
    await harness.destroy();
  }, 60_000);

  // The chats the cases below share, in the order they build on each other.
  let history: Chat[];
  let mayaChat: Chat;
  /** The item ids of the history the first sync delivered. */
  let seededIds: Set<string>;
  const idsOf = (platform: ChatPlatform, chat: Chat): string => `${platform.chatId(chat)}:`;

  test("a first sync journals no item, however recent its messages are and whatever its source reports", async () => {
    // Dated yesterday and the day before, well inside the seven-day horizon,
    // from a source that reports no phase at all: what keeps them quiet is
    // that they were written before the gateway first heard from the account.
    history = generateHistory({
      seed: 11,
      directChats: 3,
      groupChats: 3,
      days: 2,
      messagesPerDay: 8,
      newestDayStart: Date.parse(`${utcDay(live - DAY_MS)}T00:00:00.000Z`),
    });
    mayaChat = history.find((chat) => !chat.group && chat.members[0] === MAYA) as Chat;
    // And three more, at the ages a first sync always carries: an hour ago,
    // yesterday, last month.
    const now = Date.now();
    const recent = newChat("Riverside Estate", true, [SARAH]);
    say(recent, SARAH, now - 30 * DAY_MS, "See you at the reunion");
    say(recent, SARAH, now - DAY_MS, "Did you get home safely");
    say(recent, SARAH, now - HOUR_MS, "Call me when you can");
    seededIds = new Set(
      [...history, recent].flatMap((chat) =>
        chat.messages.map((message) => WHATSAPP.itemId(chat, message)),
      ),
    );
    const documents = renderChats(WHATSAPP, [...history, recent]);
    const stored = 12 + new Set(recent.messages.map((message) => utcDay(message.at))).size;
    expect(documents).toHaveLength(stored);

    await pushAndJournal(desk, whatsapp, documents);

    expect(documentCount(harness.getDbPath(), whatsapp)).toBe(stored);
    expect(ledgerSize(watchDb, whatsapp), "the ledger did not learn the history").toBe(99);
    expect(changes(itemEvents(watchDb, whatsapp)), "a first sync was announced").toEqual([]);
  }, 180_000);

  test("history that arrives after the first sync is quiet too", async () => {
    // A week-old day and a month-old one the first sync did not carry.
    const old = newChat("Sarah Mendez", false, [SARAH]);
    for (let index = 0; index < 5; index += 1) {
      say(old, SARAH, live - 30 * DAY_MS + index * MINUTE_MS, `An old line number ${index}`);
    }
    say(old, SARAH, live - 3 * DAY_MS, "A line from earlier this week");
    const before = head();
    await pushAndJournal(desk, whatsapp, renderChats(WHATSAPP, [old]));
    await barrier();
    expect(
      changes(since(whatsapp, before)).filter(
        (change) => !change.includes(WHATSAPP.chatId(barrierChat)),
      ),
      "a message from before the account was connected was announced",
    ).toEqual([]);
    expect(ledgerSize(watchDb, whatsapp, idsOf(WHATSAPP, old))).toBe(6);
  }, 120_000);

  test("a message written after an account was connected is announced while its source reports a bootstrap throughout", async () => {
    // A long history import: every page arrives under the bootstrap phase,
    // and somebody writes while it runs.
    await reportPhase(desk, slack, "bootstrap");
    const imported = generateHistory({
      seed: 23,
      directChats: 2,
      groupChats: 1,
      days: 2,
      messagesPerDay: 5,
      newestDayStart: Date.parse(`${utcDay(live - DAY_MS)}T00:00:00.000Z`),
    });
    const [first, second, third] = imported as [Chat, Chat, Chat];
    await pushAndJournal(desk, slack, renderChats(SLACK, [first, second]));
    expect(changes(itemEvents(watchDb, slack)), "an import announced its history").toEqual([]);

    // The next page of the import: a chat the gateway has not seen, and the
    // first chat again with the message written since.
    const written = say(first, first.members[0] ?? MAYA, live + 3 * MINUTE_MS, "Are you there");
    await pushAndJournal(desk, slack, [
      ...renderChats(SLACK, [third]),
      ...renderDay(SLACK, first, utcDay(written.at)),
    ]);

    expect(changes(itemEvents(watchDb, slack))).toEqual([`added:${SLACK.itemId(first, written)}`]);
    expect(ledgerSize(watchDb, slack)).toBe(31);
    await reportPhase(desk, slack, "incremental");
  }, 180_000);

  test("a new message journals exactly one `added`, dated when it was written", async () => {
    const before = head();
    const message = say(mayaChat, MAYA, live + 5 * MINUTE_MS, "Are you free for a call later");
    await pushAndJournal(desk, whatsapp, renderDay(WHATSAPP, mayaChat, utcDay(message.at)));

    const events = since(whatsapp, before);
    expect(changes(events)).toEqual([`added:${WHATSAPP.itemId(mayaChat, message)}`]);
    const [event] = events as [ItemEvent];
    expect(event.occurredAt).toBe(new Date(message.at).toISOString());
    expect(event.item.at).toBe(new Date(message.at).toISOString());
    expect(event.item.hasText).toBe(true);
    expect(event.item.author).toMatchObject({ isSelf: false, name: "Maya Reeves", kind: "person" });
    expect(event.item.author?.personId, "the author did not resolve to a person").toMatch(
      /^[0-9a-f-]{36}$/,
    );
    expect(event.docId).toBe(
      documentId(
        harness.getDbPath(),
        whatsapp,
        dayExternalId(WHATSAPP, mayaChat, utcDay(message.at)),
      ),
    );

    // The same day again, byte for byte: nothing is said twice.
    await push(desk, renderDay(WHATSAPP, mayaChat, utcDay(message.at)));
    await barrier();
    expect(
      since(whatsapp, before).filter((each) => each.item.id === event.item.id),
      "a re-sent day announced its message again",
    ).toHaveLength(1);
  }, 120_000);

  test("an edit is journaled only when the words change", async () => {
    const day = utcDay(live);
    const message = say(mayaChat, MAYA, live + 8 * MINUTE_MS, "The room is booked for ten");
    await pushAndJournal(desk, whatsapp, renderDay(WHATSAPP, mayaChat, day));
    const id = WHATSAPP.itemId(mayaChat, message);
    const added = itemEvents(watchDb, whatsapp).find((event) => event.item.id === id) as ItemEvent;
    const before = head();

    // The platform marks it edited without a word moving: the declaration
    // changes (a flag), the body does not, and nobody's words did. A day whose
    // body is unchanged is not handed to the journal at all, so what proves
    // the silence is a later message announced with nothing before it.
    message.edited = true;
    await push(desk, renderDay(WHATSAPP, mayaChat, day));
    await barrier();
    expect(
      since(whatsapp, before).filter((event) => event.item.id === id),
      "a flag changing was announced as an edit",
    ).toEqual([]);

    message.words = "The room is booked for eleven";
    await pushAndJournal(desk, whatsapp, renderDay(WHATSAPP, mayaChat, day));
    const edits = since(whatsapp, before).filter((event) => event.item.id === id);
    expect(changes(edits)).toEqual([`edited:${id}`]);
    expect(edits[0]?.item.fingerprint).not.toBe(added.item.fingerprint);
    expect(edits[0]?.item.flags).toContain("edited");
    expect(edits[0]?.item.at, "an edit moved the message's own time").toBe(added.item.at);

    // A reaction changes the body of the day and none of its messages' words.
    const reacted = newChat("Jamie Lopez", false, [JAMIE]);
    const line = say(reacted, JAMIE, live + 9 * MINUTE_MS, "Lunch is on me");
    await pushAndJournal(desk, beeper, renderDay(BEEPER, reacted, day));
    expect(changes(itemEvents(watchDb, beeper))).toEqual([`added:${BEEPER.itemId(reacted, line)}`]);
    const bodyBefore = renderDay(BEEPER, reacted, day)[0]?.content;
    line.reaction = "👍";
    const withReaction = renderDay(BEEPER, reacted, day);
    expect(withReaction[0]?.content).not.toBe(bodyBefore);
    await pushAndJournal(desk, beeper, withReaction);
    await barrier();
    expect(changes(itemEvents(watchDb, beeper)), "a reaction was announced").toEqual([
      `added:${BEEPER.itemId(reacted, line)}`,
    ]);
  }, 180_000);

  test("a deleted message journals one `removed`, and a deleted day one per message", async () => {
    const day = utcDay(live);
    const studio = newChat("Studio Northstar", true, [MAYA, JAMIE, DAVID]);
    const keep = say(studio, JAMIE, live + 12 * MINUTE_MS, "Keys are at the front desk");
    const gone = say(studio, DAVID, live + 13 * MINUTE_MS, "Ignore that, wrong chat");
    await pushAndJournal(desk, whatsapp, renderDay(WHATSAPP, studio, day));
    const before = head();

    studio.messages = studio.messages.filter((message) => message !== gone);
    await pushAndJournal(desk, whatsapp, renderDay(WHATSAPP, studio, day));
    const goneId = WHATSAPP.itemId(studio, gone);
    await until(
      "the deleted message's removal",
      () => changes(since(whatsapp, before)),
      (found) => found.includes(`removed:${goneId}`),
    );
    expect(changes(since(whatsapp, before))).toEqual([`removed:${goneId}`]);
    expect(since(whatsapp, before)[0]?.item.hasText).toBe(false);

    // A whole day deleted takes every message it held, and only those.
    const brief = newChat("Stellar Sound", true, [MAYA, DAVID]);
    const first = say(brief, MAYA, live + 14 * MINUTE_MS, "Load-in is at four");
    const second = say(brief, DAVID, live + 15 * MINUTE_MS, "I will bring the cables");
    const [document] = renderDay(WHATSAPP, brief, day) as [DocumentInput];
    await pushAndJournal(desk, whatsapp, [document]);
    const mark = head();
    await clientOf(desk).deleteDocuments(ProviderId(document.providerId), SourceId(whatsapp), [
      document.externalId,
    ]);
    const removed = await until(
      "both messages of the deleted day to be removed",
      () => changes(since(whatsapp, mark)),
      (found) => found.length >= 2,
    );
    expect([...removed].sort()).toEqual(
      [
        `removed:${WHATSAPP.itemId(brief, first)}`,
        `removed:${WHATSAPP.itemId(brief, second)}`,
      ].sort(),
    );
    expect(changes(since(whatsapp, before))).not.toContain(
      `removed:${WHATSAPP.itemId(studio, keep)}`,
    );
  }, 180_000);

  test("a day re-split into parts, and merged back, journals nothing", async () => {
    const day = utcDay(live);
    const busy = newChat("Riverside Estate", true, [MAYA, JAMIE, DAVID]);
    for (let index = 0; index < 40; index += 1) {
      say(
        busy,
        [MAYA, JAMIE, DAVID][index % 3] ?? MAYA,
        live + 20 * MINUTE_MS + index * 10_000,
        `Seating note ${index}: table ${index % 9} needs two more chairs`,
      );
    }
    const whole = renderDay(WHATSAPP, busy, day);
    expect(whole).toHaveLength(1);
    const before = head();
    await pushAndJournal(desk, whatsapp, whole);
    expect(since(whatsapp, before).filter((event) => event.item.change === "added")).toHaveLength(
      40,
    );
    const mark = head();
    expect(ledgerSize(watchDb, whatsapp, idsOf(WHATSAPP, busy))).toBe(40);

    // The same forty messages, now too many for one document.
    const split = renderDay(WHATSAPP, busy, day, { maxChars: 900 });
    expect(split.length).toBeGreaterThanOrEqual(3);
    expect(split[0]?.externalId).toBe(whole[0]?.externalId);
    await pushAndJournal(desk, whatsapp, split);
    await barrier();
    const stray = (): string[] =>
      changes(since(whatsapp, mark)).filter((change) => change.includes(WHATSAPP.chatId(busy)));
    expect(stray(), "moving messages between parts was announced").toEqual([]);
    expect(documentCount(harness.getDbPath(), whatsapp)).toBeGreaterThanOrEqual(split.length);

    // The ledger follows each message to the part that holds it now.
    expect(ledgerDocuments(watchDb, whatsapp, idsOf(WHATSAPP, busy))).toHaveLength(split.length);

    // A reply written now lands in the last part and answers a message in the first.
    const root = busy.messages[0];
    const reply = say(busy, JAMIE, live + 30 * MINUTE_MS, "Table 0 is sorted", {
      replyTo: root?.n,
    });
    const grown = renderDay(WHATSAPP, busy, day, { maxChars: 900 });
    await pushAndJournal(desk, whatsapp, grown);
    const replyId = WHATSAPP.itemId(busy, reply);
    const [announced] = await until(
      "the reply across parts to be announced",
      () => since(whatsapp, mark).filter((event) => event.item.id === replyId),
      (found) => found.length === 1,
    );
    const firstPart = documentId(harness.getDbPath(), whatsapp, grown[0]?.externalId ?? "");
    expect(announced?.docId).toBe(
      documentId(harness.getDbPath(), whatsapp, grown.at(-1)?.externalId ?? ""),
    );
    expect(announced?.item.parent).toMatchObject({
      itemId: WHATSAPP.itemId(busy, root as (typeof busy.messages)[number]),
      docId: firstPart,
      authorIsSelf: false,
    });
    expect(stray()).toEqual([`added:${replyId}`]);

    // And back into one document: the later parts vanish, no message does.
    const merged = renderDay(WHATSAPP, busy, day);
    expect(merged).toHaveLength(1);
    const countSplit = documentCount(harness.getDbPath(), whatsapp);
    await push(desk, merged);
    await until(
      "the gateway to drop the parts the day no longer has",
      () => documentCount(harness.getDbPath(), whatsapp),
      (count) => count === countSplit - (grown.length - 1),
    );
    await journaled(whatsapp);
    await barrier();
    expect(stray(), "merging parts back announced or removed a message").toEqual([
      `added:${replyId}`,
    ]);
    expect(ledgerSize(watchDb, whatsapp, idsOf(WHATSAPP, busy))).toBe(41);
    expect(ledgerDocuments(watchDb, whatsapp, idsOf(WHATSAPP, busy))).toHaveLength(1);
  }, 240_000);

  test("a reply to a message in another day's document resolves to that document", async () => {
    const yesterday = utcDay(live - DAY_MS);
    const root = say(
      mayaChat,
      "self",
      Date.parse(`${yesterday}T00:00:00.000Z`) + 20 * HOUR_MS,
      "Can you send the floor plan",
    );
    // Yesterday's message was written before the account was connected: the
    // ledger records it and announces nothing.
    await pushAndJournal(desk, whatsapp, renderDay(WHATSAPP, mayaChat, yesterday));
    const before = head();

    const reply = say(mayaChat, MAYA, live + 40 * MINUTE_MS, "Floor plan attached", {
      replyTo: root.n,
    });
    const [document] = renderDay(WHATSAPP, mayaChat, utcDay(reply.at)) as [DocumentInput];
    const declared = document.items?.items.find(
      (item) => item.id === WHATSAPP.itemId(mayaChat, reply),
    );
    expect(declared?.parent).toEqual({
      id: WHATSAPP.itemId(mayaChat, root),
      externalId: dayExternalId(WHATSAPP, mayaChat, yesterday),
    });
    await pushAndJournal(desk, whatsapp, [document]);

    const events = since(whatsapp, before);
    expect(changes(events)).toEqual([`added:${WHATSAPP.itemId(mayaChat, reply)}`]);
    expect(events[0]?.item.flags).toContain("repliesToSelf");
    expect(events[0]?.item.parent).toEqual({
      itemId: WHATSAPP.itemId(mayaChat, root),
      docId: documentId(
        harness.getDbPath(),
        whatsapp,
        dayExternalId(WHATSAPP, mayaChat, yesterday),
      ),
      authorIsSelf: true,
    });
  }, 120_000);

  test("a resync in place is silent, and what changed during it is recorded", async () => {
    const before = head();
    const mayaBefore = ledgerSize(watchDb, whatsapp, idsOf(WHATSAPP, mayaChat));
    await reportPhase(desk, whatsapp, "bootstrap");
    // Everything the source holds, re-sent as a resync re-sends it, with one
    // message that was edited on the platform since the gateway last read it.
    const edited = mayaChat.messages.find((message) => message.words === "Floor plan attached");
    if (!edited) throw new Error("the reply of the previous case is missing");
    edited.words = "Floor plan attached, second draft";
    await pushAndJournal(desk, whatsapp, renderChats(WHATSAPP, history));
    await reportPhase(desk, whatsapp, "incremental");
    await barrier();

    expect(
      changes(since(whatsapp, before)).filter(
        (change) => !change.includes(WHATSAPP.chatId(barrierChat)),
      ),
      "a resync announced something",
    ).toEqual([]);
    expect(ledgerSize(watchDb, whatsapp, idsOf(WHATSAPP, mayaChat))).toBe(mayaBefore);

    // The ledger took the edit in silence, so the next live change is
    // compared with it: the same words again are not an edit.
    const mark = head();
    await push(desk, renderChats(WHATSAPP, [mayaChat]));
    await barrier();
    expect(
      since(whatsapp, mark).filter((event) => event.item.id === WHATSAPP.itemId(mayaChat, edited)),
    ).toEqual([]);
  }, 180_000);

  test("a gateway killed between a write and its journaling announces the message once", async () => {
    const outcomes: string[] = [];
    for (const [round, signal] of (["SIGKILL", "SIGKILL", "SIGTERM"] as const).entries()) {
      const message = say(
        mayaChat,
        MAYA,
        live + 50 * MINUTE_MS + round * MINUTE_MS,
        `Restart round ${round} message`,
      );
      const id = WHATSAPP.itemId(mayaChat, message);
      await push(desk, renderDay(WHATSAPP, mayaChat, utcDay(message.at)));
      let journaledBeforeStop = false;
      await harness.restartGateway({
        signal,
        whileStopped: async () => {
          journaledBeforeStop = itemEvents(watchDb, whatsapp).some((event) => event.item.id === id);
          await Promise.resolve();
        },
      });
      outcomes.push(
        `${signal}:${journaledBeforeStop ? "journaled before the stop" : "recovered after it"}`,
      );
      const found = await until(
        `round ${round}'s message to be announced after the restart`,
        () => itemEvents(watchDb, whatsapp).filter((event) => event.item.id === id),
        (events) => events.length >= 1,
      );
      expect(changes(found), outcomes.join("; ")).toEqual([`added:${id}`]);
      // Nothing else is said about it once the journal has caught up again.
      await journaled(whatsapp);
      await barrier();
      expect(
        changes(itemEvents(watchDb, whatsapp).filter((event) => event.item.id === id)),
        outcomes.join("; "),
      ).toEqual([`added:${id}`]);
    }
    // History the restarts swept over stayed history.
    const announcedHistory = itemEvents(watchDb, whatsapp).filter(
      (event) => seededIds.has(event.item.id) && event.item.change !== "removed",
    );
    expect(changes(announcedHistory), "a restart announced history").toEqual([]);
  }, 420_000);

  test("two phones holding one item id on a partitioned source each announce their own", async () => {
    const day = utcDay(live);
    const shared = newChat("Trail Crew", true, [MAYA, JAMIE]);
    const first = say(shared, MAYA, live + 60 * MINUTE_MS, "Meet at the north gate");
    const documents = renderDay(TELEGRAM, shared, day);
    const externalId = dayExternalId(TELEGRAM, shared, day);
    const id = TELEGRAM.itemId(shared, first);

    await push(phoneA, documents);
    await push(phoneB, documents);
    await journaled(telegram);
    const announced = await until(
      "each phone's copy of the message to be announced",
      () => itemEvents(watchDb, telegram).filter((event) => event.item.id === id),
      (found) => found.length >= 2,
    );
    expect(changes(announced)).toEqual([`added:${id}`, `added:${id}`]);
    const docIds = new Set(announced.map((event) => event.docId));
    expect(docIds.size, "two phones' days were stored as one document").toBe(2);
    expect(ledgerSize(watchDb, telegram)).toBe(2);

    // One phone's day gains a message the other's has not synced yet.
    const second = say(shared, JAMIE, live + 61 * MINUTE_MS, "North gate, got it");
    await push(phoneA, renderDay(TELEGRAM, shared, day));
    await journaled(telegram);
    const secondId = TELEGRAM.itemId(shared, second);
    const secondEvents = await until(
      "phone A's new message to be announced",
      () => itemEvents(watchDb, telegram).filter((event) => event.item.id === secondId),
      (found) => found.length >= 1,
    );
    expect(secondEvents).toHaveLength(1);
    const docA = secondEvents[0]?.docId as string;
    expect(docIds.has(docA)).toBe(true);

    // Phone A deletes its day: its two messages are removed, phone B's stays.
    const mark = head();
    await clientOf(phoneA).deleteDocuments(
      ProviderId(`${TELEGRAM.providerType}:${TELEGRAM.accountId}`),
      SourceId(telegram),
      [externalId],
    );
    const removed = await until(
      "phone A's messages to be removed",
      () => since(telegram, mark),
      (found) => found.length >= 2,
    );
    expect([...changes(removed)].sort()).toEqual([`removed:${id}`, `removed:${secondId}`].sort());
    expect(new Set(removed.map((event) => event.docId))).toEqual(new Set([docA]));
    expect(ledgerSize(watchDb, telegram), "phone B's copy left the ledger with phone A's").toBe(1);
    expect(documentCount(harness.getDbPath(), telegram)).toBe(1);

    // Phone B catches up: the message is new in its stream, and announced there.
    await push(phoneB, renderDay(TELEGRAM, shared, day));
    const caughtUp = await until(
      "phone B's copy of the second message to be announced",
      () => since(telegram, mark).filter((event) => event.item.change === "added"),
      (found) => found.length >= 1,
    );
    expect(changes(caughtUp)).toEqual([`added:${secondId}`]);
    expect(caughtUp[0]?.docId).not.toBe(docA);
  }, 180_000);
});
