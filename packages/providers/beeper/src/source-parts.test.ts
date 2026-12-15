// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * What the sync loop does with a day written as several documents: how many
 * it remembers, what it emits when the day shrinks, and what it names deleted
 * when every message of the day is gone.
 */

import { describe, expect, test } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { BeeperClient } from "./client.js";
import { MemoryTokens } from "./credentials.js";
import { BeeperSource } from "./source.js";
import { beeperStateSpec } from "./state.js";
import { FakeBeeper, LINKEDIN_ACCOUNT, MAYA, msg } from "./testing/fake-beeper.js";
import type { DocumentInput, SyncIssue } from "@omnesis/types";
import type { BeeperCursor } from "./state.js";
import type { BeeperTuning } from "./types.js";

const NOW = Date.parse("2026-03-10T12:00:00.000Z");
const CHAT = "!li-maya:beeper.example";
const DAY = `${CHAT}:2026-03-09`;
const ACCOUNT = LINKEDIN_ACCOUNT.accountID;

function source(fake: FakeBeeper, tuning: Partial<BeeperTuning> = {}): BeeperSource {
  return new BeeperSource({
    client: new BeeperClient(new MemoryTokens({ accessToken: fake.issueToken() }), {
      fetchImpl: fake.fetch,
    }),
    providerId: ProviderId("beeper:linkedin"),
    sourceId: SourceId("beeper:linkedin"),
    now: () => NOW,
    account: ACCOUNT,
    tuning,
  });
}

interface Cycle {
  docs: DocumentInput[];
  deleted: string[];
  cursor: BeeperCursor;
  issues: SyncIssue[] | undefined;
}

async function cycle(src: BeeperSource, start: BeeperCursor | null): Promise<Cycle> {
  const docs: DocumentInput[] = [];
  const deleted: string[] = [];
  let cursor = start;
  for (let calls = 0; calls < 200; calls++) {
    const page = await src.sync(cursor);
    docs.push(...page.documents);
    deleted.push(...page.deletedExternalIds);
    expect(page.presentExternalIds).toBeUndefined();
    cursor = page.cursor;
    if (!page.hasMore) return { docs, deleted, cursor, issues: page.issues };
  }
  throw new Error("the cycle never finished");
}

const LONG = "x".repeat(120_000);

/** A chat with one earlier day and a 9 March of `texts`, an hour apart from 08:00. */
function inbox(texts: string[]): FakeBeeper {
  const fake = new FakeBeeper();
  fake.addChat({
    id: CHAT,
    accountID: ACCOUNT,
    participants: [LINKEDIN_ACCOUNT.user, MAYA],
    messages: [
      msg(MAYA, "2026-03-08T08:00:00.000Z", "The day before."),
      ...texts.map((text, index) =>
        msg(MAYA, `2026-03-09T${String(8 + index).padStart(2, "0")}:00:00.000Z`, text),
      ),
    ],
  });
  return fake;
}

/** The chat's messages of 9 March, and a bump of its activity so the next cycle reads it. */
function ninth(fake: FakeBeeper, activity: string) {
  const chat = fake.chats.get(CHAT)!;
  chat.lastActivity = activity;
  return chat.messages.filter((m) => m.timestamp.startsWith("2026-03-09"));
}

const ids = (docs: DocumentInput[]): string[] => docs.map((d) => d.externalId);

describe("Beeper sync: a day written as several documents", () => {
  test("its document count is kept in the cursor, through the end of the walk and a decode", async () => {
    const fake = inbox([LONG, LONG, LONG]);
    const first = await cycle(source(fake), null);
    expect(ids(first.docs)).toEqual([`${CHAT}:2026-03-08`, DAY, `${DAY}#part-2`, `${DAY}#part-3`]);
    expect(first.deleted).toEqual([]);
    expect(first.cursor.accounts?.[ACCOUNT]?.split).toEqual({ [DAY]: 3 });
    expect(first.cursor.accounts?.[ACCOUNT]?.watermark).toBe(Date.parse("2026-03-09T10:00:00Z"));
    expect(beeperStateSpec.decode(structuredClone(first.cursor))).toEqual(first.cursor);
  });

  test("a day that shrinks is re-emitted with the smaller count, and nothing is named deleted", async () => {
    const fake = inbox([LONG, LONG, LONG]);
    const src = source(fake);
    const first = await cycle(src, null);
    ninth(fake, "2026-03-09T11:00:00.000Z")[2]!.isDeleted = true;
    const second = await cycle(src, first.cursor);
    expect(ids(second.docs)).toEqual([`${CHAT}:2026-03-08`, DAY, `${DAY}#part-2`]);
    expect(second.docs[1]!.continuation).toEqual({ of: DAY, part: 1, parts: 2 });
    expect(second.deleted).toEqual([]);
    expect(second.cursor.accounts?.[ACCOUNT]?.split).toEqual({ [DAY]: 2 });

    const left = ninth(fake, "2026-03-09T12:00:00.000Z");
    left[1]!.isDeleted = true;
    const third = await cycle(src, second.cursor);
    expect(ids(third.docs)).toEqual([`${CHAT}:2026-03-08`, DAY]);
    // One document declared part 1 of 1: what tells the gateway part 2 is gone.
    expect(third.docs[1]!.continuation).toEqual({ of: DAY, part: 1, parts: 1 });
    expect(third.deleted).toEqual([]);
    expect(third.cursor.accounts?.[ACCOUNT]?.split).toBeUndefined();
  });

  test("a day whose messages are all deleted has every one of its documents named deleted, once", async () => {
    const fake = inbox([LONG, LONG, LONG]);
    const src = source(fake);
    const first = await cycle(src, null);
    for (const message of ninth(fake, "2026-03-09T11:00:00.000Z")) message.isDeleted = true;
    const second = await cycle(src, first.cursor);
    expect(ids(second.docs)).toEqual([`${CHAT}:2026-03-08`]);
    expect(second.deleted).toEqual([DAY, `${DAY}#part-2`, `${DAY}#part-3`]);
    expect(second.cursor.accounts?.[ACCOUNT]?.split).toBeUndefined();

    // Unchanged upstream: the chat is not read again and nothing is repeated.
    const third = await cycle(src, second.cursor);
    expect(third.docs).toEqual([]);
    expect(third.deleted).toEqual([]);
  });

  test("a one-document day whose messages are all deleted is named deleted", async () => {
    const fake = inbox(["short", "also short"]);
    const src = source(fake);
    const first = await cycle(src, null);
    expect(first.cursor.accounts?.[ACCOUNT]?.split).toBeUndefined();
    for (const message of ninth(fake, "2026-03-09T11:00:00.000Z")) message.isDeleted = true;
    const second = await cycle(src, first.cursor);
    expect(second.deleted).toEqual([DAY]);
  });

  test("a cursor that never recorded the count still names the day's first document", async () => {
    const fake = inbox([LONG, LONG, LONG]);
    const src = source(fake);
    const first = await cycle(src, null);
    const { split: _split, ...state } = first.cursor.accounts![ACCOUNT]!;
    const older: BeeperCursor = { ...first.cursor, accounts: { [ACCOUNT]: state } };
    expect(beeperStateSpec.decode(structuredClone(older))).toEqual(older);
    for (const message of ninth(fake, "2026-03-09T11:00:00.000Z")) message.isDeleted = true;
    const second = await cycle(src, older);
    expect(second.deleted).toEqual([DAY]);
  });

  test("a day Beeper no longer lists, or lists without a deletion, is never named deleted", async () => {
    const fake = inbox(["short"]);
    const src = source(fake);
    const first = await cycle(src, null);
    const chat = fake.chats.get(CHAT)!;
    // The day's message is gone from Beeper's window, not deleted on the network.
    chat.messages = chat.messages.filter((m) => !m.timestamp.startsWith("2026-03-09"));
    chat.lastActivity = "2026-03-09T11:00:00.000Z";
    const second = await cycle(src, first.cursor);
    expect(second.deleted).toEqual([]);

    // Hidden is not deleted.
    chat.messages.push(msg(MAYA, "2026-03-09T09:00:00.000Z", "hidden", { isHidden: true }));
    chat.lastActivity = "2026-03-09T12:00:00.000Z";
    const third = await cycle(src, second.cursor);
    expect(third.deleted).toEqual([]);
  });

  test("a deleted message beside one that still renders deletes nothing", async () => {
    const fake = inbox(["stays", "goes"]);
    const src = source(fake);
    const first = await cycle(src, null);
    ninth(fake, "2026-03-09T11:00:00.000Z")[1]!.isDeleted = true;
    const second = await cycle(src, first.cursor);
    expect(second.deleted).toEqual([]);
    expect(second.docs.find((d) => d.externalId === DAY)?.metadata.extra?.messageCount).toBe(1);
  });

  test("an unreadable message in the chat keeps its emptied days: it may be the one that renders", async () => {
    const fake = inbox(["goes"]);
    const src = source(fake);
    const first = await cycle(src, null);
    for (const message of ninth(fake, "2026-03-09T11:00:00.000Z")) message.isDeleted = true;
    fake.chats.get(CHAT)!.messages.push({
      id: "m-broken",
      senderID: MAYA.id,
      timestamp: "2026-03-09T09:30:00.000Z",
      text: "unreadable",
      raw: { timestamp: "not a time" },
    });
    const second = await cycle(src, first.cursor);
    expect(second.deleted).toEqual([]);
    expect(second.issues).toEqual([
      expect.objectContaining({ code: "beeper-unreadable-items", count: 1 }),
    ]);
  });

  test("a deleted-only day before the first day read whole is left alone", async () => {
    const fake = new FakeBeeper();
    fake.messagePageSize = 2;
    fake.addChat({
      id: CHAT,
      accountID: ACCOUNT,
      participants: [LINKEDIN_ACCOUNT.user, MAYA],
      messages: [
        msg(MAYA, "2026-03-05T08:00:00.000Z", "never read"),
        msg(MAYA, "2026-03-06T08:00:00.000Z", "past the cap, still on the network"),
        msg(MAYA, "2026-03-06T09:00:00.000Z", "deleted", { isDeleted: true }),
        msg(MAYA, "2026-03-07T08:00:00.000Z", "four"),
        msg(MAYA, "2026-03-07T09:00:00.000Z", "five"),
      ],
    });
    const result = await cycle(source(fake, { maxMessagePagesPerChat: 2 }), null);
    // Two pages reach back to the deleted message of the 6th; the rest of that
    // day was not read, so the day is neither rendered nor called empty.
    expect(ids(result.docs)).toEqual([`${CHAT}:2026-03-07`]);
    expect(result.deleted).toEqual([]);
    expect(result.issues).toEqual([
      expect.objectContaining({ code: "beeper-history-truncated", count: 1 }),
    ]);
  });
});

describe("Beeper sync: the message page cap", () => {
  test("a capped re-read never re-emits a stored day with fewer messages", async () => {
    const fake = new FakeBeeper();
    fake.messagePageSize = 2;
    fake.addChat({
      id: CHAT,
      accountID: ACCOUNT,
      participants: [LINKEDIN_ACCOUNT.user, MAYA],
      messages: [
        msg(MAYA, "2026-03-09T08:00:00.000Z", "one"),
        msg(MAYA, "2026-03-09T09:00:00.000Z", "two"),
        msg(MAYA, "2026-03-09T10:00:00.000Z", "three"),
      ],
    });
    const whole = await cycle(source(fake), null);
    expect(whole.docs.map((d) => d.metadata.extra?.messageCount)).toEqual([3]);

    // The day gains two messages; a source capped at one page reads only them.
    fake.chats
      .get(CHAT)!
      .messages.push(
        msg(MAYA, "2026-03-09T11:00:00.000Z", "four"),
        msg(MAYA, "2026-03-09T12:00:00.000Z", "five"),
      );
    const capped = await cycle(source(fake, { maxMessagePagesPerChat: 1 }), whole.cursor);
    expect(capped.docs).toEqual([]);
    expect(capped.deleted).toEqual([]);
    expect(capped.issues).toEqual([
      expect.objectContaining({ code: "beeper-history-truncated", severity: "info", count: 1 }),
    ]);
  });
});
