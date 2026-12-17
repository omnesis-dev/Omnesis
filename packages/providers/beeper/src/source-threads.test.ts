// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Replies posted only in a thread. The Beeper app leaves a chat's last
 * activity where it was for them, so the chat list alone never shows them;
 * the source finds them by searching the account's recent messages.
 */

import { describe, expect, test } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { BeeperClient } from "./client.js";
import { MemoryTokens } from "./credentials.js";
import { beeperItemId } from "./normalizer.js";
import { BeeperSource } from "./source.js";
import { FakeBeeper, MATRIX_ACCOUNT, MAYA, OWNER, msg } from "./testing/fake-beeper.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";
import type { BeeperCursor } from "./state.js";
import type { BeeperTuning } from "./types.js";
import type { FakeMessage } from "./testing/fake-beeper.js";

const NOW = Date.parse("2026-03-10T12:00:00.000Z");
const SOCIAL = "!mx-social:beeper.example";
const OTHER = "!mx-other:beeper.example";

function source(fake: FakeBeeper, tuning: Partial<BeeperTuning> = {}): BeeperSource {
  return new BeeperSource({
    client: new BeeperClient(new MemoryTokens({ accessToken: fake.issueToken() }), {
      fetchImpl: fake.fetch,
    }),
    providerId: ProviderId("beeper:nova-beeper.example"),
    sourceId: SourceId("beeper:nova-beeper.example"),
    account: MATRIX_ACCOUNT.accountID,
    now: () => NOW,
    tuning,
  });
}

async function cycle(
  src: BeeperSource,
  start: BeeperCursor | null,
): Promise<{ docs: DocumentInput[]; cursor: BeeperCursor }> {
  const docs: DocumentInput[] = [];
  let cursor = start;
  for (let calls = 0; calls < 500; calls++) {
    const page = await src.sync(cursor);
    docs.push(...page.documents);
    cursor = page.cursor;
    if (!page.hasMore) return { docs, cursor };
  }
  throw new Error("the cycle never finished");
}

function socialChat(fake: FakeBeeper, messages: FakeMessage[]): FakeMessage[] {
  fake.addChat({
    id: SOCIAL,
    accountID: MATRIX_ACCOUNT.accountID,
    title: "#social",
    type: "group",
    participants: [OWNER, MAYA],
    messages,
  });
  return messages;
}

/** A reply posted only in the thread under `parent`. */
function threadReply(
  sender: typeof MAYA | "self",
  timestamp: string,
  text: string,
  parent: FakeMessage,
): FakeMessage {
  return msg(sender, timestamp, text, { linkedMessageID: parent.id, inThread: true });
}

const doc = (docs: DocumentInput[], day: string): DocumentInput | undefined =>
  docs.find((d) => d.externalId === `${SOCIAL}:${day}`);
const item = (d: DocumentInput, m: FakeMessage): DocumentItem | undefined =>
  d.items?.items.find((i) => i.id === beeperItemId(SOCIAL, m.id));
const paths = (fake: FakeBeeper, from: number): string[] =>
  fake.requests.slice(from).map((r) => r.path);

describe("Beeper sync: thread replies", () => {
  test("a reply posted only in a thread arrives with its parent, though the chat's activity never moved", async () => {
    const fake = new FakeBeeper();
    const [root] = socialChat(fake, [msg(MAYA, "2026-03-09T14:00:00.000Z", "Workout update")]);
    const src = source(fake);
    const first = await cycle(src, null);
    expect(doc(first.docs, "2026-03-09")).toBeDefined();

    const thanks = threadReply("self", "2026-03-10T09:13:14.000Z", "Thank you!", root!);
    const welcome = threadReply(MAYA, "2026-03-10T09:13:18.000Z", "You're welcome!", thanks);
    fake.chats.get(SOCIAL)!.messages.push(thanks, welcome);
    const before = fake.requests.length;
    const second = await cycle(src, first.cursor);

    // The chat list still says the chat was last active on the 9th.
    expect(paths(fake, before)).toContain("/v1/messages/search");
    const tenth = doc(second.docs, "2026-03-10");
    expect(tenth).toBeDefined();
    expect(tenth!.content).toContain("Thank you!");
    expect(tenth!.content).toContain("You're welcome!");
    // The first reply answers the post of the day before, named by that day's document.
    expect(item(tenth!, thanks)).toMatchObject({
      parent: { id: beeperItemId(SOCIAL, root!.id), externalId: `${SOCIAL}:2026-03-09` },
      flags: expect.arrayContaining(["fromSelf"]),
    });
    // The second answers the first, in the same document.
    expect(item(tenth!, welcome)!.parent).toEqual({ id: beeperItemId(SOCIAL, thanks.id) });
    expect(item(tenth!, welcome)!.flags).toContain("repliesToSelf");

    // Nothing new: the chat is not read again.
    const settled = fake.requests.length;
    const third = await cycle(src, second.cursor);
    expect(third.docs).toEqual([]);
    expect(
      paths(fake, settled).filter((p) => p.includes("/messages") && p.startsWith("/v1/chats")),
    ).toEqual([]);
  });

  test("a thread reply in a chat the listing does not reach is read, and an older parent is looked up", async () => {
    const fake = new FakeBeeper();
    // One message a page, so a read stops right past the first day it covers.
    fake.messagePageSize = 1;
    const [root] = socialChat(fake, [
      msg(MAYA, "2026-03-01T10:00:00.000Z", "Plans for the spring?"),
      msg(MAYA, "2026-03-04T10:00:00.000Z", "Anyone?"),
    ]);
    fake.addChat({
      id: OTHER,
      accountID: MATRIX_ACCOUNT.accountID,
      participants: [OWNER, MAYA],
      messages: [msg(MAYA, "2026-03-09T18:00:00.000Z", "See you tomorrow")],
    });
    const src = source(fake);
    const first = await cycle(src, null);

    const reply = threadReply("self", "2026-03-10T08:00:00.000Z", "A trip to the coast.", root!);
    fake.chats.get(SOCIAL)!.messages.push(reply);
    const before = fake.requests.length;
    const second = await cycle(src, first.cursor);

    const tenth = doc(second.docs, "2026-03-10");
    expect(item(tenth!, reply)!.parent).toEqual({
      id: beeperItemId(SOCIAL, root!.id),
      externalId: `${SOCIAL}:2026-03-01`,
    });
    // The parent was fetched on its own and its day is not written again.
    expect(paths(fake, before)).toContain(
      `/v1/chats/${encodeURIComponent(SOCIAL)}/messages/${encodeURIComponent(root!.id)}`,
    );
    expect(doc(second.docs, "2026-03-01")).toBeUndefined();
    expect(second.cursor.accounts?.[MATRIX_ACCOUNT.accountID]?.watermark).toBe(
      Date.parse(reply.timestamp),
    );
  });

  test("a parent Beeper no longer has leaves the reply without one", async () => {
    const fake = new FakeBeeper();
    fake.messagePageSize = 1;
    socialChat(fake, [msg(MAYA, "2026-03-04T10:00:00.000Z", "Anyone?")]);
    fake.addChat({
      id: OTHER,
      accountID: MATRIX_ACCOUNT.accountID,
      participants: [OWNER, MAYA],
      messages: [msg(MAYA, "2026-03-09T18:00:00.000Z", "See you tomorrow")],
    });
    const src = source(fake);
    const first = await cycle(src, null);
    const reply = msg("self", "2026-03-10T08:00:00.000Z", "Still on?", {
      linkedMessageID: "m-gone",
      inThread: true,
    });
    fake.chats.get(SOCIAL)!.messages.push(reply);
    const second = await cycle(src, first.cursor);
    expect(item(doc(second.docs, "2026-03-10")!, reply)!.parent).toBeUndefined();
  });

  test("a first sync reads every chat whole and does not search", async () => {
    const fake = new FakeBeeper();
    const [root] = socialChat(fake, [msg(MAYA, "2026-03-09T14:00:00.000Z", "Workout update")]);
    fake.chats
      .get(SOCIAL)!
      .messages.push(threadReply("self", "2026-03-10T09:00:00.000Z", "Thank you!", root!));
    const result = await cycle(source(fake), null);
    expect(fake.requests.map((r) => r.path)).not.toContain("/v1/messages/search");
    expect(doc(result.docs, "2026-03-10")!.content).toContain("Thank you!");
  });

  test("the search asks for every chat of the account after the floor, and stops at its page cap", async () => {
    const fake = new FakeBeeper();
    socialChat(
      fake,
      Array.from({ length: 30 }, (_, i) =>
        msg(
          MAYA,
          new Date(Date.parse("2026-03-09T00:00:00.000Z") + i * 60_000).toISOString(),
          `m${i}`,
        ),
      ),
    );
    const src = source(fake, { maxSearchPages: 1 });
    const first = await cycle(src, null);
    const before = fake.requests.length;
    await cycle(src, first.cursor);
    const searches = fake.requests.slice(before).filter((r) => r.path === "/v1/messages/search");
    expect(searches).toHaveLength(1);
    const watermark = first.cursor.accounts![MATRIX_ACCOUNT.accountID]!.watermark!;
    expect(searches[0]!.query).toEqual({
      accountIDs: MATRIX_ACCOUNT.accountID,
      dateAfter: new Date(watermark - 24 * 60 * 60 * 1000).toISOString(),
      limit: "20",
      includeMuted: "true",
      excludeLowPriority: "false",
    });
  });
});
