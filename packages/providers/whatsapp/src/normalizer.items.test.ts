// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The item declaration of a day document: one item per rendered message, with
 * ranges that point at exactly the text the body shows for it.
 */

import { describe, test, expect } from "vitest";
import {
  DOCUMENT_ITEM_LIMITS,
  documentContinuationProblem,
  documentItemsProblem,
  ProviderId,
  SourceId,
} from "@omnesis/types";
import { normalizeDayChat, normalizeDayChatParts, whatsappItemId } from "./normalizer.js";
import type { QuotedMessageLocation } from "./normalizer.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";
import type { StoredChat, StoredContact, StoredMessage } from "./types.js";

/** JIDs are assembled from their parts so no literal reads as an address. */
const pn = (user: string): string => `${user}@s.whatsapp.net`;
const group = (id: string): string => `${id}@g.us`;
const lid = (id: string): string => `${id}@lid`;

const PROVIDER = ProviderId("whatsapp:+12025550101");
const SOURCE = SourceId("whatsapp-messages:+12025550101");
const SELF_JID = pn("12025550101");
const MAYA_JID = pn("12025550123");
const JAMIE_JID = pn("12025550142");
const DAVID_LID = lid("200000000000009");
const GROUP = group("120000000000000001");
const DATE = "2024-03-08";
/** 2024-03-08T12:13:20Z. */
const T0 = 1_709_900_000;

/** The clock time the body shows for a timestamp: the host's local `HH:MM`. */
function hhmm(timestamp: number): string {
  return new Date(timestamp * 1000).toTimeString().slice(0, 5);
}

function makeMsg(overrides: Partial<StoredMessage> = {}): StoredMessage {
  return {
    id: "m1",
    chatJid: GROUP,
    senderJid: MAYA_JID,
    senderName: "Maya",
    fromMe: false,
    timestamp: T0,
    type: "text",
    text: "Hello",
    ...overrides,
  };
}

const groupChat: StoredChat = { jid: GROUP, name: "Northstar crew", isGroup: true };
const contacts = new Map<string, StoredContact>([
  [MAYA_JID, { jid: MAYA_JID, name: "Maya" }],
  [JAMIE_JID, { jid: JAMIE_JID, name: "Jamie" }],
]);

interface DayOptions {
  chatJid?: string;
  chat?: StoredChat;
  contacts?: Map<string, StoredContact>;
  lidPhoneMap?: Map<string, string>;
  quotedElsewhere?: ReadonlyMap<string, QuotedMessageLocation>;
}

function day(messages: StoredMessage[], options: DayOptions = {}): DocumentInput {
  const chatJid = options.chatJid ?? GROUP;
  return normalizeDayChat(
    chatJid,
    DATE,
    messages,
    "chat" in options ? options.chat : chatJid === GROUP ? groupChat : undefined,
    options.contacts ?? contacts,
    PROVIDER,
    SOURCE,
    options.lidPhoneMap ?? new Map(),
    undefined,
    false,
    options.quotedElsewhere,
  );
}

/** The day's documents, in parts of at most `maxPartChars` when given. */
function dayParts(
  messages: StoredMessage[],
  options: DayOptions = {},
  maxPartChars?: number,
): DocumentInput[] {
  const chatJid = options.chatJid ?? GROUP;
  return normalizeDayChatParts(
    chatJid,
    DATE,
    messages,
    "chat" in options ? options.chat : chatJid === GROUP ? groupChat : undefined,
    options.contacts ?? contacts,
    PROVIDER,
    SOURCE,
    options.lidPhoneMap ?? new Map(),
    undefined,
    false,
    options.quotedElsewhere,
    maxPartChars,
  );
}

/** The document's items after checking the declaration against its body. */
function itemsOf(doc: DocumentInput): DocumentItem[] {
  expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
  expect(doc.items?.version).toBe(1);
  return doc.items?.items ?? [];
}

/** Everything the body shows for an item. */
function shown(doc: DocumentInput, item: DocumentItem): string {
  return doc.content.slice(item.start, item.end);
}

/** The item's own words, or `undefined` when it declares none. */
function words(doc: DocumentInput, item: DocumentItem): string | undefined {
  return item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd);
}

function only(doc: DocumentInput): DocumentItem {
  const items = itemsOf(doc);
  expect(items).toHaveLength(1);
  return items[0]!;
}

describe("a day's body and its items", () => {
  test("a mixed day renders its body with one item per message", () => {
    const messages = [
      makeMsg({ id: "A1", text: "Is the rehearsal room booked?" }),
      makeMsg({
        id: "A2",
        senderJid: JAMIE_JID,
        senderName: "Jamie",
        timestamp: T0 + 60,
        type: "image",
        text: "the floor plan",
        media: { filename: "floor-plan.jpg" },
      }),
      makeMsg({
        id: "A3",
        fromMe: true,
        senderJid: SELF_JID,
        senderName: "",
        timestamp: T0 + 120,
        text: "Booked for Thursday.",
        quotedText: "Is the rehearsal room booked?\nSecond line",
        quotedSender: MAYA_JID,
        quotedId: "A1",
      }),
      makeMsg({ id: "A4", timestamp: T0 + 180, type: "system", text: "Maya changed the subject" }),
      makeMsg({
        id: "A5",
        timestamp: T0 + 240,
        type: "audio",
        text: "",
        media: { seconds: 75, isVoiceNote: true },
        transcript: "  see you there  ",
      }),
      makeMsg({
        id: "R1",
        timestamp: T0 + 300,
        type: "reaction",
        text: "👍",
        reactionEmoji: "👍",
        reactionTargetId: "A3",
      }),
    ];
    const doc = day(messages);

    expect(doc.content).toBe(
      [
        `# Northstar crew (group) — ${DATE}`,
        "",
        `**${hhmm(T0)}** Maya: Is the rehearsal room booked?`,
        `**${hhmm(T0 + 60)}** Jamie: [Image: floor-plan.jpg] the floor plan`,
        "> _Maya: Is the rehearsal room booked?_",
        `**${hhmm(T0 + 120)}** You: Booked for Thursday.`,
        `**${hhmm(T0 + 180)}** _Maya changed the subject_`,
        `**${hhmm(T0 + 240)}** Maya: [Voice note, 1:15]: see you there`,
        "",
        `**${hhmm(T0 + 300)}** Maya: 👍 _(reaction)_`,
      ].join("\n"),
    );

    const items = itemsOf(doc);
    expect(items.map((item) => item.id)).toEqual(
      ["A1", "A2", "A3", "A4", "A5"].map((id) => `${GROUP}:${id}`),
    );
    expect(items.map((item) => words(doc, item))).toEqual([
      "Is the rehearsal room booked?",
      "the floor plan",
      "Booked for Thursday.",
      undefined,
      "see you there",
    ]);
    expect(items.map((item) => shown(doc, item))).toEqual([
      `**${hhmm(T0)}** Maya: Is the rehearsal room booked?`,
      `**${hhmm(T0 + 60)}** Jamie: [Image: floor-plan.jpg] the floor plan`,
      `> _Maya: Is the rehearsal room booked?_\n**${hhmm(T0 + 120)}** You: Booked for Thursday.`,
      `**${hhmm(T0 + 180)}** _Maya changed the subject_`,
      `**${hhmm(T0 + 240)}** Maya: [Voice note, 1:15]: see you there`,
    ]);
    expect(items.map((item) => item.at)).toEqual(
      [0, 60, 120, 180, 240].map((offset) => new Date((T0 + offset) * 1000).toISOString()),
    );
    expect(items.map((item) => item.flags)).toEqual([
      undefined,
      undefined,
      ["fromSelf"],
      ["system"],
      undefined,
    ]);
    expect(items[2]!.parent).toEqual({ id: `${GROUP}:A1` });
    // The message count the document reports is the number of items.
    expect(doc.metadata.extra?.messageCount).toBe(items.length);
  });

  const quote = { quotedText: "earlier words", quotedSender: JAMIE_JID };
  const quoteLine = "> _Jamie: earlier words_\n";
  const head = `**${hhmm(T0)}** Maya: `;
  const shapes: Array<{
    name: string;
    msg: Partial<StoredMessage>;
    line: string;
    text: string | undefined;
  }> = [
    { name: "text", msg: { text: "Hello there" }, line: `${head}Hello there`, text: "Hello there" },
    { name: "text with no words", msg: { text: "" }, line: head, text: undefined },
    {
      name: "text over several lines",
      msg: { text: "one\ntwo\n\nfour" },
      line: `${head}one\ntwo\n\nfour`,
      text: "one\ntwo\n\nfour",
    },
    {
      name: "quoted reply",
      msg: { text: "Agreed", ...quote },
      line: `${quoteLine}${head}Agreed`,
      text: "Agreed",
    },
    {
      name: "reply quoting an unknown sender",
      msg: { text: "Agreed", quotedText: "first\nsecond" },
      line: `> _someone: first_\n${head}Agreed`,
      text: "Agreed",
    },
    {
      name: "image with a caption",
      msg: { type: "image", text: "the receipt", media: { filename: "r.jpg" } },
      line: `${head}[Image: r.jpg] the receipt`,
      text: "the receipt",
    },
    {
      name: "image without a caption or file name",
      msg: { type: "image", text: "" },
      line: `${head}[Image: photo]`,
      text: undefined,
    },
    {
      name: "video with a duration and a caption",
      msg: { type: "video", text: "finish line", media: { seconds: 65 }, ...quote },
      line: `${quoteLine}${head}[Video 1:05] finish line`,
      text: "finish line",
    },
    {
      name: "video without either",
      msg: { type: "video", text: "" },
      line: `${head}[Video]`,
      text: undefined,
    },
    {
      name: "voice note with a transcript",
      msg: {
        type: "audio",
        text: "",
        media: { seconds: 9, isVoiceNote: true },
        transcript: " running late \n",
      },
      line: `${head}[Voice note, 0:09]: running late`,
      text: "running late",
    },
    {
      name: "voice note awaiting its transcript",
      msg: {
        type: "audio",
        text: "",
        media: { seconds: 9, isVoiceNote: true },
        transcription: "awaiting",
      },
      line: `${head}[Voice note, 0:09 — awaiting transcription]`,
      text: undefined,
    },
    {
      name: "voice note whose audio is gone",
      msg: {
        type: "audio",
        text: "",
        media: { isVoiceNote: true },
        mediaState: "unavailable",
      },
      line: `${head}[Voice note, ? — audio unavailable]`,
      text: undefined,
    },
    {
      name: "voice note with a blank transcript",
      msg: { type: "audio", text: "", media: { seconds: 3, isVoiceNote: true }, transcript: "  " },
      line: `${head}[Voice note, 0:03]`,
      text: undefined,
    },
    {
      name: "audio file with a transcript",
      msg: { type: "audio", text: "", media: { seconds: 130 }, transcript: "the chorus" },
      line: `${head}[Audio, 2:10]: the chorus`,
      text: "the chorus",
    },
    {
      name: "document, whose caption the body does not show",
      msg: { type: "document", text: "hidden caption", media: { filename: "plan.pdf" }, ...quote },
      line: `${quoteLine}${head}[Document: plan.pdf]`,
      text: undefined,
    },
    {
      name: "sticker, which never shows a quote",
      msg: { type: "sticker", text: "", ...quote },
      line: `${head}[Sticker]`,
      text: undefined,
    },
    {
      name: "media of an unknown kind with a caption",
      msg: { type: "media", text: "look" },
      line: `${head}[Media] look`,
      text: "look",
    },
    {
      name: "location, whose label is not the sender's words",
      msg: { type: "location", text: "the riverside estate, 42 Example Street" },
      line: `${head}[Location] the riverside estate, 42 Example Street`,
      text: undefined,
    },
    {
      name: "shared contact",
      msg: { type: "contact", text: "David" },
      line: `${head}[Contact] David`,
      text: undefined,
    },
    {
      name: "unknown type with text",
      msg: { type: "poll", text: "Thursday or Friday?", ...quote },
      line: `${quoteLine}${head}Thursday or Friday?`,
      text: "Thursday or Friday?",
    },
    {
      name: "unknown type without text",
      msg: { type: "poll", text: "", ...quote },
      line: `${head}[poll]`,
      text: undefined,
    },
  ];

  test.each(shapes)("$name", ({ msg, line, text }) => {
    const doc = day([makeMsg(msg)]);
    expect(doc.content).toBe(`# Northstar crew (group) — ${DATE}\n\n${line}`);
    const item = only(doc);
    expect(shown(doc, item)).toBe(line);
    expect(words(doc, item)).toBe(text);
    expect(item.flags).toBeUndefined();
    expect(item.transcribed).toBe(msg.transcript?.trim() ? true : undefined);
    expect(item.author?.name).toBe("Maya");
  });

  test("a system line is an item with the system flag, no author and no words", () => {
    const doc = day([
      makeMsg({ type: "system", text: "Message deleted", mentionedJids: [SELF_JID], edited: true }),
    ]);
    const item = only(doc);
    expect(shown(doc, item)).toBe(`**${hhmm(T0)}** _Message deleted_`);
    expect(words(doc, item)).toBeUndefined();
    expect(item.flags).toEqual(["system"]);
    expect(item.author).toBeUndefined();
    expect(item.parent).toBeUndefined();
  });

  test("a system line's fingerprint follows its text", () => {
    const a = only(day([makeMsg({ type: "system", text: "Maya joined" })]));
    const b = only(day([makeMsg({ type: "system", text: "Maya left" })]));
    const again = only(day([makeMsg({ type: "system", text: "Maya joined" })]));
    expect(a.fingerprint).not.toBe(b.fingerprint);
    expect(a.fingerprint).toBe(again.fingerprint);
  });

  test("a location's fingerprint follows its label", () => {
    const a = only(day([makeMsg({ type: "location", text: "Northstar studio" })]));
    const b = only(day([makeMsg({ type: "location", text: "the riverside estate" })]));
    expect(a.fingerprint).not.toBe(b.fingerprint);
  });
});

describe("reactions", () => {
  const reaction = (overrides: Partial<StoredMessage> = {}): StoredMessage =>
    makeMsg({
      id: "R1",
      timestamp: T0 + 600,
      type: "reaction",
      text: "❤️",
      reactionEmoji: "❤️",
      reactionTargetId: "m1",
      ...overrides,
    });

  test("a reaction is not an item: its line sits after every item, inside none", () => {
    const doc = day([makeMsg(), reaction(), reaction({ id: "R2", fromMe: true })]);
    const items = itemsOf(doc);
    expect(items.map((item) => item.id)).toEqual([`${GROUP}:m1`]);
    const tail = doc.content.slice(items[0]!.end);
    expect(tail).toBe(
      `\n\n**${hhmm(T0 + 600)}** Maya: ❤️ _(reaction)_\n**${hhmm(T0 + 600)}** You: ❤️ _(reaction)_`,
    );
  });

  test("a day holding only reactions declares an empty list of items", () => {
    const doc = day([reaction()]);
    expect(doc.content).toBe(
      `# Northstar crew (group) — ${DATE}\n\n\n**${hhmm(T0 + 600)}** Maya: ❤️ _(reaction)_`,
    );
    expect(doc.items).toEqual({ version: 1, items: [] });
    expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
  });

  test("a reply that quotes a reaction's id names no parent", () => {
    const doc = day([makeMsg({ quotedId: "R1" }), reaction()]);
    expect(only(doc).parent).toBeUndefined();
  });
});

describe("text in every script", () => {
  const cases = [
    { name: "emoji with joiners and modifiers", text: "🏃‍♀️💨 ready 👍🏽 👨‍👩‍👧" },
    { name: "astral characters at both ends", text: "𝒳 marks the spot 𝒴" },
    { name: "CJK", text: "明日は晴れるといいね。再见！" },
    { name: "right-to-left", text: "مرحبا بالجميع — שלום" },
    { name: "mixed direction with digits", text: "Ride at 9 يوم الأحد 🚴 日曜日" },
    { name: "combining marks", text: "Café déjà vu" },
    { name: "markdown-looking text", text: "**not a time** _(reaction)_ > _quote_" },
  ];

  test.each(cases)("$name as the words", ({ text }) => {
    const doc = day([makeMsg({ text })]);
    expect(words(doc, only(doc))).toBe(text);
  });

  test.each(cases)("$name as the sender's name", ({ text }) => {
    const doc = day([makeMsg({ senderName: text, text: "plain words" })], {
      contacts: new Map(),
    });
    const item = only(doc);
    expect(item.author?.name).toBe(text);
    expect(words(doc, item)).toBe("plain words");
    expect(shown(doc, item)).toBe(`**${hhmm(T0)}** ${text}: plain words`);
  });

  test.each(cases)("$name as the quoted preview and the caption", ({ text }) => {
    const doc = day([
      makeMsg({ type: "image", text, quotedText: text, quotedSender: JAMIE_JID }),
      makeMsg({ id: "m2", timestamp: T0 + 1, text }),
    ]);
    const items = itemsOf(doc);
    expect(items.map((item) => words(doc, item))).toEqual([text, text]);
  });

  test("words that are a lone emoji keep both halves of the pair inside the range", () => {
    const doc = day([makeMsg({ text: "😀" }), makeMsg({ id: "m2", text: "😀😀" })]);
    const [a, b] = itemsOf(doc);
    expect(a!.textEnd! - a!.textStart!).toBe(2);
    expect(b!.textEnd! - b!.textStart!).toBe(4);
  });
});

describe("stability of ids and fingerprints", () => {
  const base = [
    makeMsg({ id: "A1", text: "first" }),
    makeMsg({ id: "A2", senderJid: JAMIE_JID, senderName: "", timestamp: T0 + 60, text: "second" }),
    makeMsg({ id: "A3", timestamp: T0 + 120, text: "third 🌊" }),
  ];
  const stable = (doc: DocumentInput) =>
    itemsOf(doc).map((item) => [item.id, item.fingerprint, item.at, words(doc, item)]);

  test("renaming a contact shifts the offsets and nothing else", () => {
    const before = day(base);
    const renamed = day(base, {
      contacts: new Map([
        [MAYA_JID, { jid: MAYA_JID, name: "Maya-Okonkwo 🎻" }],
        [JAMIE_JID, { jid: JAMIE_JID, name: "J" }],
      ]),
    });
    expect(stable(renamed)).toEqual(stable(before));
    expect(itemsOf(renamed).map((item) => item.start)).not.toEqual(
      itemsOf(before).map((item) => item.start),
    );
    expect(itemsOf(renamed).map((item) => item.author?.name)).toEqual([
      "Maya-Okonkwo 🎻",
      "J",
      "Maya-Okonkwo 🎻",
    ]);
  });

  test("renaming the group shifts every offset by the same amount", () => {
    const before = itemsOf(day(base));
    const after = itemsOf(day(base, { chat: { ...groupChat, name: "Crew" } }));
    const shift = "Crew".length - "Northstar crew".length;
    expect(after.map((item) => item.start)).toEqual(before.map((item) => item.start + shift));
    expect(after.map((item) => item.fingerprint)).toEqual(before.map((item) => item.fingerprint));
  });

  test("an older message arriving later lands mid-day without disturbing the others", () => {
    const before = day(base);
    const backfilled = makeMsg({ id: "A0", timestamp: T0 + 30, text: "arrived late" });
    // The store hands a day over ordered by time.
    const after = day([base[0]!, backfilled, base[1]!, base[2]!]);
    expect(itemsOf(after).map((item) => item.id)).toEqual(
      ["A1", "A0", "A2", "A3"].map((id) => `${GROUP}:${id}`),
    );
    const kept = stable(after).filter(([id]) => id !== `${GROUP}:A0`);
    expect(kept).toEqual(stable(before));
    expect(itemsOf(after)[2]!.start).toBeGreaterThan(itemsOf(before)[1]!.start);
  });

  test("an edit changes the fingerprint and sets the flag; the id stays", () => {
    const before = only(day([makeMsg({ text: "see you at 7" })]));
    const edited = only(day([makeMsg({ text: "see you at 8", edited: true })]));
    expect(edited.id).toBe(before.id);
    expect(edited.fingerprint).not.toBe(before.fingerprint);
    expect(edited.flags).toEqual(["edited"]);
    expect(before.flags).toBeUndefined();
  });

  test("a transcript arriving changes a voice note's fingerprint and gives it words", () => {
    const voice = { type: "audio", text: "", media: { seconds: 4, isVoiceNote: true } };
    const pending = day([makeMsg(voice)]);
    const done = day([makeMsg({ ...voice, transcript: "on my way" })]);
    expect(words(pending, only(pending))).toBeUndefined();
    expect(words(done, only(done))).toBe("on my way");
    expect(only(done).fingerprint).not.toBe(only(pending).fingerprint);
    expect(only(done).id).toBe(only(pending).id);
  });

  test("the same message id in two chats makes two different item ids", () => {
    const inGroup = only(day([makeMsg({ id: "SAME" })]));
    const direct = only(
      day([makeMsg({ id: "SAME", chatJid: MAYA_JID })], { chatJid: MAYA_JID, chat: undefined }),
    );
    expect(inGroup.id).toBe(whatsappItemId(GROUP, "SAME"));
    expect(direct.id).toBe(whatsappItemId(MAYA_JID, "SAME"));
    expect(inGroup.id).not.toBe(direct.id);
  });
});

describe("authors", () => {
  /** The identifiers of the document's participant entry with this name. */
  function participant(doc: DocumentInput, name: string) {
    const entry = doc.metadata.people?.find(
      (person) => person.role === "participant" && person.name === name,
    );
    expect(entry, `participant ${name}`).toBeDefined();
    return [
      ...(entry!.phones ?? []).map((value) => ({ kind: "phone", value })),
      ...(entry!.lids ?? []).map((value) => ({ kind: "lid", value })),
    ];
  }

  test("a phone sender carries the identifiers of their participant entry", () => {
    const doc = day([makeMsg()]);
    const item = only(doc);
    expect(item.author).toEqual({
      name: "Maya",
      identifiers: [{ kind: "phone", value: "+12025550123" }],
    });
    expect(item.author?.identifiers).toEqual(participant(doc, "Maya"));
  });

  test("a LID sender with a known phone carries both, as their participant entry does", () => {
    const doc = day([makeMsg({ senderJid: DAVID_LID, senderName: "David" })], {
      lidPhoneMap: new Map([["200000000000009", "+12025550177"]]),
    });
    const item = only(doc);
    expect(item.author?.identifiers).toEqual([
      { kind: "phone", value: "+12025550177" },
      { kind: "lid", value: "whatsapp:200000000000009" },
    ]);
    expect(item.author?.identifiers).toEqual(participant(doc, "David"));
  });

  test("a LID sender nobody has a phone for carries the LID alone", () => {
    const doc = day([makeMsg({ senderJid: DAVID_LID, senderName: "David" })]);
    const item = only(doc);
    expect(item.author?.identifiers).toEqual([{ kind: "lid", value: "whatsapp:200000000000009" }]);
    expect(item.author?.identifiers).toEqual(participant(doc, "David"));
    expect(item.author?.isSelf).toBeUndefined();
  });

  test("the owner's group message is theirs: isSelf, the account's phone, fromSelf", () => {
    const doc = day([makeMsg({ fromMe: true, senderJid: pn("12025550101:7") })]);
    const item = only(doc);
    expect(item.author).toEqual({
      name: "You",
      identifiers: [{ kind: "phone", value: "+12025550101" }],
      isSelf: true,
    });
    expect(item.flags).toEqual(["fromSelf"]);
    expect(item.author?.identifiers).toEqual(participant(doc, "You"));
  });

  test("in a one-to-one chat the owner's message does not take the other party's number", () => {
    // Baileys reports the chat's JID as the sender of the owner's own message.
    const doc = day(
      [
        makeMsg({ id: "in", chatJid: MAYA_JID }),
        makeMsg({
          id: "out",
          chatJid: MAYA_JID,
          senderJid: MAYA_JID,
          fromMe: true,
          senderName: "",
        }),
      ],
      { chatJid: MAYA_JID, chat: undefined },
    );
    const [incoming, outgoing] = itemsOf(doc);
    expect(incoming!.author?.identifiers).toEqual([{ kind: "phone", value: "+12025550123" }]);
    expect(incoming!.flags).toBeUndefined();
    expect(outgoing!.author).toEqual({
      name: "You",
      identifiers: [{ kind: "phone", value: "+12025550101" }],
      isSelf: true,
    });
    expect(outgoing!.flags).toEqual(["fromSelf"]);
  });

  test("an account without a phone in its source id still marks the owner", () => {
    const doc = normalizeDayChat(GROUP, DATE, [makeMsg({ fromMe: true })], groupChat, contacts);
    expect(only(doc).author).toEqual({ name: "You", isSelf: true });
  });

  test("a name longer than a declaration allows is left out; the identifiers stay", () => {
    const long = "N".repeat(DOCUMENT_ITEM_LIMITS.nameChars + 1);
    const doc = day([makeMsg({ senderName: long })], { contacts: new Map() });
    const item = only(doc);
    expect(item.author).toEqual({ identifiers: [{ kind: "phone", value: "+12025550123" }] });
    expect(shown(doc, item)).toContain(long);
  });

  test("a sender of an unknown JID shape is named and carries no identifiers", () => {
    const doc = day([makeMsg({ senderJid: "newsletter-1@newsletter", senderName: "" })], {
      contacts: new Map(),
    });
    expect(only(doc).author).toEqual({ name: "newsletter-1@newsletter" });
  });
});

describe("reply parents", () => {
  const parent = makeMsg({ id: "P", text: "Who brings the cables?" });
  const reply = (overrides: Partial<StoredMessage> = {}): StoredMessage =>
    makeMsg({
      id: "C",
      senderJid: JAMIE_JID,
      senderName: "Jamie",
      timestamp: T0 + 60,
      text: "I do",
      quotedId: "P",
      ...overrides,
    });

  test("a parent in the same day is named by id alone", () => {
    const doc = day([parent, reply()]);
    const [, child] = itemsOf(doc);
    expect(child!.parent).toEqual({ id: `${GROUP}:P` });
    expect(child!.flags).toBeUndefined();
  });

  test("a parent that sorts after its reply is still named", () => {
    const doc = day([reply({ timestamp: T0 - 60 }), parent]);
    const [child] = itemsOf(doc);
    expect(child!.id).toBe(`${GROUP}:C`);
    expect(child!.parent).toEqual({ id: `${GROUP}:P` });
  });

  test("a parent in another day is named with that day's document", () => {
    const doc = day([reply()], {
      quotedElsewhere: new Map([["P", { date: "2024-03-06", fromMe: false }]]),
    });
    expect(only(doc).parent).toEqual({
      id: `${GROUP}:P`,
      externalId: `${GROUP}:2024-03-06`,
    });
    expect(doc.externalId).toBe(`${GROUP}:${DATE}`);
  });

  test("a parent the archive does not hold is not named at all", () => {
    const doc = day([reply({ quotedText: "Who brings the cables?", quotedSender: MAYA_JID })]);
    const item = only(doc);
    expect(item.parent).toBeUndefined();
    expect(shown(doc, item)).toContain("> _Maya: Who brings the cables?_\n");
  });

  test("a parent located in this day but not among its messages is not named", () => {
    const doc = day([reply()], {
      quotedElsewhere: new Map([["P", { date: DATE, fromMe: false }]]),
    });
    expect(only(doc).parent).toBeUndefined();
  });

  test("the day's own message wins over a location given for the same id", () => {
    const doc = day([parent, reply()], {
      quotedElsewhere: new Map([["P", { date: "2024-03-06", fromMe: true }]]),
    });
    const [, child] = itemsOf(doc);
    expect(child!.parent).toEqual({ id: `${GROUP}:P` });
    expect(child!.flags).toBeUndefined();
  });

  test("a message that quotes its own id names no parent", () => {
    const doc = day([makeMsg({ id: "X", quotedId: "X" })]);
    expect(only(doc).parent).toBeUndefined();
  });

  test("a chain of replies names each link", () => {
    const doc = day([
      parent,
      reply(),
      reply({ id: "D", timestamp: T0 + 120, quotedId: "C" }),
      reply({ id: "E", timestamp: T0 + 180, quotedId: "D" }),
    ]);
    expect(itemsOf(doc).map((item) => item.parent?.id)).toEqual([
      undefined,
      `${GROUP}:P`,
      `${GROUP}:C`,
      `${GROUP}:D`,
    ]);
  });

  describe("repliesToSelf", () => {
    test("set when the same-day parent is the owner's", () => {
      const doc = day([makeMsg({ id: "P", fromMe: true }), reply()]);
      expect(itemsOf(doc)[1]!.flags).toEqual(["repliesToSelf"]);
    });

    test("set when the parent in another day is the owner's", () => {
      const doc = day([reply()], {
        quotedElsewhere: new Map([["P", { date: "2024-03-07", fromMe: true }]]),
      });
      expect(only(doc).flags).toEqual(["repliesToSelf"]);
    });

    test("set from the quoted participant when the parent itself is unknown", () => {
      const doc = day([reply({ quotedSender: pn("12025550101:12") })]);
      const item = only(doc);
      expect(item.parent).toBeUndefined();
      expect(item.flags).toEqual(["repliesToSelf"]);
    });

    test("set when the quoted participant is the owner's LID", () => {
      const doc = day([reply({ quotedSender: lid("300000000000001:2") })], {
        lidPhoneMap: new Map([["300000000000001", "+12025550101"]]),
      });
      expect(only(doc).flags).toEqual(["repliesToSelf"]);
    });

    test("not set for a quoted participant who is someone else", () => {
      const doc = day([reply({ quotedSender: MAYA_JID })]);
      expect(only(doc).flags).toBeUndefined();
    });

    test("the owner replying to their own message carries both flags", () => {
      const doc = day([
        makeMsg({ id: "P", fromMe: true }),
        reply({ fromMe: true, senderJid: SELF_JID }),
      ]);
      expect(itemsOf(doc)[1]!.flags).toEqual(["fromSelf", "repliesToSelf"]);
    });
  });
});

describe("mentions", () => {
  test("a mention of the owner's phone JID, with or without a device suffix", () => {
    for (const jid of [SELF_JID, pn("12025550101:3")]) {
      const doc = day([makeMsg({ text: "@12025550101 can you?", mentionedJids: [MAYA_JID, jid] })]);
      expect(only(doc).flags).toEqual(["mentionsSelf"]);
    }
  });

  test("a mention of the owner's LID", () => {
    const doc = day([makeMsg({ mentionedJids: [lid("300000000000001")] })], {
      lidPhoneMap: new Map([["300000000000001", "+12025550101"]]),
    });
    expect(only(doc).flags).toEqual(["mentionsSelf"]);
  });

  test("a LID nobody has mapped to the owner is not a mention of them", () => {
    const doc = day([makeMsg({ mentionedJids: [lid("300000000000001")] })]);
    expect(only(doc).flags).toBeUndefined();
  });

  test("mentions of other people and an empty list set nothing", () => {
    expect(only(day([makeMsg({ mentionedJids: [JAMIE_JID] })])).flags).toBeUndefined();
    expect(only(day([makeMsg({ mentionedJids: [] })])).flags).toBeUndefined();
  });

  test("every flag at once, in a fixed order", () => {
    const doc = day([
      makeMsg({ id: "P", fromMe: true, senderJid: SELF_JID }),
      makeMsg({
        id: "C",
        fromMe: true,
        senderJid: SELF_JID,
        timestamp: T0 + 1,
        quotedId: "P",
        mentionedJids: [SELF_JID],
        edited: true,
      }),
    ]);
    expect(itemsOf(doc)[1]!.flags).toEqual(["fromSelf", "mentionsSelf", "repliesToSelf", "edited"]);
  });
});

describe("messages that cannot be items", () => {
  test("a second message with an id already used that day stays in the body, outside any item", () => {
    const doc = day([
      makeMsg({ id: "DUP", text: "first copy" }),
      makeMsg({ id: "DUP", timestamp: T0 + 60, text: "second copy" }),
      makeMsg({ id: "m3", timestamp: T0 + 120, text: "after" }),
    ]);
    const items = itemsOf(doc);
    expect(items.map((item) => words(doc, item))).toEqual(["first copy", "after"]);
    expect(doc.content).toContain(`**${hhmm(T0 + 60)}** Maya: second copy`);
    expect(doc.metadata.extra?.messageCount).toBe(3);
  });

  test("a message without an id, or with one too long to declare, is body text only", () => {
    const tooLong = "x".repeat(DOCUMENT_ITEM_LIMITS.idChars);
    const doc = day([
      makeMsg({ id: "", text: "no id" }),
      makeMsg({ id: tooLong, timestamp: T0 + 1, text: "long id" }),
      makeMsg({ id: "ok", timestamp: T0 + 2, text: "fine", quotedId: tooLong }),
    ]);
    const item = only(doc);
    expect(item.id).toBe(`${GROUP}:ok`);
    expect(item.parent).toBeUndefined();
    expect(doc.content).toContain("Maya: no id\n");
    expect(doc.content).toContain("Maya: long id\n");
  });
});

describe("large days", () => {
  function manyMessages(count: number): StoredMessage[] {
    const senders = [MAYA_JID, JAMIE_JID, DAVID_LID];
    return Array.from({ length: count }, (_, index) =>
      makeMsg({
        id: `L${index}`,
        senderJid: senders[index % senders.length]!,
        senderName: index % 3 === 2 ? "David 🌊" : "",
        fromMe: index % 11 === 0,
        timestamp: T0 + index,
        text: index % 7 === 0 ? `🚴 lap ${index} 完了` : `lap ${index}`,
        quotedId: index % 50 === 49 ? `L${index - 40}` : undefined,
      }),
    );
  }

  test("a day of five thousand messages declares every one, in body order", () => {
    const messages = manyMessages(5000);
    const doc = day(messages);
    const items = itemsOf(doc);
    expect(items).toHaveLength(5000);
    items.forEach((item, index) => {
      expect(item.id).toBe(`${GROUP}:L${index}`);
      expect(words(doc, item)).toBe(messages[index]!.text);
    });
    expect(items.filter((item) => item.parent).length).toBe(100);
    expect(new Set(items.map((item) => item.id)).size).toBe(5000);
  });

  test("a day at the declaration's bound is one document; one past it continues in a second", () => {
    const atBound = day(manyMessages(DOCUMENT_ITEM_LIMITS.items));
    expect(itemsOf(atBound)).toHaveLength(DOCUMENT_ITEM_LIMITS.items);
    expect(atBound.continuation).toEqual({ of: `${GROUP}:${DATE}`, part: 1, parts: 1 });

    const messages = manyMessages(DOCUMENT_ITEM_LIMITS.items + 1);
    expect(() => day(messages)).toThrow(/2 documents/);
    const parts = dayParts(messages);
    expect(parts.map((part) => part.externalId)).toEqual([
      `${GROUP}:${DATE}`,
      `${GROUP}:${DATE}#part-2`,
    ]);
    expect(parts.map((part) => part.continuation)).toEqual([
      { of: `${GROUP}:${DATE}`, part: 1, parts: 2 },
      { of: `${GROUP}:${DATE}`, part: 2, parts: 2 },
    ]);
    for (const part of parts) {
      expect(documentContinuationProblem(part.externalId, part.continuation)).toBeNull();
    }
    expect(parts[0]!.title).toBe(`Northstar crew (group) — ${DATE}`);
    expect(parts[1]!.title).toBe(`Northstar crew (group) — ${DATE} (part 2)`);
    expect(parts[1]!.content).toBe(
      `# Northstar crew (group) — ${DATE} (part 2)\n\n${shown(parts[1]!, itemsOf(parts[1]!)[0]!)}`,
    );
    // Every message is an item of exactly one part, in order, with its words.
    const ids = parts.flatMap((part) => itemsOf(part).map((item) => item.id));
    expect(ids).toEqual(messages.map((message) => `${GROUP}:${message.id}`));
    const last = itemsOf(parts[1]!)[0]!;
    expect(words(parts[1]!, last)).toBe(messages[DOCUMENT_ITEM_LIMITS.items]!.text);
    // Counts and times describe the messages each part holds.
    expect(parts.map((part) => part.metadata.extra?.messageCount)).toEqual([
      DOCUMENT_ITEM_LIMITS.items,
      1,
    ]);
    expect(parts[1]!.sourceCreatedAt).toBe(last.at);
    expect(parts[0]!.sourceCreatedAt).toBe(itemsOf(parts[0]!)[0]!.at);
  });
});

describe("a day split by size", () => {
  const messages = [
    makeMsg({ id: "a", fromMe: true, text: "first ".repeat(20) }),
    makeMsg({ id: "b", timestamp: T0 + 1, text: "second ".repeat(20), quotedId: "a" }),
    makeMsg({ id: "c", timestamp: T0 + 2, text: "third ".repeat(20), quotedId: "b" }),
    makeMsg({
      id: "r",
      timestamp: T0 + 3,
      type: "reaction",
      text: "",
      reactionEmoji: "👍",
      reactionTargetId: "a",
    }),
  ];

  test("joins back to the one-document body, and a reply names the part its parent is in", () => {
    const whole = day(messages);
    const parts = dayParts(messages, {}, 200);
    expect(parts.length).toBeGreaterThan(2);
    const header = (part: DocumentInput): string => `# ${part.title}\n\n`;
    for (const part of parts) expect(part.content.startsWith(header(part))).toBe(true);
    expect(
      header(parts[0]!) + parts.map((part) => part.content.slice(header(part).length)).join("\n"),
    ).toBe(whole.content);

    const holder = new Map<string, DocumentInput>();
    for (const part of parts) for (const item of itemsOf(part)) holder.set(item.id, part);
    const b = holder.get(`${GROUP}:b`)!;
    const c = holder.get(`${GROUP}:c`)!;
    expect(holder.get(`${GROUP}:a`)).toBe(parts[0]);
    expect(b).not.toBe(parts[0]);
    expect(itemsOf(b).find((item) => item.id === `${GROUP}:b`)!.parent).toEqual({
      id: `${GROUP}:a`,
      externalId: `${GROUP}:${DATE}`,
    });
    expect(itemsOf(c).find((item) => item.id === `${GROUP}:c`)!.parent).toEqual(
      b === c ? { id: `${GROUP}:b` } : { id: `${GROUP}:b`, externalId: b.externalId },
    );
    // The reaction line is in the last part and counted by none.
    expect(parts.at(-1)!.content).toContain("👍 _(reaction)_");
    expect(parts.reduce((sum, part) => sum + Number(part.metadata.extra?.messageCount), 0)).toBe(3);
    // Every part names the day's participants.
    for (const part of parts) {
      expect(part.metadata.people?.filter((person) => person.role === "participant")).toEqual(
        whole.metadata.people?.filter((person) => person.role === "participant"),
      );
    }
  });
});

describe("a quoted message of another day", () => {
  test("whose id is past the bound is named by no item, and the day keeps its declaration", () => {
    const longId = "q".repeat(DOCUMENT_ITEM_LIMITS.idChars);
    const doc = day([makeMsg({ id: "reply", quotedId: longId, quotedText: "old" })], {
      quotedElsewhere: new Map([[longId, { date: "2024-03-01", fromMe: true }]]),
    });
    const item = only(doc);
    expect(item.parent).toBeUndefined();
    expect(item.flags).toEqual(["repliesToSelf"]);
  });
});
