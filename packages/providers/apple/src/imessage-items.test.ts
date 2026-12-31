// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The items a chat day declares: one per message, named by the chat's
 * identifier and Messages' guid, pointing at exactly the words the message's
 * author wrote. The first half renders days from parsed messages; the second
 * reads them from a `chat.db` through the source, as a sync does.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  DOCUMENT_ITEM_FLAGS,
  DOCUMENT_ITEM_LIMITS,
  ProviderId,
  SourceId,
  documentContinuationProblem,
  documentItemsProblem,
} from "@omnesis/types";
import { appleIMessageDocumentProfile } from "./document-profiles.js";
import { AppleIMessageSource } from "./imessage.js";
import { DayIndex, readDayIndex } from "./imessage-day-index.js";
import {
  MAX_DAY_PART_CHARS,
  imessageItemId,
  normalizeDayChat,
  normalizeDayChatParts,
  replyTargetGuid,
} from "./imessage-normalizer.js";
import { ChatDbFixture, imessageNs } from "./testing/imessage-chat-db.js";
import type { DocumentInput, DocumentItem, DocumentItemFlag } from "@omnesis/types";
import type { SyncCursor } from "@omnesis/source-sdk";
import type { IMessageReplyTarget } from "./imessage-normalizer.js";
import type { IMessageChatInfo, ParsedIMessage } from "./imessage-types.js";
import type { AppleProvider } from "./provider.js";

const DAY = "2024-03-08";
const MAYA = "+14155550123";
const DAVID = "+14155550124";
const SELF_EMAIL = "owner@example.com";

const oneToOne: IMessageChatInfo = {
  chatIdentifier: MAYA,
  displayName: null,
  isGroup: false,
  service: "iMessage",
};

const group: IMessageChatInfo = {
  chatIdentifier: "chat900001",
  displayName: "Trail crew",
  isGroup: true,
  service: "iMessage",
  participantHandles: [MAYA, DAVID],
};

let nextRow = 0;
function msg(overrides: Partial<ParsedIMessage> = {}): ParsedIMessage {
  nextRow += 1;
  return {
    rowId: nextRow,
    guid: `guid-${nextRow}`,
    text: "Hello",
    date: new Date(`${DAY}T10:30:00Z`),
    isFromMe: false,
    isSystemMessage: false,
    sender: MAYA,
    contactId: MAYA,
    service: "iMessage",
    attachments: [],
    ...overrides,
  };
}

function at(time: string, day = DAY): Date {
  return new Date(`${day}T${time}:00Z`);
}

function tapback(
  target: string,
  label: string,
  overrides: Partial<ParsedIMessage> = {},
  action: "add" | "remove" = "add",
): ParsedIMessage {
  return msg({
    text: "",
    date: at("23:00"),
    tapback: { type: label, targetGuid: target, action },
    ...overrides,
  });
}

function render(
  messages: ParsedIMessage[],
  chat: IMessageChatInfo = oneToOne,
  opts: {
    account?: string;
    targets?: ReadonlyMap<string, IMessageReplyTarget>;
    date?: string;
  } = {},
): DocumentInput {
  return normalizeDayChat(
    opts.date ?? DAY,
    messages,
    chat,
    ProviderId("apple:test"),
    SourceId(`apple-imessage:${opts.account ?? SELF_EMAIL}`),
    false,
    opts.targets,
  );
}

function renderParts(
  messages: ParsedIMessage[],
  chat: IMessageChatInfo = oneToOne,
  maxPartChars?: number,
): DocumentInput[] {
  return normalizeDayChatParts(
    DAY,
    messages,
    chat,
    ProviderId("apple:test"),
    SourceId(`apple-imessage:${SELF_EMAIL}`),
    false,
    undefined,
    maxPartChars,
  );
}

function itemsOf(doc: DocumentInput): DocumentItem[] {
  expect(doc.items).toBeDefined();
  expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
  return doc.items!.items;
}

function shown(doc: DocumentInput, item: DocumentItem): string {
  return doc.content.slice(item.start, item.end);
}

function words(doc: DocumentInput, item: DocumentItem): string | undefined {
  return item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd);
}

/** The parts of an item that must not move when only the body around it does. */
function stable(item: DocumentItem) {
  const { start: _s, end: _e, textStart: _ts, textEnd: _te, ...facts } = item;
  return facts;
}

describe("a chat day's body is what it was before it declared items", () => {
  test("a one-to-one day with every kind of line, byte for byte", () => {
    const first = msg({ guid: "g-1", text: "Are you free at noon?", date: at("08:05") });
    const reply = msg({
      guid: "g-2",
      text: "Yes.\nSee you at the gate.",
      date: at("08:16"),
      isFromMe: true,
      sender: "You",
      contactId: undefined,
    });
    const photo = msg({
      guid: "g-3",
      text: "",
      date: at("08:20"),
      attachments: [
        { filename: "gate.jpg", mimeType: "image/jpeg", filePath: null, totalBytes: 10 },
      ],
    });
    const voice = msg({
      guid: "g-4",
      text: "",
      date: at("08:25"),
      attachments: [
        {
          filename: "clip.caf",
          mimeType: "audio/x-caf",
          filePath: null,
          totalBytes: 10,
          transcript: "Running five minutes late",
          durationSec: 72,
        },
      ],
    });
    const system = msg({
      guid: "g-5",
      text: "Maya named the conversation",
      date: at("08:30"),
      isSystemMessage: true,
    });
    const doc = render([
      first,
      reply,
      photo,
      voice,
      system,
      tapback("g-1", "❤️", {
        isFromMe: true,
        sender: "You",
        contactId: undefined,
        tapback: { type: "❤️", targetGuid: "g-1", emoji: "❤️", action: "add" },
      }),
      tapback("g-1", "Liked", { date: at("23:01") }),
    ]);
    expect(doc.content).toBe(
      [
        `# ${MAYA} — ${DAY}`,
        "",
        `**08:05** ${MAYA}: Are you free at noon?`,
        `  → You ❤️, ${MAYA} Liked`,
        "**08:16** You: Yes.",
        "See you at the gate.",
        `**08:20** ${MAYA}: [Image: gate.jpg]`,
        `**08:25** ${MAYA}: [Audio, 1:12]: Running five minutes late`,
        "**08:30** _Maya named the conversation_",
      ].join("\n"),
    );
    const items = itemsOf(doc);
    expect(items.map((item) => item.id)).toEqual(
      ["g-1", "g-2", "g-3", "g-4", "g-5"].map((guid) => `${MAYA}:${guid}`),
    );
  });

  test("a named group keeps its header lines outside every item", () => {
    const doc = render([msg({ guid: "g-1", text: "Seven sharp.", date: at("07:00") })], group);
    expect(doc.content).toBe(
      `# Trail crew — ${DAY}\n\n**Group:** Trail crew\n\n**07:00** ${MAYA}: Seven sharp.`,
    );
    const [item] = itemsOf(doc);
    expect(shown(doc, item!)).toBe(`**07:00** ${MAYA}: Seven sharp.`);
    expect(doc.content.slice(0, item!.start)).toBe(
      `# Trail crew — ${DAY}\n\n**Group:** Trail crew\n\n`,
    );
  });

  test("a day holding only reactions renders its title and declares no item", () => {
    const doc = render([tapback("elsewhere", "Liked")]);
    expect(doc.content).toBe(`# ${MAYA} — ${DAY}\n`);
    expect(itemsOf(doc)).toEqual([]);
  });
});

describe("what an item covers", () => {
  test("a text message: the whole line is the item, the text alone its words", () => {
    const doc = render([msg({ text: "On my way", date: at("08:16") })]);
    const [item] = itemsOf(doc);
    expect(shown(doc, item!)).toBe(`**08:16** ${MAYA}: On my way`);
    expect(words(doc, item!)).toBe("On my way");
    expect(item!.at).toBe(`${DAY}T08:16:00.000Z`);
  });

  test("text spanning several lines is one run of words", () => {
    const text = "First line\n\n  indented third\ttabbed";
    const doc = render([msg({ text })]);
    const [item] = itemsOf(doc);
    expect(words(doc, item!)).toBe(text);
    expect(item!.end).toBe(doc.content.length);
  });

  test("a file beside text is part of the item and not of its words", () => {
    const doc = render([
      msg({
        text: "The form",
        attachments: [
          { filename: "form.pdf", mimeType: "application/pdf", filePath: null, totalBytes: 5 },
          { filename: "map.png", mimeType: "image/png", filePath: null, totalBytes: 5 },
        ],
      }),
    ]);
    const [item] = itemsOf(doc);
    expect(shown(doc, item!)).toBe(
      `**10:30** ${MAYA}: The form\n[PDF: form.pdf]\n[Image: map.png]`,
    );
    expect(words(doc, item!)).toBe("The form");
  });

  test("a file sent with no text is an item with no words", () => {
    const doc = render([
      msg({
        text: "",
        attachments: [{ filename: "route.gpx", mimeType: null, filePath: null, totalBytes: 5 }],
      }),
    ]);
    const [item] = itemsOf(doc);
    expect(shown(doc, item!)).toBe(`**10:30** ${MAYA}: [Attachment: route.gpx]`);
    expect(item!.textStart).toBeUndefined();
    expect(item!.textEnd).toBeUndefined();
  });

  test("a voice clip sent alone has its transcript for words, without the marker", () => {
    const doc = render([
      msg({
        text: "",
        attachments: [
          {
            filename: "clip.caf",
            mimeType: "audio/x-caf",
            filePath: null,
            totalBytes: 5,
            transcript: "Call me when you land",
          },
        ],
      }),
    ]);
    const [item] = itemsOf(doc);
    expect(shown(doc, item!)).toBe(`**10:30** ${MAYA}: [Audio]: Call me when you land`);
    expect(words(doc, item!)).toBe("Call me when you land");
    expect(item!.transcribed).toBe(true);
  });

  test("a voice clip whose text is only the attachment placeholder counts as sent alone", () => {
    const doc = render([
      msg({
        text: "\uFFFC",
        attachments: [
          {
            filename: "Audio Message.caf",
            mimeType: "audio/x-caf",
            filePath: null,
            totalBytes: 5,
            transcript: "The rehearsal moved to four",
            durationSec: 4,
          },
        ],
      }),
    ]);
    const [item] = itemsOf(doc);
    expect(shown(doc, item!)).toBe(`**10:30** ${MAYA}: [Audio, 0:04]: The rehearsal moved to four`);
    expect(words(doc, item!)).toBe("The rehearsal moved to four");
    expect(item!.transcribed).toBe(true);
  });

  test("words typed around an attachment placeholder stay the words", () => {
    const doc = render([
      msg({
        text: "\uFFFCListen to this",
        attachments: [
          {
            filename: "clip.caf",
            mimeType: "audio/x-caf",
            filePath: null,
            totalBytes: 5,
            transcript: "The spoken part",
          },
        ],
      }),
    ]);
    const [item] = itemsOf(doc);
    expect(words(doc, item!)).toBe("\uFFFCListen to this");
    expect(item!.transcribed).toBeUndefined();
  });

  test("of two voice clips sent alone, the first transcript is the words", () => {
    const clip = (transcript: string) => ({
      filename: "clip.caf",
      mimeType: "audio/x-caf",
      filePath: null,
      totalBytes: 5,
      transcript,
      durationSec: 5,
    });
    const doc = render([msg({ text: "", attachments: [clip("First part"), clip("Second part")] })]);
    const [item] = itemsOf(doc);
    expect(shown(doc, item!)).toBe(
      `**10:30** ${MAYA}: [Audio, 0:05]: First part\n[Audio, 0:05]: Second part`,
    );
    expect(words(doc, item!)).toBe("First part");
  });

  test("a voice clip beside written text leaves the text as the words", () => {
    const doc = render([
      msg({
        text: "Listen to this",
        attachments: [
          {
            filename: "clip.caf",
            mimeType: "audio/x-caf",
            filePath: null,
            totalBytes: 5,
            transcript: "The spoken part",
            durationSec: 9,
          },
        ],
      }),
    ]);
    const [item] = itemsOf(doc);
    expect(shown(doc, item!)).toBe(
      `**10:30** ${MAYA}: Listen to this\n[Audio, 0:09]: The spoken part`,
    );
    expect(words(doc, item!)).toBe("Listen to this");
    expect(item!.transcribed).toBeUndefined();
  });

  test("a clip awaiting its transcript, and a silent one, have no words", () => {
    const doc = render([
      msg({
        guid: "g-wait",
        text: "",
        date: at("09:00"),
        attachments: [
          {
            filename: "clip.caf",
            mimeType: "audio/x-caf",
            filePath: null,
            totalBytes: 5,
            transcription: "awaiting",
          },
        ],
      }),
      msg({
        guid: "g-silent",
        text: "",
        date: at("09:01"),
        attachments: [
          {
            filename: "hum.caf",
            mimeType: "audio/x-caf",
            filePath: null,
            totalBytes: 5,
            transcript: "",
            durationSec: 3,
            transcription: "no-speech",
          },
        ],
      }),
    ]);
    const items = itemsOf(doc);
    expect(items).toHaveLength(2);
    for (const item of items) expect(item.textStart).toBeUndefined();
    expect(shown(doc, items[0]!)).toMatch(/^\*\*09:00\*\* .*\[Audio: clip\.caf — /);
    expect(shown(doc, items[1]!)).toMatch(/^\*\*09:01\*\* .*\[Audio, 0:03 — /);
  });

  test("a transcript arriving gives the clip words and a new fingerprint under the same id", () => {
    const clip = {
      filename: "clip.caf",
      mimeType: "audio/x-caf",
      filePath: null,
      totalBytes: 5,
    };
    const waiting = render([
      msg({ guid: "g-clip", text: "", attachments: [{ ...clip, transcription: "awaiting" }] }),
    ]);
    const heard = render([
      msg({ guid: "g-clip", text: "", attachments: [{ ...clip, transcript: "Back at six" }] }),
    ]);
    const [before] = itemsOf(waiting);
    const [after] = itemsOf(heard);
    expect(after!.id).toBe(before!.id);
    expect(after!.fingerprint).not.toBe(before!.fingerprint);
    expect(words(heard, after!)).toBe("Back at six");
  });

  test("an unsent message keeps its line and its id, with no words", () => {
    const sent = render([msg({ guid: "g-unsent", text: "Ignore that" })]);
    const unsent = render([
      msg({ guid: "g-unsent", text: "", dateRetracted: at("10:31"), dateEdited: at("10:31") }),
    ]);
    const [before] = itemsOf(sent);
    const [after] = itemsOf(unsent);
    expect(shown(unsent, after!)).toBe(`**10:30** ${MAYA}: `);
    expect(after!.textStart).toBeUndefined();
    expect(after!.id).toBe(before!.id);
    expect(after!.fingerprint).not.toBe(before!.fingerprint);
    expect(unsent.metadata.extra?.retractedMessageCount).toBe(1);
  });

  test("a system line is an item flagged system, with no author, words or parent", () => {
    const doc = render([
      msg({ guid: "g-0", text: "Plan?", date: at("09:00"), isFromMe: true, sender: "You" }),
      msg({
        guid: "g-sys",
        text: "David left the conversation",
        date: at("09:05"),
        isSystemMessage: true,
        sender: DAVID,
        contactId: DAVID,
        threadOriginatorGuid: "g-0",
        dateEdited: at("09:06"),
      }),
    ]);
    const system = itemsOf(doc)[1]!;
    expect(shown(doc, system)).toBe("**09:05** _David left the conversation_");
    expect(system.flags).toEqual(["system"]);
    expect(system.author).toBeUndefined();
    expect(system.parent).toBeUndefined();
    expect(system.textStart).toBeUndefined();
  });

  test("items follow the body's order, by time, whatever order the rows came in", () => {
    const messages = [
      msg({ guid: "g-c", text: "third", date: at("12:00") }),
      msg({ guid: "g-a", text: "first", date: at("08:00") }),
      msg({ guid: "g-b", text: "second", date: at("09:00") }),
    ];
    const doc = render(messages);
    const items = itemsOf(doc);
    expect(items.map((item) => words(doc, item))).toEqual(["first", "second", "third"]);
    for (let index = 1; index < items.length; index += 1) {
      // The newline between two messages belongs to neither.
      expect(items[index]!.start).toBe(items[index - 1]!.end + 1);
    }
  });
});

describe("tapbacks", () => {
  const target = () => msg({ guid: "g-t", text: "Dinner at eight?", date: at("18:00") });
  const next = () => msg({ guid: "g-n", text: "Booked.", date: at("18:05") });

  test("the reaction line is inside the item and outside its words", () => {
    const doc = render([target(), next(), tapback("g-t", "Loved", { sender: DAVID })]);
    const [first, second] = itemsOf(doc);
    expect(shown(doc, first!)).toBe(`**18:00** ${MAYA}: Dinner at eight?\n  → ${DAVID} Loved`);
    expect(words(doc, first!)).toBe("Dinner at eight?");
    expect(shown(doc, second!)).toBe(`**18:05** ${MAYA}: Booked.`);
  });

  test("a reaction is never an item of its own", () => {
    const doc = render([target(), tapback("g-t", "Liked", { guid: "g-reaction" })]);
    expect(itemsOf(doc).map((item) => item.id)).toEqual([`${MAYA}:g-t`]);
  });

  test("a reaction arriving later changes the body, not the item's id, time, words or fingerprint", () => {
    const before = render([target(), next()]);
    const after = render([target(), next(), tapback("g-t", "Laughed at", { sender: DAVID })]);
    expect(after.content).not.toBe(before.content);
    expect(after.contentHash).not.toBe(before.contentHash);
    const [a1, a2] = itemsOf(before);
    const [b1, b2] = itemsOf(after);
    expect(stable(b1!)).toEqual(stable(a1!));
    expect(stable(b2!)).toEqual(stable(a2!));
    expect([b1!.start, b1!.textStart, b1!.textEnd]).toEqual([
      a1!.start,
      a1!.textStart,
      a1!.textEnd,
    ]);
    expect(b1!.end).toBeGreaterThan(a1!.end);
    // The message after it moved down by the reaction line and kept its words.
    expect(b2!.start - a2!.start).toBe(`\n  → ${DAVID} Laughed at`.length);
    expect(words(after, b2!)).toBe("Booked.");
  });

  test("a reaction taken back restores the item exactly", () => {
    const plain = render([target(), next()]);
    const removed = render([
      target(),
      next(),
      tapback("g-t", "Liked", { sender: DAVID, date: at("19:00") }),
      tapback("g-t", "Liked", { sender: DAVID, date: at("19:05") }, "remove"),
    ]);
    expect(removed.content).toBe(plain.content);
    expect(removed.items).toEqual(plain.items);
  });

  test("a reaction to a message of another day leaves this day's items alone", () => {
    const doc = render([target(), tapback("not-here", "Liked")]);
    const [item] = itemsOf(doc);
    expect(shown(doc, item!)).toBe(`**18:00** ${MAYA}: Dinner at eight?`);
  });

  test("an emoji reaction from a named contact sits outside the words", () => {
    const doc = render([
      target(),
      tapback("g-t", "🎉", {
        sender: DAVID,
        senderName: "דוד לין",
        tapback: { type: "🎉", targetGuid: "g-t", emoji: "🎉", action: "add" },
      }),
    ]);
    const [item] = itemsOf(doc);
    expect(shown(doc, item!)).toBe(
      `**18:00** ${MAYA}: Dinner at eight?\n  → ${DAVID} (דוד לין) 🎉`,
    );
    expect(words(doc, item!)).toBe("Dinner at eight?");
  });
});

describe("edits", () => {
  test("an edit keeps the id and time, changes the fingerprint and sets the flag", () => {
    const original = render([msg({ guid: "g-e", text: "Meet at 5" })]);
    const edited = render([msg({ guid: "g-e", text: "Meet at 6", dateEdited: at("10:45") })]);
    const [before] = itemsOf(original);
    const [after] = itemsOf(edited);
    expect(after!.id).toBe(before!.id);
    expect(after!.at).toBe(before!.at);
    expect(after!.fingerprint).not.toBe(before!.fingerprint);
    expect(before!.flags).toBeUndefined();
    expect(after!.flags).toEqual(["edited"]);
    expect(words(edited, after!)).toBe("Meet at 6");
  });

  test("the fingerprint follows the words alone", () => {
    const one = itemsOf(render([msg({ guid: "g-x", text: "Same words" })]))[0]!;
    const renamed = itemsOf(
      render([msg({ guid: "g-x", text: "Same words", senderName: "Maya Example" })]),
    )[0]!;
    const later = itemsOf(
      render([msg({ guid: "g-x", text: "Same words", date: at("11:00") })]),
    )[0]!;
    const withFile = itemsOf(
      render([
        msg({
          guid: "g-x",
          text: "Same words",
          attachments: [
            { filename: "a.png", mimeType: "image/png", filePath: null, totalBytes: 1 },
          ],
        }),
      ]),
    )[0]!;
    const read = itemsOf(render([msg({ guid: "g-x", text: "Same words", isRead: true })]))[0]!;
    for (const other of [renamed, later, withFile, read]) {
      expect(other.fingerprint).toBe(one.fingerprint);
    }
    const changed = itemsOf(render([msg({ guid: "g-x", text: "Same words." })]))[0]!;
    expect(changed.fingerprint).not.toBe(one.fingerprint);
  });
});

describe("authors", () => {
  test("the owner's messages carry isSelf, fromSelf and the account's identifier", () => {
    const mine = msg({ isFromMe: true, sender: "You", contactId: undefined });
    const byEmail = render([mine]);
    const [item] = itemsOf(byEmail);
    expect(item!.author).toEqual({
      name: "You",
      isSelf: true,
      identifiers: [{ kind: "email", value: SELF_EMAIL }],
    });
    expect(item!.flags).toEqual(["fromSelf"]);
    const self = byEmail.metadata.people?.find((person) => person.isSelf);
    expect(self?.emails).toEqual([SELF_EMAIL]);

    const byPhone = render([mine], oneToOne, { account: "+14155550199" });
    expect(itemsOf(byPhone)[0]!.author).toEqual({
      name: "You",
      isSelf: true,
      identifiers: [{ kind: "phone", value: "+14155550199" }],
    });
    expect(byPhone.metadata.people?.find((person) => person.isSelf)?.phones).toEqual([
      "+14155550199",
    ]);

    const local = render([mine], oneToOne, { account: "local" });
    expect(itemsOf(local)[0]!.author).toEqual({ name: "You", isSelf: true });
  });

  test("another party carries the identifiers of their participant entry", () => {
    const doc = render(
      [
        msg({ guid: "g-p", sender: "+1 (415) 555-0123", contactId: "+1 (415) 555-0123" }),
        msg({
          guid: "g-m",
          sender: "Jamie.Lopez@Example.com",
          contactId: "Jamie.Lopez@Example.com",
          senderName: "Jamie Example",
        }),
      ],
      { ...group, participantHandles: ["+1 (415) 555-0123", "Jamie.Lopez@Example.com"] },
    );
    const [byPhone, byEmail] = itemsOf(doc);
    expect(byPhone!.author).toEqual({ identifiers: [{ kind: "phone", value: MAYA }] });
    expect(byEmail!.author).toEqual({
      name: "Jamie Example",
      identifiers: [{ kind: "email", value: "jamie.lopez@example.com" }],
    });
    expect(byPhone!.flags).toBeUndefined();
    const people = doc.metadata.people ?? [];
    expect(people.some((person) => person.phones?.includes(MAYA))).toBe(true);
    expect(people.some((person) => person.emails?.includes("jamie.lopez@example.com"))).toBe(true);
  });

  test("every author identifier is one the document's people carry", () => {
    const doc = render(
      [
        msg({ sender: MAYA, contactId: MAYA, senderName: "Maya Example" }),
        msg({ sender: DAVID, contactId: DAVID, date: at("10:31") }),
        msg({ isFromMe: true, sender: "You", contactId: undefined, date: at("10:32") }),
      ],
      group,
    );
    const known = new Set(
      (doc.metadata.people ?? []).flatMap((person) => [
        ...(person.emails ?? []),
        ...(person.phones ?? []),
      ]),
    );
    for (const item of itemsOf(doc)) {
      expect(item.author?.identifiers?.length).toBeGreaterThan(0);
      for (const identifier of item.author?.identifiers ?? []) {
        expect(known.has(identifier.value)).toBe(true);
      }
    }
  });

  test("a sender known only by a word is named by it; an unknown one has no author", () => {
    const doc = render([
      msg({ guid: "g-short", sender: "Parcelbox", contactId: "Parcelbox" }),
      msg({ guid: "g-none", sender: "Unknown", contactId: undefined, date: at("10:31") }),
    ]);
    const [named, unknown] = itemsOf(doc);
    expect(named!.author).toEqual({ name: "Parcelbox" });
    expect(unknown!.author).toBeUndefined();
    expect(words(doc, unknown!)).toBe("Hello");
  });

  test("a phone-shaped or address-shaped contact name is never an author's name", () => {
    const doc = render([
      msg({ guid: "g-1", senderName: "+1 415 555 0123" }),
      msg({ guid: "g-2", senderName: "maya@example.com", date: at("10:31") }),
      msg({
        guid: "g-3",
        senderName: "x".repeat(DOCUMENT_ITEM_LIMITS.nameChars + 1),
        date: at("10:32"),
      }),
    ]);
    for (const item of itemsOf(doc)) {
      expect(item.author).toEqual({ identifiers: [{ kind: "phone", value: MAYA }] });
    }
  });

  test("renaming a contact moves offsets and the author's name, and nothing else", () => {
    const day = (name?: string) =>
      render([
        msg({ guid: "g-1", text: "First", date: at("09:00"), senderName: name }),
        msg({ guid: "g-2", text: "Mine", date: at("09:01"), isFromMe: true, sender: "You" }),
        msg({ guid: "g-3", text: "Third", date: at("09:02"), senderName: name }),
      ]);
    const bare = day();
    const named = day("Maya Example");
    const renamed = day("Maya E.");
    const [b1, b2, b3] = itemsOf(bare);
    const [n1, n2, n3] = itemsOf(named);
    const [r1, , r3] = itemsOf(renamed);
    const shift = " (Maya Example)".length;
    for (const [before, after] of [
      [b1, n1],
      [b3, n3],
    ] as const) {
      const { author: beforeAuthor, ...beforeFacts } = stable(before!);
      const { author: afterAuthor, ...afterFacts } = stable(after!);
      expect(afterFacts).toEqual(beforeFacts);
      expect(afterAuthor).toEqual({ ...beforeAuthor, name: "Maya Example" });
    }
    expect(stable(n2!)).toEqual(stable(b2!));
    expect(n1!.textStart! - b1!.textStart!).toBe(shift);
    expect(n2!.start - b2!.start).toBe(shift);
    expect(n3!.textStart! - b3!.textStart!).toBe(2 * shift);
    expect(words(named, n3!)).toBe("Third");
    expect(r1!.author?.name).toBe("Maya E.");
    expect(r3!.fingerprint).toBe(b3!.fingerprint);
    expect(named.content).toContain(`${MAYA} (Maya Example): First`);
  });
});

describe("replies", () => {
  const question = (overrides: Partial<ParsedIMessage> = {}) =>
    msg({
      guid: "g-q",
      text: "Can you bring the tent?",
      date: at("09:00"),
      isFromMe: true,
      sender: "You",
      contactId: undefined,
      ...overrides,
    });

  test("an inline reply names its target on the same day without a document id", () => {
    const doc = render([
      question(),
      msg({ guid: "g-a", text: "Yes", date: at("09:05"), threadOriginatorGuid: "g-q" }),
    ]);
    const [, answer] = itemsOf(doc);
    expect(answer!.parent).toEqual({ id: `${MAYA}:g-q` });
    expect(answer!.flags).toEqual(["repliesToSelf"]);
  });

  test("a reply to someone else's message has a parent and no repliesToSelf", () => {
    const doc = render([
      msg({ guid: "g-q", text: "Who drives?", date: at("09:00") }),
      msg({
        guid: "g-a",
        text: "I do",
        date: at("09:05"),
        isFromMe: true,
        sender: "You",
        contactId: undefined,
        threadOriginatorGuid: "g-q",
        dateEdited: at("09:06"),
      }),
    ]);
    const [, answer] = itemsOf(doc);
    expect(answer!.parent).toEqual({ id: `${MAYA}:g-q` });
    expect(answer!.flags).toEqual(["fromSelf", "edited"]);
  });

  test("a reply written before its target in the day still names it", () => {
    const doc = render([
      msg({ guid: "g-a", text: "Yes", date: at("08:59"), threadOriginatorGuid: "g-q" }),
      question(),
    ]);
    const [answer] = itemsOf(doc);
    expect(words(doc, answer!)).toBe("Yes");
    expect(answer!.parent).toEqual({ id: `${MAYA}:g-q` });
  });

  test("a reply to a message of an earlier day names that day's document", () => {
    const targets = new Map<string, IMessageReplyTarget>([
      ["g-q", { date: at("23:59", "2024-03-06"), isFromMe: true }],
      ["g-theirs", { date: at("00:00", "2024-03-07"), isFromMe: false }],
    ]);
    const doc = render(
      [
        msg({ guid: "g-a", text: "Yes", date: at("09:05"), threadOriginatorGuid: "g-q" }),
        msg({ guid: "g-b", text: "Also", date: at("09:06"), threadOriginatorGuid: "g-theirs" }),
      ],
      group,
      { targets },
    );
    const [toOwner, toOther] = itemsOf(doc);
    expect(toOwner!.parent).toEqual({
      id: "chat900001:g-q",
      externalId: "chat900001:2024-03-06",
    });
    expect(toOwner!.flags).toEqual(["repliesToSelf"]);
    expect(toOther!.parent).toEqual({
      id: "chat900001:g-theirs",
      externalId: "chat900001:2024-03-07",
    });
    expect(toOther!.flags).toBeUndefined();
    // The reply is filed under the day it was written.
    expect(doc.externalId).toBe(`chat900001:${DAY}`);
  });

  test("a reply whose target is not known has no parent", () => {
    const doc = render(
      [msg({ guid: "g-a", text: "Yes", threadOriginatorGuid: "g-gone" })],
      oneToOne,
      { targets: new Map() },
    );
    const [answer] = itemsOf(doc);
    expect(answer!.parent).toBeUndefined();
    expect(answer!.flags).toBeUndefined();
    expect(
      itemsOf(render([msg({ guid: "g-a", threadOriginatorGuid: "g-gone" })]))[0]!.parent,
    ).toBeUndefined();
  });

  test("a target dated this day that the day does not render is not a parent", () => {
    const doc = render(
      [msg({ guid: "g-a", text: "Yes", threadOriginatorGuid: "g-hidden" })],
      oneToOne,
      { targets: new Map([["g-hidden", { date: at("01:00"), isFromMe: true }]]) },
    );
    expect(itemsOf(doc)[0]!.parent).toBeUndefined();
  });

  test("a message naming itself as its thread's start has no parent", () => {
    const doc = render([msg({ guid: "g-root", threadOriginatorGuid: "g-root" })]);
    expect(itemsOf(doc)[0]!.parent).toBeUndefined();
  });

  test("reply_to_guid alone, which Messages sets on ordinary messages, is no parent", () => {
    const follow = msg({ guid: "g-b", date: at("09:05"), replyToGuid: "g-q" });
    expect(replyTargetGuid(follow)).toBeUndefined();
    const doc = render([question(), follow]);
    const [, second] = itemsOf(doc);
    expect(second!.parent).toBeUndefined();
    expect(second!.flags).toBeUndefined();
  });

  test("the thread's start wins over reply_to_guid when both are set", () => {
    const doc = render([
      question(),
      msg({ guid: "g-mid", text: "Maybe", date: at("09:02") }),
      msg({
        guid: "g-a",
        text: "Yes",
        date: at("09:05"),
        replyToGuid: "g-mid",
        threadOriginatorGuid: "g-q",
      }),
    ]);
    expect(itemsOf(doc)[2]!.parent).toEqual({ id: `${MAYA}:g-q` });
  });

  test("a parent id past the id limit is left out", () => {
    const long = "g".repeat(DOCUMENT_ITEM_LIMITS.idChars);
    const doc = render([msg({ guid: "g-a", threadOriginatorGuid: long })], oneToOne, {
      targets: new Map([[long, { date: at("09:00", "2024-03-01"), isFromMe: true }]]),
    });
    expect(itemsOf(doc)[0]!.parent).toBeUndefined();
  });
});

describe("ids", () => {
  test("an id is the chat's identifier and the guid, never a row number", () => {
    expect(imessageItemId("chat900001", "A1B2")).toBe("chat900001:A1B2");
    const one = render([msg({ rowId: 7, guid: "A1B2" })]);
    const other = render([msg({ rowId: 90_000, guid: "A1B2" })]);
    expect(itemsOf(one)[0]!.id).toBe(`${MAYA}:A1B2`);
    expect(other.items).toEqual(one.items);
    expect(other.content).toBe(one.content);
  });

  test("the same messages under other row numbers and in another order declare the same items", () => {
    const build = (rowBase: number, reverse: boolean) => {
      const messages = [
        msg({ rowId: rowBase + 1, guid: "g-1", text: "One", date: at("08:00") }),
        msg({
          rowId: rowBase + 5,
          guid: "g-2",
          text: "Two",
          date: at("08:01"),
          isFromMe: true,
          sender: "You",
          contactId: undefined,
          threadOriginatorGuid: "g-1",
        }),
        msg({
          rowId: rowBase + 3,
          guid: "g-3",
          text: "Three",
          date: at("08:02"),
          sender: DAVID,
          contactId: DAVID,
        }),
        tapback("g-1", "Liked", { rowId: rowBase + 9, sender: DAVID, date: at("08:03") }),
        tapback("g-1", "Loved", { rowId: rowBase + 2, date: at("08:04") }),
      ];
      return render(reverse ? messages.reverse() : messages, group);
    };
    const first = build(0, false);
    const second = build(40_000, true);
    expect(second.content).toBe(first.content);
    expect(second.items).toEqual(first.items);
    expect(second.contentHash).toBe(first.contentHash);
    itemsOf(first);
  });

  test("one guid in two conversations is two items with different ids", () => {
    const shared = () => msg({ guid: "g-shared", text: "Sent to both" });
    const here = itemsOf(render([shared()], oneToOne))[0]!;
    const there = itemsOf(render([shared()], group))[0]!;
    expect(here.id).not.toBe(there.id);
    expect(here.fingerprint).toBe(there.fingerprint);
  });

  test("a guid seen twice in a day is declared once and rendered twice", () => {
    const doc = render([
      msg({ guid: "g-dup", text: "first copy", date: at("08:00") }),
      msg({ guid: "g-dup", text: "second copy", date: at("08:01") }),
      msg({ guid: "g-after", text: "after", date: at("08:02") }),
    ]);
    const items = itemsOf(doc);
    expect(items.map((item) => words(doc, item))).toEqual(["first copy", "after"]);
    expect(doc.content).toContain("second copy");
  });

  test("a message without a guid, or with one past the id limit, is rendered undeclared", () => {
    const doc = render([
      msg({ guid: "", text: "no guid", date: at("08:00") }),
      msg({ guid: "g".repeat(DOCUMENT_ITEM_LIMITS.idChars), text: "long guid", date: at("08:01") }),
      msg({ guid: "g-ok", text: "fine", date: at("08:02") }),
    ]);
    const items = itemsOf(doc);
    expect(items.map((item) => item.id)).toEqual([`${MAYA}:g-ok`]);
    expect(doc.content).toContain("no guid");
    expect(doc.content).toContain("long guid");
    expect(words(doc, items[0]!)).toBe("fine");
  });

  test("a day past the item limit is written as two documents that declare every message", () => {
    const messages = Array.from({ length: DOCUMENT_ITEM_LIMITS.items + 1 }, (_, index) =>
      msg({
        guid: `g-${index}`,
        text: `m${index}`,
        date: new Date(Date.UTC(2024, 2, 8, 0, 0, index)),
      }),
    );
    const parts = renderParts(messages);
    expect(parts.map((part) => part.externalId)).toEqual([
      `${MAYA}:${DAY}`,
      `${MAYA}:${DAY}#part-2`,
    ]);
    expect(parts.map((part) => part.title)).toEqual([
      `${MAYA} — ${DAY}`,
      `${MAYA} — ${DAY} (part 2)`,
    ]);
    for (const [index, part] of parts.entries()) {
      expect(part.continuation).toEqual({ of: `${MAYA}:${DAY}`, part: index + 1, parts: 2 });
      expect(documentContinuationProblem(part.externalId, part.continuation)).toBeNull();
      expect(documentItemsProblem(part.content, part.items)).toBeNull();
    }
    expect(parts.flatMap((part) => itemsOf(part).map((item) => item.id))).toEqual(
      messages.map((message) => `${MAYA}:${message.guid}`),
    );
    expect(parts.map((part) => part.metadata.extra?.messageCount)).toEqual([
      DOCUMENT_ITEM_LIMITS.items,
      1,
    ]);
    expect(parts[1]!.content).toBe(
      `# ${MAYA} — ${DAY} (part 2)\n\n**05:33** ${MAYA}: m${DOCUMENT_ITEM_LIMITS.items}`,
    );
    expect(parts.map((part) => part.sourceUpdatedAt)).toEqual([
      "2024-03-08T05:33:19.000Z",
      "2024-03-08T05:33:20.000Z",
    ]);

    const atLimit = renderParts(messages.slice(1));
    expect(atLimit).toHaveLength(1);
    expect(itemsOf(atLimit[0]!)).toHaveLength(DOCUMENT_ITEM_LIMITS.items);
    expect(() => render(messages)).toThrow("renders as 2 documents, not one");
  });
});

describe("a day split by size", () => {
  const messages = [
    msg({ guid: "a", isFromMe: true, sender: "You", text: "first ".repeat(20), date: at("08:00") }),
    msg({
      guid: "b",
      text: "second ".repeat(20),
      date: at("08:01"),
      threadOriginatorGuid: "a",
    }),
    msg({ guid: "c", text: "third ".repeat(20), date: at("08:02"), threadOriginatorGuid: "b" }),
    tapback("a", "Loved", { date: at("08:03") }),
  ];

  test("an ordinary day is far below the size that splits one", () => {
    expect(MAX_DAY_PART_CHARS).toBeGreaterThanOrEqual(1_000_000);
    expect(renderParts(messages)).toHaveLength(1);
  });

  test("joins back to the one-document body, and a reply names the part its parent is in", () => {
    const whole = render(messages, group);
    const parts = renderParts(messages, group, 200);
    expect(parts.length).toBeGreaterThan(2);
    const header = (part: DocumentInput): string => `# ${part.title}\n\n**Group:** Trail crew\n\n`;
    for (const part of parts) {
      expect(part.content.startsWith(header(part))).toBe(true);
      expect(documentContinuationProblem(part.externalId, part.continuation)).toBeNull();
      expect(documentItemsProblem(part.content, part.items)).toBeNull();
    }
    expect(
      header(parts[0]!) + parts.map((part) => part.content.slice(header(part).length)).join("\n"),
    ).toBe(whole.content);

    const holder = new Map<string, DocumentInput>();
    for (const part of parts) for (const item of itemsOf(part)) holder.set(item.id, part);
    const chat = group.chatIdentifier;
    const b = holder.get(`${chat}:b`)!;
    const c = holder.get(`${chat}:c`)!;
    expect(holder.get(`${chat}:a`)).toBe(parts[0]);
    expect(b).not.toBe(parts[0]);
    const bItem = itemsOf(b).find((item) => item.id === `${chat}:b`)!;
    expect(bItem.parent).toEqual({ id: `${chat}:a`, externalId: `${chat}:${DAY}` });
    expect(bItem.flags).toContain("repliesToSelf");
    expect(itemsOf(c).find((item) => item.id === `${chat}:c`)!.parent).toEqual(
      b === c ? { id: `${chat}:b` } : { id: `${chat}:b`, externalId: b.externalId },
    );
    // The reaction stays inside the item of the message it is on.
    const a = itemsOf(parts[0]!)[0]!;
    expect(shown(parts[0]!, a)).toContain("Loved");
    expect(parts.reduce((sum, part) => sum + Number(part.metadata.extra?.messageCount), 0)).toBe(3);
    for (const part of parts) {
      expect(part.metadata.people).toEqual(whole.metadata.people);
      expect(part.metadata.extra?.participants).toEqual(whole.metadata.extra?.participants);
    }
  });
});

describe("how many documents a day takes, in the cursor", () => {
  const key = `${MAYA}:${DAY}`;

  test("a day written as several is remembered across a cursor, and one written as one is not", () => {
    const index = new DayIndex();
    index.set(key, "0123456789abcdef");
    expect(index.partsOf(key)).toBe(1);
    expect(index.encode().parts).toBeUndefined();
    index.setParts(key, 3);
    const stored = readDayIndex(JSON.parse(JSON.stringify(index.encode())));
    expect(stored.parts).toEqual({ [key]: 3 });
    const read = DayIndex.decode(stored);
    expect(read.partsOf(key)).toBe(3);
    read.setParts(key, 1);
    expect(read.encode().parts).toBeUndefined();
  });

  test("forgetting a day forgets its parts", () => {
    const index = new DayIndex();
    index.set(key, "0123456789abcdef");
    index.setParts(key, 2);
    index.delete(key);
    expect(index.partsOf(key)).toBe(1);
    expect(index.encode().parts).toBeUndefined();
  });

  test("a cursor whose part counts are not counts keeps its days and reads every day as one document", () => {
    const index = new DayIndex();
    index.set(key, "0123456789abcdef");
    for (const parts of [{ [key]: "2" }, { [key]: 1.5 }, { [key]: 0 }, "x"]) {
      const stored = readDayIndex({ ...index.encode(), parts });
      expect(stored.days).toBeDefined();
      expect(stored.parts).toBeUndefined();
      expect(DayIndex.decode(stored).partsOf(key)).toBe(1);
    }
  });
});

describe("text in every script", () => {
  const texts = [
    "👍",
    "family 👨‍👩‍👧‍👦 and flag 🇯🇵 and tone 👋🏽",
    "明日の朝７時に駅で会いましょう。",
    "내일 봐요 🙂",
    "نلتقي غدًا عند البوابة الشمالية",
    "שלום, נתראה מחר ב-7",
    "mixed ‏עברית‏ and English (RTL marks)",
    "𝒻𝒶𝓃𝒸𝓎 𝓉𝑒𝓍𝓉 with astral letters",
    "é combining and ￼ placeholder",
    "**bold** _not a system line_ → not a tapback",
    "  leading and trailing spaces  ",
  ];

  test.each(texts)("the words of %j are found exactly", (text) => {
    const doc = render([
      msg({ guid: "g-before", text: "before 🙂", date: at("08:00") }),
      msg({ guid: "g-it", text, date: at("08:01") }),
      msg({ guid: "g-after", text: "after", date: at("08:02") }),
    ]);
    const [, item, after] = itemsOf(doc);
    expect(words(doc, item!)).toBe(text);
    expect(words(doc, after!)).toBe("after");
  });

  test("names, group titles and reactions in other scripts shift offsets without breaking them", () => {
    const chat: IMessageChatInfo = {
      ...group,
      displayName: "家族 👨‍👩‍👧 مجموعة",
      handleNames: { [MAYA]: "真矢 リーブス", [DAVID]: "דוד לין 🎸" },
    };
    const doc = render(
      [
        msg({ guid: "g-1", text: "おはよう 🌅", date: at("07:00"), senderName: "真矢 リーブス" }),
        msg({
          guid: "g-2",
          text: "בוקר טוב",
          date: at("07:01"),
          sender: DAVID,
          contactId: DAVID,
          senderName: "דוד לין 🎸",
        }),
        tapback("g-1", "😂", {
          sender: DAVID,
          senderName: "דוד לין 🎸",
          tapback: { type: "😂", targetGuid: "g-1", emoji: "😂", action: "add" },
        }),
      ],
      chat,
    );
    const [first, second] = itemsOf(doc);
    expect(words(doc, first!)).toBe("おはよう 🌅");
    expect(words(doc, second!)).toBe("בוקר טוב");
    expect(first!.author?.name).toBe("真矢 リーブス");
    expect(second!.author?.name).toBe("דוד לין 🎸");
    expect(shown(doc, first!).endsWith(`→ ${DAVID} (דוד לין 🎸) 😂`)).toBe(true);
  });
});

describe("the profile says what the items carry", () => {
  test("every flag an item can carry is declared, and no other", () => {
    const targets = new Map([["g-old", { date: at("09:00", "2024-03-01"), isFromMe: true }]]);
    const doc = render(
      [
        msg({
          guid: "g-1",
          isFromMe: true,
          sender: "You",
          contactId: undefined,
          dateEdited: at("10:31"),
        }),
        msg({ guid: "g-2", date: at("10:32"), threadOriginatorGuid: "g-old" }),
        msg({ guid: "g-3", date: at("10:33"), isSystemMessage: true }),
      ],
      oneToOne,
      { targets },
    );
    const used = new Set<DocumentItemFlag>(itemsOf(doc).flatMap((item) => item.flags ?? []));
    const declared = appleIMessageDocumentProfile.items;
    expect(declared).toEqual({
      noun: "message",
      authored: true,
      threaded: true,
      flags: ["fromSelf", "repliesToSelf", "edited", "system"],
    });
    expect(new Set(declared?.flags)).toEqual(used);
    for (const flag of declared?.flags ?? []) expect(DOCUMENT_ITEM_FLAGS).toContain(flag);
  });
});

describe("items read from chat.db", () => {
  let tmpDir: string;
  let fx: ChatDbFixture;
  let provider: AppleProvider | undefined;
  const sources = new Set<AppleIMessageSource>();
  const extraFixtures: Array<{ fx: ChatDbFixture; dir: string; provider?: AppleProvider }> = [];

  const D1 = "2026-03-02";
  const D2 = "2026-03-03";
  const D3 = "2026-03-04";
  const ns = (day: string, time: string) => imessageNs(new Date(`${day}T${time}:00Z`));

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "imessage-items-"));
    fx = new ChatDbFixture(tmpDir);
  });

  afterEach(async () => {
    for (const source of sources) source.dispose();
    sources.clear();
    fx.close();
    await provider?.disconnect();
    provider = undefined;
    for (const extra of extraFixtures.splice(0)) {
      extra.fx.close();
      await extra.provider?.disconnect();
      rmSync(extra.dir, { recursive: true, force: true });
    }
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function newSource(from: AppleProvider, cutoff?: string): AppleIMessageSource {
    const source = new AppleIMessageSource(from, {
      sourceId: "apple-imessage:test@example.com",
      providerId: "apple:test@example.com",
      dataCutoff: cutoff,
    });
    sources.add(source);
    return source;
  }

  /** Syncs until a run writes nothing, keeping the newest version of each document. */
  async function settle(
    source: AppleIMessageSource,
    cursor: SyncCursor | null,
    held = new Map<string, DocumentInput>(),
  ): Promise<{ cursor: SyncCursor; docs: Map<string, DocumentInput>; written: string[] }> {
    let current = cursor;
    const written: string[] = [];
    for (let call = 0; call < 20; call += 1) {
      const result = await source.sync(current);
      for (const doc of result.documents) {
        held.set(doc.externalId, doc);
        written.push(doc.externalId);
      }
      current = result.cursor;
      if (!result.hasMore && result.documents.length === 0) {
        return { cursor: result.cursor, docs: held, written };
      }
    }
    throw new Error("sync did not settle in 20 calls");
  }

  function checkEvery(docs: Map<string, DocumentInput>): DocumentItem[] {
    const all: DocumentItem[] = [];
    for (const doc of docs.values()) {
      expect(doc.items, doc.externalId).toBeDefined();
      expect(documentItemsProblem(doc.content, doc.items), doc.externalId).toBeNull();
      all.push(...doc.items!.items);
    }
    expect(new Set(all.map((item) => item.id)).size).toBe(all.length);
    return all;
  }

  function itemOf(docs: Map<string, DocumentInput>, externalId: string, guid: string) {
    const doc = docs.get(externalId)!;
    expect(doc, externalId).toBeDefined();
    const chatIdentifier = externalId.slice(0, -11);
    const item = doc.items!.items.find((candidate) => candidate.id === `${chatIdentifier}:${guid}`);
    expect(item, `${externalId} ${guid}`).toBeDefined();
    return { doc, item: item! };
  }

  /** A group and a one-to-one chat over three days, as the fixture's rows. */
  function seed(target: ChatDbFixture, order: "forward" | "reversed" = "forward") {
    const groupChat = target.chat("chat900001", [MAYA, DAVID], "Trail crew");
    const direct = target.chat(MAYA, [MAYA]);
    const maya = target.handle(MAYA);
    const david = target.handle(DAVID);
    const specs = [
      {
        guid: "G-1",
        chats: [groupChat],
        date: ns(D1, "08:00"),
        handle: maya,
        text: "Who brings the stove?",
      },
      {
        guid: "G-2",
        chats: [groupChat],
        date: ns(D1, "08:02"),
        fromMe: true,
        text: "I can bring mine 🔥",
      },
      {
        guid: "G-3",
        chats: [groupChat],
        date: ns(D1, "08:03"),
        handle: maya,
        text: "ありがとう！",
      },
      { guid: "G-4", chats: [groupChat], date: ns(D1, "08:04"), handle: david, text: "נתראה בשבע" },
      {
        guid: "G-5",
        chats: [groupChat],
        date: ns(D2, "07:30"),
        handle: david,
        text: "Is the gas full?",
        replyTo: "G-2",
        previousGuid: "G-4",
      },
      {
        guid: "G-6",
        chats: [groupChat],
        date: ns(D2, "07:31"),
        fromMe: true,
        text: "Checked last night",
        replyTo: "G-5",
        previousGuid: "G-5",
      },
      {
        guid: "G-7",
        chats: [groupChat],
        date: ns(D3, "06:00"),
        handle: maya,
        text: "At the car park",
        previousGuid: "G-6",
      },
      {
        guid: "D-1",
        chats: [direct],
        date: ns(D1, "12:00"),
        handle: maya,
        text: "Lunch tomorrow?",
      },
      {
        guid: "D-2",
        chats: [direct],
        date: ns(D2, "12:00"),
        fromMe: true,
        text: "Noon works",
        replyTo: "D-1",
      },
      { guid: "D-3", chats: [direct], date: ns(D3, "12:00"), handle: maya, text: "Booked a table" },
    ];
    const rows = new Map<string, number>();
    for (const spec of order === "forward" ? specs : [...specs].reverse()) {
      rows.set(spec.guid, target.message(spec).rowId);
    }
    return { groupChat, direct, maya, david, rows };
  }

  test("every day of a group and a one-to-one chat declares sound items with unique ids", async () => {
    seed(fx);
    provider = await fx.provider();
    const { docs } = await settle(newSource(provider), null);
    expect([...docs.keys()].sort()).toEqual([
      `${MAYA}:${D1}`,
      `${MAYA}:${D2}`,
      `${MAYA}:${D3}`,
      `chat900001:${D1}`,
      `chat900001:${D2}`,
      `chat900001:${D3}`,
    ]);
    const all = checkEvery(docs);
    expect(all).toHaveLength(10);
    const { doc, item } = itemOf(docs, `chat900001:${D1}`, "G-3");
    expect(doc.content.slice(item.textStart, item.textEnd)).toBe("ありがとう！");
    expect(item.at).toBe(`${D1}T08:03:00.000Z`);
    expect(item.author).toEqual({ identifiers: [{ kind: "phone", value: MAYA }] });
    const own = itemOf(docs, `chat900001:${D1}`, "G-2").item;
    expect(own.author).toEqual({
      name: "You",
      isSelf: true,
      identifiers: [{ kind: "email", value: "test@example.com" }],
    });
    expect(own.flags).toEqual(["fromSelf"]);
  });

  test("a reply to the owner on a later day names the earlier day's document and item", async () => {
    seed(fx);
    provider = await fx.provider();
    const { docs } = await settle(newSource(provider), null);
    const reply = itemOf(docs, `chat900001:${D2}`, "G-5").item;
    expect(reply.parent).toEqual({ id: "chat900001:G-2", externalId: `chat900001:${D1}` });
    expect(reply.flags).toEqual(["repliesToSelf"]);
    // The named document holds the named item.
    itemOf(docs, `chat900001:${D1}`, "G-2");
    // A reply on the same day as its target needs no document id.
    const sameDay = itemOf(docs, `chat900001:${D2}`, "G-6").item;
    expect(sameDay.parent).toEqual({ id: "chat900001:G-5" });
    expect(sameDay.flags).toEqual(["fromSelf"]);
    // The owner answering someone else across days.
    const direct = itemOf(docs, `${MAYA}:${D2}`, "D-2").item;
    expect(direct.parent).toEqual({ id: `${MAYA}:D-1`, externalId: `${MAYA}:${D1}` });
    expect(direct.flags).toEqual(["fromSelf"]);
    // reply_to_guid alone makes no parent.
    expect(itemOf(docs, `chat900001:${D3}`, "G-7").item.parent).toBeUndefined();
  });

  test("a reply whose target is older than the cutoff, deleted or in another chat has no parent", async () => {
    const { groupChat, direct, maya, rows } = seed(fx);
    fx.message({
      guid: "G-8",
      chats: [groupChat],
      date: ns(D3, "06:05"),
      handle: maya,
      text: "Reply across chats",
      replyTo: "D-1",
    });
    fx.message({
      guid: "D-4",
      chats: [direct],
      date: ns(D3, "12:05"),
      handle: maya,
      text: "Reply to nothing",
      replyTo: "NEVER-EXISTED",
    });
    provider = await fx.provider();
    const cut = await settle(newSource(provider, `${D2}T00:00:00.000Z`), null);
    checkEvery(cut.docs);
    expect(cut.docs.has(`chat900001:${D1}`)).toBe(false);
    expect(itemOf(cut.docs, `chat900001:${D2}`, "G-5").item.parent).toBeUndefined();
    expect(itemOf(cut.docs, `chat900001:${D2}`, "G-5").item.flags).toBeUndefined();
    expect(itemOf(cut.docs, `chat900001:${D3}`, "G-8").item.parent).toBeUndefined();
    expect(itemOf(cut.docs, `${MAYA}:${D3}`, "D-4").item.parent).toBeUndefined();

    fx.deleteMessage(rows.get("D-1")!);
    const fresh = await settle(newSource(provider), null);
    expect(itemOf(fresh.docs, `${MAYA}:${D2}`, "D-2").item.parent).toBeUndefined();
  });

  test("a reply's parent follows its target: gone when the target is deleted, named when it arrives late", async () => {
    const { rows, direct } = seed(fx);
    provider = await fx.provider();
    const source = newSource(provider);
    const first = await settle(source, null);
    expect(itemOf(first.docs, `${MAYA}:${D2}`, "D-2").item.parent).toEqual({
      id: `${MAYA}:D-1`,
      externalId: `${MAYA}:${D1}`,
    });

    // The message answered is deleted: no document holds it any more.
    fx.deleteMessage(rows.get("D-1")!);
    const second = await settle(source, first.cursor, new Map(first.docs));
    expect(second.written).toContain(`${MAYA}:${D2}`);
    const orphan = itemOf(second.docs, `${MAYA}:${D2}`, "D-2").item;
    expect(orphan.parent).toBeUndefined();
    expect(orphan.flags ?? []).not.toContain("repliesToSelf");

    // It arrives again, later than its reply and from the owner this time.
    const late = fx.message({
      guid: "D-1",
      chats: [direct],
      date: ns(D1, "12:00"),
      fromMe: true,
      text: "Lunch?",
    }).rowId;
    const third = await settle(source, second.cursor, new Map(second.docs));
    const answered = itemOf(third.docs, `${MAYA}:${D2}`, "D-2").item;
    expect(answered.parent).toEqual({ id: `${MAYA}:D-1`, externalId: `${MAYA}:${D1}` });
    expect(answered.flags).toContain("repliesToSelf");

    // Moved to another day, the target is named in that day's document.
    fx.deleteMessage(late);
    fx.message({
      guid: "D-1",
      chats: [direct],
      date: ns(D3, "07:00"),
      fromMe: true,
      text: "Lunch?",
    });
    const fourth = await settle(source, third.cursor, new Map(third.docs));
    expect(itemOf(fourth.docs, `${MAYA}:${D2}`, "D-2").item.parent).toEqual({
      id: `${MAYA}:D-1`,
      externalId: `${MAYA}:${D3}`,
    });
    checkEvery(new Map([...fourth.docs].filter(([id]) => id !== `${MAYA}:${D1}`)));
  });

  test("a tapback arriving days later rewrites its target's day and leaves the item's facts alone", async () => {
    const { groupChat, david } = seed(fx);
    provider = await fx.provider();
    const source = newSource(provider);
    const first = await settle(source, null);
    const before = itemOf(first.docs, `chat900001:${D1}`, "G-2");
    const beforeNext = itemOf(first.docs, `chat900001:${D1}`, "G-3");
    const beforeBody = before.doc.content;

    fx.message({
      chats: [groupChat],
      date: ns(D3, "09:00"),
      handle: david,
      reaction: { target: "G-2", type: 2001, form: "p" },
    });
    const second = await settle(source, first.cursor, new Map(first.docs));
    expect(second.written).toEqual([`chat900001:${D1}`]);
    checkEvery(second.docs);
    const after = itemOf(second.docs, `chat900001:${D1}`, "G-2");
    const afterNext = itemOf(second.docs, `chat900001:${D1}`, "G-3");
    expect(after.doc.content).not.toBe(beforeBody);
    expect(after.doc.content).toContain(`I can bring mine 🔥\n  → ${DAVID} Liked`);
    expect(stable(after.item)).toEqual(stable(before.item));
    expect(after.doc.content.slice(after.item.textStart, after.item.textEnd)).toBe(
      "I can bring mine 🔥",
    );
    expect(after.item.end - before.item.end).toBe(`\n  → ${DAVID} Liked`.length);
    expect(stable(afterNext.item)).toEqual(stable(beforeNext.item));
    expect(afterNext.item.start).toBeGreaterThan(beforeNext.item.start);
    // The reaction row is no item anywhere.
    expect(checkEvery(second.docs)).toHaveLength(10);
  });

  test("an edit is the same item with new words, a new fingerprint and the edited flag", async () => {
    const { rows } = seed(fx);
    provider = await fx.provider();
    const source = newSource(provider);
    const first = await settle(source, null);
    const before = itemOf(first.docs, `${MAYA}:${D3}`, "D-3").item;

    fx.editMessage(rows.get("D-3")!, "Booked a table for four", ns(D3, "12:10"));
    const second = await settle(source, first.cursor, new Map(first.docs));
    expect(second.written).toEqual([`${MAYA}:${D3}`]);
    const { doc, item } = itemOf(second.docs, `${MAYA}:${D3}`, "D-3");
    expect(item.id).toBe(before.id);
    expect(item.at).toBe(before.at);
    expect(item.fingerprint).not.toBe(before.fingerprint);
    expect(item.flags).toEqual(["edited"]);
    expect(doc.content.slice(item.textStart, item.textEnd)).toBe("Booked a table for four");
    checkEvery(second.docs);
  });

  test("an unsent message stays an item, without words", async () => {
    const { rows } = seed(fx);
    provider = await fx.provider();
    const source = newSource(provider);
    const first = await settle(source, null);
    const before = itemOf(first.docs, `chat900001:${D1}`, "G-4").item;

    fx.retractMessage(rows.get("G-4")!, ns(D1, "08:06"));
    const second = await settle(source, first.cursor, new Map(first.docs));
    const { doc, item } = itemOf(second.docs, `chat900001:${D1}`, "G-4");
    expect(item.id).toBe(before.id);
    expect(item.textStart).toBeUndefined();
    expect(item.fingerprint).not.toBe(before.fingerprint);
    expect(doc.content.slice(item.start, item.end)).toBe(`**08:04** ${DAVID}: `);
    expect(doc.content).not.toContain("נתראה בשבע");
    expect(checkEvery(second.docs)).toHaveLength(10);
  });

  test("a deleted message's item is gone and its neighbours keep their ids and fingerprints", async () => {
    const { rows } = seed(fx);
    provider = await fx.provider();
    const source = newSource(provider);
    const first = await settle(source, null);
    const kept = itemOf(first.docs, `chat900001:${D1}`, "G-4").item;

    fx.deleteMessage(rows.get("G-3")!);
    const second = await settle(source, first.cursor, new Map(first.docs));
    const doc = second.docs.get(`chat900001:${D1}`)!;
    expect(doc.items!.items.map((item) => item.id)).toEqual([
      "chat900001:G-1",
      "chat900001:G-2",
      "chat900001:G-4",
    ]);
    expect(stable(itemOf(second.docs, `chat900001:${D1}`, "G-4").item)).toEqual(stable(kept));
    checkEvery(second.docs);
  });

  test("two Macs holding the same history under different row numbers declare identical items", async () => {
    seed(fx, "forward");
    provider = await fx.provider();
    const otherDir = mkdtempSync(join(tmpdir(), "imessage-items-other-"));
    const other = new ChatDbFixture(otherDir);
    const extra: (typeof extraFixtures)[number] = { fx: other, dir: otherDir };
    extraFixtures.push(extra);
    // Rows the other Mac holds and this one does not push every ROWID up.
    const filler = other.chat("+14155550188", ["+14155550188"]);
    for (let index = 0; index < 7; index += 1) {
      other.message({
        chats: [filler],
        date: ns("2025-01-01", "10:00") + index * 1e9,
        handle: other.handle("+14155550188"),
      });
    }
    seed(other, "reversed");
    extra.provider = await other.provider();

    const here = await settle(newSource(provider), null);
    const there = await settle(newSource(extra.provider), null);
    for (const [externalId, doc] of here.docs) {
      const twin = there.docs.get(externalId)!;
      expect(twin, externalId).toBeDefined();
      expect(twin.content).toBe(doc.content);
      expect(twin.items).toEqual(doc.items);
    }
    checkEvery(here.docs);
  });

  test("a message linked to two conversations is an item of each, under two ids", async () => {
    const { groupChat, direct, maya } = seed(fx);
    fx.message({
      guid: "X-1",
      chats: [groupChat, direct],
      date: ns(D3, "15:00"),
      handle: maya,
      text: "In both",
    });
    provider = await fx.provider();
    const { docs } = await settle(newSource(provider), null);
    const all = checkEvery(docs);
    expect(
      all
        .filter((item) => item.id.endsWith(":X-1"))
        .map((item) => item.id)
        .sort(),
    ).toEqual([`${MAYA}:X-1`, "chat900001:X-1"]);
  });

  test("a conversation split over two chat rows declares each message once", async () => {
    const { direct, maya } = seed(fx);
    const sms = fx.chat(MAYA, [MAYA]);
    fx.message({
      guid: "S-1",
      chats: [direct, sms],
      date: ns(D3, "16:00"),
      handle: maya,
      text: "Over both services",
    });
    fx.message({
      guid: "S-2",
      chats: [sms],
      date: ns(D3, "16:01"),
      handle: maya,
      text: "Green bubble",
    });
    provider = await fx.provider();
    const { docs } = await settle(newSource(provider), null);
    checkEvery(docs);
    expect(docs.get(`${MAYA}:${D3}`)!.items!.items.map((item) => item.id)).toEqual([
      `${MAYA}:D-3`,
      `${MAYA}:S-1`,
      `${MAYA}:S-2`,
    ]);
  });

  test("a contact gaining a name moves offsets and names the author, and nothing else changes", async () => {
    seed(fx);
    provider = await fx.provider();
    const first = await settle(newSource(provider), null);
    fx.contact(MAYA, "Maya");
    // A source started after the contact exists reads the name from the start.
    const named = await settle(newSource(provider), null);
    const before = itemOf(first.docs, `chat900001:${D1}`, "G-3");
    const after = itemOf(named.docs, `chat900001:${D1}`, "G-3");
    expect(after.doc.content).toContain(`${MAYA} (Maya Example): ありがとう！`);
    const { author: beforeAuthor, ...beforeFacts } = stable(before.item);
    const { author: afterAuthor, ...afterFacts } = stable(after.item);
    expect(afterFacts).toEqual(beforeFacts);
    expect(afterAuthor).toEqual({ ...beforeAuthor, name: "Maya Example" });
    expect(after.item.textStart! - before.item.textStart!).toBe(2 * " (Maya Example)".length);
    expect(after.doc.content.slice(after.item.textStart, after.item.textEnd)).toBe("ありがとう！");
    checkEvery(named.docs);
  });

  test("a day too long for one document is listed, shrunk and removed with every part", async () => {
    const direct = fx.chat(MAYA, [MAYA]);
    const maya = fx.handle(MAYA);
    const big = (letter: string) => letter.repeat(Math.ceil(MAX_DAY_PART_CHARS * 0.45));
    const rows = ["a", "b", "c"].map(
      (letter, index) =>
        fx.message({
          guid: `BIG-${letter}`,
          chats: [direct],
          date: ns(D1, `08:0${index}`),
          handle: maya,
          text: big(letter),
        }).rowId,
    );
    fx.message({ guid: "S-1", chats: [direct], date: ns(D2, "09:00"), handle: maya, text: "hi" });
    provider = await fx.provider();
    const source = newSource(provider);
    const base = `${MAYA}:${D1}`;

    /** Syncs until a run writes nothing; the last list of ids any run sent. */
    async function run(cursor: SyncCursor | null) {
      let current = cursor;
      let listed: string[] | undefined;
      const docs = new Map<string, DocumentInput>();
      for (let call = 0; call < 20; call += 1) {
        const result = await source.sync(current);
        for (const doc of result.documents) docs.set(doc.externalId, doc);
        expect(result.deletedExternalIds ?? []).toEqual([]);
        if (result.presentExternalIds) listed = result.presentExternalIds;
        current = JSON.parse(JSON.stringify(result.cursor)) as SyncCursor;
        if (!result.hasMore && result.documents.length === 0)
          return { cursor: current, docs, listed };
      }
      throw new Error("sync did not settle in 20 calls");
    }

    const first = await run(null);
    expect([...first.docs.keys()].sort()).toEqual([base, `${base}#part-2`, `${MAYA}:${D2}`]);
    for (const [index, id] of [base, `${base}#part-2`].entries()) {
      const part = first.docs.get(id)!;
      expect(part.continuation).toEqual({ of: base, part: index + 1, parts: 2 });
      expect(documentItemsProblem(part.content, part.items)).toBeNull();
    }
    expect(first.docs.get(base)!.items!.items.map((item) => item.id)).toEqual([
      `${MAYA}:BIG-a`,
      `${MAYA}:BIG-b`,
    ]);
    expect(first.docs.get(`${base}#part-2`)!.items!.items.map((item) => item.id)).toEqual([
      `${MAYA}:BIG-c`,
    ]);
    expect(first.listed).toEqual([base, `${base}#part-2`, `${MAYA}:${D2}`].sort());

    // An edit elsewhere lists the ids again: the long day, untouched, keeps both.
    fx.message({ guid: "S-2", chats: [direct], date: ns(D2, "09:01"), handle: maya, text: "yo" });
    const second = await run(first.cursor);
    expect([...second.docs.keys()]).toEqual([`${MAYA}:${D2}`]);
    expect(second.listed).toEqual([base, `${base}#part-2`, `${MAYA}:${D2}`].sort());

    // Shorter, the day is one document again, declared part 1 of 1, and its
    // second part is no longer listed.
    fx.deleteMessage(rows[2]!);
    const third = await run(second.cursor);
    expect([...third.docs.keys()]).toEqual([base]);
    expect(third.docs.get(base)!.continuation).toEqual({ of: base, part: 1, parts: 1 });
    expect(third.listed).toEqual([base, `${MAYA}:${D2}`].sort());

    // Long again, then emptied: the day is listed under neither id.
    const again = fx.message({
      guid: "BIG-d",
      chats: [direct],
      date: ns(D1, "08:05"),
      handle: maya,
      text: big("d"),
    }).rowId;
    const fourth = await run(third.cursor);
    expect([...fourth.docs.keys()].sort()).toEqual([base, `${base}#part-2`]);
    expect(fourth.listed).toEqual([base, `${base}#part-2`, `${MAYA}:${D2}`].sort());
    for (const row of [rows[0]!, rows[1]!, again]) fx.deleteMessage(row);
    const fifth = await run(fourth.cursor);
    expect(fifth.docs.size).toBe(0);
    expect(fifth.listed).toEqual([`${MAYA}:${D2}`]);
  });

  test("a system row and a file-only message are items without words; attachment markers stay outside", async () => {
    const { groupChat, maya } = seed(fx);
    fx.message({
      guid: "SYS-1",
      chats: [groupChat],
      date: ns(D3, "06:10"),
      handle: maya,
      text: "Maya named the conversation",
      system: true,
    });
    const photo = fx.message({
      guid: "P-1",
      chats: [groupChat],
      date: ns(D3, "06:20"),
      handle: maya,
      text: "",
    });
    fx.attach(photo.rowId, fx.attachment("view.jpg", "image/jpeg", "pixels"));
    provider = await fx.provider();
    const { docs } = await settle(newSource(provider), null);
    checkEvery(docs);
    const system = itemOf(docs, `chat900001:${D3}`, "SYS-1");
    expect(system.item.flags).toEqual(["system"]);
    expect(system.item.author).toBeUndefined();
    expect(system.item.textStart).toBeUndefined();
    const file = itemOf(docs, `chat900001:${D3}`, "P-1");
    expect(file.doc.content.slice(file.item.start, file.item.end)).toBe(
      `**06:20** ${MAYA}: [Image: view.jpg]`,
    );
    expect(file.item.textStart).toBeUndefined();
    const last = file.doc.items!.items.at(-1)!;
    expect(last.end).toBeLessThanOrEqual(file.doc.content.length);
  });
});
