// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The items a Telegram day declares: one per message, placed over exactly
 * what the body shows for it, with the author, flags and parent the archive
 * knows. Every document here is also checked against the declaration's own
 * validator.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DOCUMENT_ITEM_LIMITS,
  documentItemsProblem,
  itemFingerprint,
  ProviderId,
  SourceId,
} from "@omnesis/types";
import { extractMessage } from "./message-extractor.js";
import { normalizeDayChat, telegramItemId, type DayRenderInput } from "./normalizer.js";
import {
  DAVID,
  HELPER_BOT,
  JAMIE,
  SELF,
  T0,
  chatOf,
  messageIn,
  privateChatWith,
} from "./testing/fixtures.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";
import type { StoredUser } from "./message-store.js";
import type { TgChat, TgMessage, TgUser } from "./client/types.js";
import type { StoredChat, StoredMessage } from "./types.js";

const PROVIDER = ProviderId(`telegram:${SELF.id}`);
const SOURCE = SourceId(`telegram-messages:${SELF.id}`);
const DAY = 86_400;

function user(u: TgUser, extra: Partial<StoredUser> = {}): StoredUser {
  return {
    userId: u.id,
    displayName: [u.firstName, u.lastName].filter(Boolean).join(" "),
    ...(u.username ? { username: u.username } : {}),
    isBot: u.isBot,
    isDeleted: u.isDeleted,
    ...extra,
  };
}

const USERS = new Map<number, StoredUser>([
  [JAMIE.id, user(JAMIE, { phoneE164: "+12025550103" })],
  [DAVID.id, user(DAVID)],
  [HELPER_BOT.id, user(HELPER_BOT)],
  [SELF.id, user(SELF, { phoneE164: "+12025550101" })],
]);

function stored(
  chat: TgChat,
  m: Omit<TgMessage, "chatId" | "box" | "outgoing"> & { id: number; outgoing?: boolean },
): StoredMessage {
  const outgoing = m.outgoing ?? m.senderId === SELF.id;
  const msg = extractMessage(messageIn(chat, m.id, m.date, m.text, { ...m, outgoing }));
  if (!msg) throw new Error("fixture message was dropped");
  return msg;
}

function asStored(chat: TgChat): StoredChat {
  return {
    chatId: chat.id,
    kind: chat.kind,
    title: chat.title,
    isArchived: chat.isArchived,
    isForum: chat.isForum,
    walkState: "done",
  };
}

function render(
  chat: TgChat,
  messages: StoredMessage[],
  extra: Partial<DayRenderInput> = {},
): DocumentInput {
  const doc = normalizeDayChat({
    chat: asStored(chat),
    date: "2026-03-10",
    messages,
    users: USERS,
    replies: new Map(messages.map((m) => [m.msgId, m])),
    self: { id: SELF.id, phoneE164: "+12025550101" },
    providerId: PROVIDER,
    sourceId: SOURCE,
    ...extra,
  });
  expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
  return doc;
}

const itemsOf = (doc: DocumentInput): DocumentItem[] => doc.items!.items;
const shown = (doc: DocumentInput, item: DocumentItem): string =>
  doc.content.slice(item.start, item.end);
const words = (doc: DocumentInput, item: DocumentItem): string | undefined =>
  item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd);

const JAMIE_CHAT = privateChatWith(JAMIE);
const GROUP = chatOf(-4005000005, "group", "Studio Northstar crew");
const FORUM = chatOf(-1006000000007, "forum", "Riverside Estate planning");

describe("the items of a Telegram day", () => {
  // Clock times are the host's local time; pin the host's zone.
  beforeAll(() => vi.stubEnv("TZ", "UTC"));
  afterAll(() => vi.unstubAllEnvs());

  it("declares one item per message, in body order, covering exactly its line", () => {
    const doc = render(JAMIE_CHAT, [
      stored(JAMIE_CHAT, { id: 1, date: T0, text: "Q4 budget review at ten?", senderId: JAMIE.id }),
      stored(JAMIE_CHAT, { id: 2, date: T0 + 120, text: "Yes, room 4", senderId: SELF.id }),
    ]);
    // The body is what it was before items existed.
    expect(doc.content).toBe(
      [
        "# Jamie Lopez — 2026-03-10",
        "",
        "**09:00** Jamie Lopez: Q4 budget review at ten?",
        "**09:02** You: Yes, room 4",
      ].join("\n"),
    );
    const [first, second] = itemsOf(doc);
    expect(itemsOf(doc)).toHaveLength(2);
    expect(shown(doc, first!)).toBe("**09:00** Jamie Lopez: Q4 budget review at ten?");
    expect(words(doc, first!)).toBe("Q4 budget review at ten?");
    expect(shown(doc, second!)).toBe("**09:02** You: Yes, room 4");
    expect(words(doc, second!)).toBe("Yes, room 4");
    expect(first).toMatchObject({
      id: `${JAMIE.id}:1`,
      at: "2026-03-10T09:00:00.000Z",
      author: {
        name: "Jamie Lopez",
        identifiers: [
          { kind: "lid", value: `telegram-user:${JAMIE.id}` },
          { kind: "phone", value: "+12025550103" },
        ],
      },
      fingerprint: itemFingerprint("Q4 budget review at ten?"),
    });
    expect(first!.flags).toBeUndefined();
    expect(first!.parent).toBeUndefined();
    expect(second).toMatchObject({
      id: `${JAMIE.id}:2`,
      at: "2026-03-10T09:02:00.000Z",
      author: {
        name: "You",
        identifiers: [
          { kind: "lid", value: `telegram-user:${SELF.id}` },
          { kind: "phone", value: "+12025550101" },
        ],
        isSelf: true,
      },
      flags: ["fromSelf"],
    });
  });

  it("an author carries the identifiers of the day's people entry for them", () => {
    const doc = render(GROUP, [
      stored(GROUP, { id: 1, date: T0, text: "one", senderId: JAMIE.id }),
      stored(GROUP, { id: 2, date: T0 + 1, text: "two", senderId: DAVID.id }),
      stored(GROUP, { id: 3, date: T0 + 2, text: "three", senderId: SELF.id }),
    ]);
    const people = doc.metadata.people ?? [];
    for (const item of itemsOf(doc)) {
      const entry = people.find((p) => p.name === item.author?.name);
      expect(entry, item.author?.name).toBeDefined();
      expect(item.author?.identifiers).toEqual(entry!.identifiers);
    }
  });

  it("scopes ids by chat: the same message number in two chats is two items", () => {
    const one = render(GROUP, [stored(GROUP, { id: 7, date: T0, text: "a", senderId: JAMIE.id })]);
    const two = render(JAMIE_CHAT, [
      stored(JAMIE_CHAT, { id: 7, date: T0, text: "a", senderId: JAMIE.id }),
    ]);
    expect(itemsOf(one)[0]!.id).toBe(telegramItemId(GROUP.id, 7));
    expect(itemsOf(two)[0]!.id).toBe(telegramItemId(JAMIE.id, 7));
    expect(itemsOf(one)[0]!.id).not.toBe(itemsOf(two)[0]!.id);
  });

  it("keeps every piece that is not the sender's words outside the text range", () => {
    const original = stored(GROUP, {
      id: 1,
      date: T0 - DAY,
      text: "Gates open at nine\nBring tickets",
      senderId: DAVID.id,
    });
    const messages = [
      stored(GROUP, {
        id: 2,
        date: T0,
        text: "Thanks!",
        senderId: JAMIE.id,
        replyToId: 1,
        editDate: T0 + 300,
      }),
      stored(GROUP, {
        id: 3,
        date: T0 + 60,
        text: "Parking is on Example Street",
        senderId: SELF.id,
        forwardFrom: "Riverside Estate",
      }),
      stored(GROUP, {
        id: 4,
        date: T0 + 120,
        text: "the floor plan",
        senderId: DAVID.id,
        media: { kind: "photo", isViewOnce: false },
      }),
      stored(GROUP, {
        id: 5,
        date: T0 + 180,
        text: "",
        senderId: DAVID.id,
        media: { kind: "document", fileName: "plan.pdf", isViewOnce: false },
      }),
      stored(GROUP, {
        id: 6,
        date: T0 + 240,
        text: "see caption",
        senderId: JAMIE.id,
        forwardFrom: "Stellar Sound",
        media: { kind: "video", durationSec: 61, isViewOnce: false },
        editDate: T0 + 400,
      }),
    ];
    const doc = render(GROUP, messages, {
      replies: new Map([[1, original], ...messages.map((m) => [m.msgId, m] as const)]),
    });
    const [reply, forward, photo, file, all] = itemsOf(doc);
    expect(shown(doc, reply!)).toBe(
      "> _David Lin: Gates open at nine_\n**09:00** Jamie Lopez: Thanks! (edited)",
    );
    expect(words(doc, reply!)).toBe("Thanks!");
    expect(shown(doc, forward!)).toBe(
      "**09:01** You: (forwarded from Riverside Estate) Parking is on Example Street",
    );
    expect(words(doc, forward!)).toBe("Parking is on Example Street");
    expect(shown(doc, photo!)).toBe("**09:02** David Lin: [Photo] the floor plan");
    expect(words(doc, photo!)).toBe("the floor plan");
    expect(shown(doc, file!)).toBe("**09:03** David Lin: [Document: plan.pdf]");
    expect(words(doc, file!)).toBeUndefined();
    expect(file!.fingerprint).toBe(itemFingerprint(""));
    expect(shown(doc, all!)).toBe(
      "**09:04** Jamie Lopez: (forwarded from Stellar Sound) [Video, 1:01] see caption (edited)",
    );
    expect(words(doc, all!)).toBe("see caption");
    expect(reply!.flags).toEqual(["edited"]);
    expect(all!.flags).toEqual(["edited"]);
  });

  it("a voice note's transcript is its words, joined to a caption when it has one", () => {
    const voice = (id: number, extra: Partial<StoredMessage>): StoredMessage => ({
      ...stored(GROUP, {
        id,
        date: T0 + id,
        text: "",
        senderId: DAVID.id,
        media: { kind: "voice", durationSec: 75, isViewOnce: false },
      }),
      ...extra,
    });
    const doc = render(GROUP, [
      voice(1, { transcript: "  the gate code is four two  " }),
      voice(2, { transcript: "spoken", text: "typed" }),
      voice(3, { transcription: "awaiting" }),
      voice(4, { transcript: "" }),
      voice(5, {}),
    ]);
    const [said, both, pending, silent, bare] = itemsOf(doc);
    expect(shown(doc, said!)).toBe(
      "**09:00** David Lin: [Voice note, 1:15]: the gate code is four two",
    );
    expect(words(doc, said!)).toBe("the gate code is four two");
    expect(shown(doc, both!)).toBe("**09:00** David Lin: [Voice note, 1:15]: spoken typed");
    expect(words(doc, both!)).toBe("spoken typed");
    expect(both!.fingerprint).toBe(itemFingerprint("spoken typed"));
    expect(shown(doc, pending!)).toMatch(/^\*\*09:00\*\* David Lin: \[Voice note, 1:15 — .+\]$/u);
    expect(words(doc, pending!)).toBeUndefined();
    expect(shown(doc, silent!)).toBe("**09:00** David Lin: [Voice note, 1:15]");
    expect(words(doc, silent!)).toBeUndefined();
    expect(shown(doc, bare!)).toBe("**09:00** David Lin: [Voice note, 1:15]");
  });

  it("a service notice is a system item with no author and no words", () => {
    const doc = render(GROUP, [
      stored(GROUP, { id: 1, date: T0, text: "", senderId: DAVID.id, service: "user_left" }),
      stored(GROUP, { id: 2, date: T0 + 60, text: "welcome", senderId: JAMIE.id }),
    ]);
    const [notice, message] = itemsOf(doc);
    expect(shown(doc, notice!)).toMatch(/^\*\*09:00\*\* _David Lin .+_$/u);
    expect(notice).toMatchObject({ id: `${GROUP.id}:1`, flags: ["system"] });
    expect(notice!.author).toBeUndefined();
    expect(words(doc, notice!)).toBeUndefined();
    expect(notice!.fingerprint).toBe(itemFingerprint("user_left"));
    expect(message!.flags).toBeUndefined();
  });

  it("a forum topic tag sits before the name, outside the words", () => {
    const doc = render(
      FORUM,
      [
        stored(FORUM, {
          id: 11,
          date: T0,
          text: "Menu tasting moved",
          senderId: DAVID.id,
          topicId: 10,
        }),
      ],
      { topics: new Map([[10, "Catering"]]) },
    );
    const [item] = itemsOf(doc);
    expect(shown(doc, item!)).toBe("**09:00** [#Catering] David Lin: Menu tasting moved");
    expect(words(doc, item!)).toBe("Menu tasting moved");
  });

  it("a bot's message is automated and written by an agent with no identifiers", () => {
    const doc = render(GROUP, [
      stored(GROUP, { id: 1, date: T0, text: "Doors at 7", senderId: HELPER_BOT.id }),
    ]);
    const [item] = itemsOf(doc);
    expect(item!.author).toEqual({ name: "Stellar Sound Bot", kind: "agent" });
    expect(item!.flags).toEqual(["automated"]);
    // A bot is not one of the day's people either.
    expect((doc.metadata.people ?? []).map((p) => p.name)).toEqual(["You"]);
  });

  it("names without identifiers whoever is not a person, and nobody when there is no name", () => {
    const deleted: TgUser = { ...DAVID, id: 5550100199, firstName: "", lastName: undefined };
    const users = new Map(USERS);
    users.set(deleted.id, { userId: deleted.id, displayName: "", isBot: false, isDeleted: true });
    const doc = render(
      GROUP,
      [
        // A channel posting as the chat.
        stored(GROUP, { id: 1, date: T0, text: "notice", senderId: GROUP.id }),
        // Telegram's service account.
        stored(GROUP, { id: 2, date: T0 + 1, text: "code", senderId: 777_000, senderName: "T" }),
        // A deleted account with no name left.
        stored(GROUP, { id: 3, date: T0 + 2, text: "gone", senderId: deleted.id }),
        // No sender at all.
        stored(GROUP, { id: 4, date: T0 + 3, text: "anon" }),
        // Named by the message only.
        stored(GROUP, { id: 5, date: T0 + 4, text: "hi", senderName: "Guest" }),
      ],
      { users },
    );
    const [channel, service, gone, anon, guest] = itemsOf(doc);
    expect(channel!.author).toBeUndefined();
    expect(service!.author).toEqual({ name: "T" });
    expect(gone!.author).toBeUndefined();
    expect(shown(doc, gone!)).toBe("**09:00** Unknown: gone");
    expect(anon!.author).toBeUndefined();
    expect(guest!.author).toEqual({ name: "Guest" });
    for (const item of itemsOf(doc)) expect(item.flags).toBeUndefined();
  });

  it("leaves a name too long to declare out of the author, keeping the identifiers", () => {
    const long = "N".repeat(DOCUMENT_ITEM_LIMITS.nameChars + 1);
    const users = new Map(USERS);
    users.set(DAVID.id, user(DAVID, { displayName: long }));
    const doc = render(
      GROUP,
      [stored(GROUP, { id: 1, date: T0, text: "hi", senderId: DAVID.id })],
      { users },
    );
    expect(itemsOf(doc)[0]!.author).toEqual({
      identifiers: [{ kind: "lid", value: `telegram-user:${DAVID.id}` }],
    });
    expect(doc.content).toContain(`${long}: hi`);
  });

  describe("parents", () => {
    const reply = (extra: Partial<TgMessage> = {}): StoredMessage =>
      stored(GROUP, {
        id: 9,
        date: T0 + 600,
        text: "On it",
        senderId: JAMIE.id,
        replyToId: 3,
        ...extra,
      });

    it("names a parent in the same day by id alone", () => {
      const parent = stored(GROUP, { id: 3, date: T0, text: "Who has keys?", senderId: DAVID.id });
      const doc = render(GROUP, [parent, reply()]);
      const [, item] = itemsOf(doc);
      expect(item!.parent).toEqual({ id: `${GROUP.id}:3` });
      expect(item!.flags).toBeUndefined();
    });

    it("names a parent on another day with that day's document, at any distance", () => {
      for (const daysBack of [1, 400]) {
        const parent = stored(GROUP, {
          id: 3,
          date: T0 - daysBack * DAY,
          text: "Who has keys?",
          senderId: DAVID.id,
        });
        const child = reply();
        const doc = render(GROUP, [child], { replies: new Map([[3, parent]]) });
        const date = new Date((T0 - daysBack * DAY) * 1000).toISOString().slice(0, 10);
        expect(itemsOf(doc)[0]!.parent).toEqual({
          id: `${GROUP.id}:3`,
          externalId: `${GROUP.id}:${date}`,
        });
      }
    });

    it("says a reply answers the owner whenever the parent is the owner's", () => {
      const own = stored(GROUP, { id: 3, date: T0 - DAY, text: "Mine", senderId: SELF.id });
      const elsewhere = render(GROUP, [reply()], { replies: new Map([[3, own]]) });
      expect(itemsOf(elsewhere)[0]!.flags).toEqual(["repliesToSelf"]);
      const sameDay = stored(GROUP, { id: 3, date: T0, text: "Mine", senderId: SELF.id });
      const together = render(GROUP, [sameDay, reply()]);
      expect(itemsOf(together)[1]!.flags).toEqual(["repliesToSelf"]);
      // The owner answering themself is both.
      const selfReply = render(GROUP, [sameDay, reply({ senderId: SELF.id })]);
      expect(itemsOf(selfReply)[1]!.flags).toEqual(["fromSelf", "repliesToSelf"]);
    });

    it("names no parent when the archive does not hold the message replied to", () => {
      const doc = render(GROUP, [reply()], { replies: new Map() });
      const [item] = itemsOf(doc);
      expect(item!.parent).toBeUndefined();
      expect(item!.flags).toBeUndefined();
      expect(shown(doc, item!)).toBe("**09:10** Jamie Lopez: On it");
    });

    it("names no parent that no document holds: before the cutoff, or cut from this day", () => {
      const before = stored(GROUP, { id: 3, date: T0 - DAY, text: "old", senderId: SELF.id });
      const cut = render(GROUP, [reply()], {
        replies: new Map([[3, before]]),
        cutoffTs: T0 - DAY + 1,
      });
      expect(itemsOf(cut)[0]!.parent).toBeUndefined();
      // The quote is still shown and the owner is still who was answered.
      expect(shown(cut, itemsOf(cut)[0]!)).toContain("> _You: old_\n");
      expect(itemsOf(cut)[0]!.flags).toEqual(["repliesToSelf"]);
      // At the cutoff exactly, the parent's day is published.
      const kept = render(GROUP, [reply()], {
        replies: new Map([[3, before]]),
        cutoffTs: T0 - DAY,
      });
      expect(itemsOf(kept)[0]!.parent?.externalId).toBe(`${GROUP.id}:2026-03-09`);
      // A parent of this very day that the day does not render.
      const sameDay = stored(GROUP, { id: 3, date: T0 - 3600, text: "early", senderId: DAVID.id });
      const partial = render(GROUP, [reply()], { replies: new Map([[3, sameDay]]) });
      expect(itemsOf(partial)[0]!.parent).toBeUndefined();
    });

    it("never names a message as its own parent", () => {
      const self = reply({ replyToId: 9 });
      const doc = render(GROUP, [self]);
      expect(itemsOf(doc)[0]!.parent).toBeUndefined();
    });

    it("follows a chain of replies across three days", () => {
      const root = stored(GROUP, { id: 1, date: T0 - 2 * DAY, text: "root", senderId: SELF.id });
      const middle = stored(GROUP, {
        id: 2,
        date: T0 - DAY,
        text: "middle",
        senderId: DAVID.id,
        replyToId: 1,
      });
      const leaf = stored(GROUP, {
        id: 3,
        date: T0,
        text: "leaf",
        senderId: JAMIE.id,
        replyToId: 2,
      });
      const dayTwo = render(GROUP, [middle], { date: "2026-03-09", replies: new Map([[1, root]]) });
      const dayThree = render(GROUP, [leaf], { replies: new Map([[2, middle]]) });
      expect(itemsOf(dayTwo)[0]).toMatchObject({
        parent: { id: `${GROUP.id}:1`, externalId: `${GROUP.id}:2026-03-08` },
        flags: ["repliesToSelf"],
      });
      expect(itemsOf(dayThree)[0]!.parent).toEqual({
        id: `${GROUP.id}:2`,
        externalId: dayTwo.externalId,
      });
      expect(itemsOf(dayThree)[0]!.flags).toBeUndefined();
    });
  });

  describe("stability", () => {
    const base = (): StoredMessage[] => [
      stored(GROUP, { id: 10, date: T0, text: "first", senderId: JAMIE.id }),
      stored(GROUP, { id: 11, date: T0 + 60, text: "second", senderId: DAVID.id }),
    ];
    const facts = (doc: DocumentInput): Array<[string, string]> =>
      itemsOf(doc).map((item) => [item.id, item.fingerprint]);

    it("ids and fingerprints survive an earlier message arriving late", () => {
      const before = render(GROUP, base());
      const late = stored(GROUP, { id: 4, date: T0 - 60, text: "earlier", senderId: SELF.id });
      const after = render(GROUP, [late, ...base()]);
      expect(facts(after).slice(1)).toEqual(facts(before));
      // Every offset moved by the length of the new line.
      const shift = itemsOf(after)[1]!.start - itemsOf(before)[0]!.start;
      expect(shift).toBe("**08:59** You: earlier\n".length);
      expect(itemsOf(after)[2]!.textStart! - itemsOf(before)[1]!.textStart!).toBe(shift);
    });

    it("ids and fingerprints survive a sender being renamed", () => {
      const before = render(GROUP, base());
      const users = new Map(USERS);
      users.set(JAMIE.id, user(JAMIE, { displayName: "J. 🧗🏽‍♀️ Lopez-Lin" }));
      const after = render(GROUP, base(), { users });
      expect(facts(after)).toEqual(facts(before));
      expect(itemsOf(after)[0]!.author?.name).toBe("J. 🧗🏽‍♀️ Lopez-Lin");
      expect(words(after, itemsOf(after)[0]!)).toBe("first");
      expect(words(after, itemsOf(after)[1]!)).toBe("second");
    });

    it("an edit changes the fingerprint of that message only, and never an id", () => {
      const before = render(GROUP, base());
      const edited = base();
      edited[1] = { ...edited[1]!, text: "second, revised", editTs: T0 + 900 };
      const after = render(GROUP, edited);
      expect(facts(after)[0]).toEqual(facts(before)[0]);
      expect(itemsOf(after)[1]!.id).toBe(itemsOf(before)[1]!.id);
      expect(itemsOf(after)[1]!.fingerprint).not.toBe(itemsOf(before)[1]!.fingerprint);
      expect(itemsOf(after)[1]!.flags).toEqual(["edited"]);
    });

    it("a fingerprint ignores everything but the words", () => {
      const plain = render(GROUP, base());
      const dressed = base();
      dressed[0] = {
        ...dressed[0]!,
        editTs: T0 + 5,
        forwardFrom: "Riverside Estate",
        replyToId: 11,
        topicId: 3,
      };
      const after = render(GROUP, dressed, { topics: new Map([[3, "Trips"]]) });
      expect(itemsOf(after)[0]!.fingerprint).toBe(itemsOf(plain)[0]!.fingerprint);
      // A transcript arriving for a voice note is a change of words.
      const voice: StoredMessage = {
        ...stored(GROUP, {
          id: 12,
          date: T0 + 120,
          text: "",
          senderId: DAVID.id,
          media: { kind: "voice", durationSec: 3, isViewOnce: false },
        }),
      };
      const silent = render(GROUP, [voice]);
      const spoken = render(GROUP, [{ ...voice, transcript: "tide at noon" }]);
      expect(itemsOf(spoken)[0]!.id).toBe(itemsOf(silent)[0]!.id);
      expect(itemsOf(spoken)[0]!.fingerprint).not.toBe(itemsOf(silent)[0]!.fingerprint);
    });

    it("a deleted message takes its item with it and leaves the others as they were", () => {
      const before = render(GROUP, [
        ...base(),
        stored(GROUP, { id: 12, date: T0 + 120, text: "third", senderId: JAMIE.id }),
      ]);
      const after = render(GROUP, [
        base()[0]!,
        stored(GROUP, { id: 12, date: T0 + 120, text: "third", senderId: JAMIE.id }),
      ]);
      expect(facts(after)).toEqual([facts(before)[0], facts(before)[2]]);
    });
  });

  describe("text that is hard to index", () => {
    const cases: Array<[string, string, string]> = [
      ["emoji with joiners and skin tones", "Jamie 🧗🏽‍♀️", "on my way 👩‍👩‍👧‍👦🏳️‍🌈 👍🏿"],
      ["astral characters at both ends", "𝒥amie", "𝄞 clef and 𐍈"],
      ["CJK", "林大卫", "明天上午十点开会。場所は四階です"],
      ["right-to-left", "ديفيد لين", "نلتقي غدًا في العاشرة — שלום עולם"],
      ["markdown and newlines", "Jamie *Lopez*", "**bold**\n> quoted\n_x_: y"],
      ["combining marks", "Jámíe", "é ñ ǘ"],
    ];
    it.each(cases)("%s in names and text", (_label, name, text) => {
      const users = new Map(USERS);
      users.set(JAMIE.id, user(JAMIE, { displayName: name }));
      const messages = [
        stored(GROUP, { id: 1, date: T0, text, senderId: JAMIE.id }),
        stored(GROUP, { id: 2, date: T0 + 60, text, senderId: SELF.id, replyToId: 1 }),
        stored(GROUP, {
          id: 3,
          date: T0 + 120,
          text,
          senderId: JAMIE.id,
          forwardFrom: name,
          media: { kind: "document", fileName: `${text.split("\n")[0]}.txt`, isViewOnce: false },
          editDate: T0 + 500,
        }),
      ];
      const doc = render(GROUP, messages, { users });
      expect(itemsOf(doc)).toHaveLength(3);
      for (const item of itemsOf(doc)) {
        expect(words(doc, item)).toBe(text);
        expect(item.fingerprint).toBe(itemFingerprint(text));
      }
      expect(itemsOf(doc)[0]!.author?.name).toBe(name);
      expect(shown(doc, itemsOf(doc)[1]!).startsWith(`> _${name}: ${text.split("\n")[0]}_\n`)).toBe(
        true,
      );
      // Items tile the body: nothing but the title and line breaks lies between them.
      let at = doc.content.indexOf("\n") + 1;
      for (const item of itemsOf(doc)) {
        expect(doc.content.slice(at, item.start)).toBe("\n");
        at = item.end;
      }
      expect(at).toBe(doc.content.length);
    });

    it("a message with no words still has an item, with no text range", () => {
      const doc = render(GROUP, [
        stored(GROUP, {
          id: 1,
          date: T0,
          text: "",
          senderId: JAMIE.id,
          media: { kind: "sticker", summary: "🦊", isViewOnce: false },
        }),
      ]);
      const [item] = itemsOf(doc);
      expect(shown(doc, item!)).toBe("**09:00** Jamie Lopez: [Sticker 🦊]");
      expect(item!.textStart).toBeUndefined();
      expect(item!.textEnd).toBeUndefined();
    });
  });

  it("a very long day declares every message once, and no declaration past the bound", () => {
    const many = Array.from({ length: 3000 }, (_, i) =>
      stored(GROUP, {
        id: i + 1,
        date: T0 + i,
        text: `note ${i} 🗒️`,
        senderId: i % 3 === 0 ? SELF.id : i % 3 === 1 ? JAMIE.id : DAVID.id,
      }),
    );
    const doc = render(GROUP, many);
    expect(itemsOf(doc)).toHaveLength(3000);
    expect(new Set(itemsOf(doc).map((item) => item.id)).size).toBe(3000);
    expect(words(doc, itemsOf(doc)[2999]!)).toBe("note 2999 🗒️");

    const over = Array.from({ length: DOCUMENT_ITEM_LIMITS.items + 1 }, (_, i) =>
      stored(GROUP, { id: i + 1, date: T0, text: "x", senderId: JAMIE.id }),
    );
    const whole = normalizeDayChat({
      chat: asStored(GROUP),
      date: "2026-03-10",
      messages: over,
      users: USERS,
      replies: new Map(),
      self: { id: SELF.id },
      providerId: PROVIDER,
      sourceId: SOURCE,
    });
    // Nothing is dropped from the body; the day goes out undeclared.
    expect(whole.items).toBeUndefined();
    expect(whole.content.split("\n")).toHaveLength(DOCUMENT_ITEM_LIMITS.items + 3);
  });
});
