// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * The items a Beeper chat day declares, and the further documents a day too
 * long for one continues in. Every document rendered here is checked against
 * the declaration's own validators.
 */

import { describe, expect, test } from "vitest";
import {
  continuationExternalId,
  documentContinuationProblem,
  documentItemsProblem,
  DOCUMENT_ITEM_LIMITS,
  itemFingerprint,
  personIdentifiers,
  ProviderId,
  SourceId,
} from "@omnesis/types";
import { beeperItemId, MAX_PART_CHARS, normalizeChat } from "./normalizer.js";
import { parseChat, parseMessage } from "./types.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";
import type { BeeperAccount, BeeperChat, BeeperMessage } from "./types.js";

const ctx = {
  providerId: ProviderId("beeper:nova-beeper.example"),
  sourceId: SourceId("beeper:nova-beeper.example"),
};

const CHAT_ID = "!li-maya:beeper.example";
const NOVA = "@linkedin_nova:beeper.example";
const MAYA = "@linkedin_maya:beeper.example";
const JAMIE = "@linkedin_jamie:beeper.example";
const BOT = "@linkedin_digest:beeper.example";

const linkedin: BeeperAccount = {
  accountID: "linkedin",
  network: "LinkedIn",
  bridge: { id: "linkedin", type: "linkedin", provider: "cloud" },
  user: { id: NOVA, fullName: "Nova", isSelf: true },
  status: "connected",
};

function chat(overrides: Record<string, unknown> = {}): BeeperChat {
  return parseChat({
    id: CHAT_ID,
    accountID: "linkedin",
    network: "LinkedIn",
    title: "Maya",
    type: "single",
    participants: {
      items: [
        { id: NOVA, fullName: "Nova", isSelf: true },
        {
          id: MAYA,
          fullName: "Maya",
          username: "@Maya-R",
          email: "Maya@Example.org",
          phoneNumber: "+1 202 555 0142",
        },
      ],
    },
    lastActivity: "2026-03-08T08:00:00.000Z",
    ...overrides,
  })!;
}

function group(overrides: Record<string, unknown> = {}): BeeperChat {
  return chat({
    title: "Launch crew",
    type: "group",
    participants: {
      items: [
        { id: NOVA, fullName: "Nova", isSelf: true },
        { id: MAYA, fullName: "Maya" },
        { id: JAMIE, fullName: "Jamie" },
        { id: BOT, fullName: "Daily Digest", isNetworkBot: true },
      ],
    },
    ...overrides,
  });
}

let seq = 0;
function message(overrides: Record<string, unknown>): BeeperMessage {
  seq += 1;
  return parseMessage({
    id: `m-${seq}`,
    chatID: CHAT_ID,
    senderID: MAYA,
    senderName: "Maya",
    sortKey: String(seq).padStart(8, "0"),
    type: "TEXT",
    ...overrides,
  })!;
}
const own = (overrides: Record<string, unknown>): BeeperMessage =>
  message({ senderID: NOVA, senderName: "Nova", isSender: true, ...overrides });

/** `HH:MM` on 2026-03-08, as a timestamp. */
const at = (time: string, day = "2026-03-08"): string => `${day}T${time}:00.000Z`;

function normalize(
  c: BeeperChat,
  messages: BeeperMessage[],
  fromDay?: string,
  account: BeeperAccount | undefined = linkedin,
): DocumentInput[] {
  const docs = normalizeChat(c, messages, { ...ctx, ...(account ? { account } : {}) }, fromDay);
  const seen = new Set<string>();
  for (const doc of docs) {
    expect(documentItemsProblem(doc.content, doc.items), doc.externalId).toBeNull();
    if (doc.continuation) {
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
    }
    for (const item of doc.items!.items) {
      expect(seen.has(item.id), `item ${item.id} is declared twice`).toBe(false);
      seen.add(item.id);
    }
  }
  return docs;
}

const itemsOf = (doc: DocumentInput): DocumentItem[] => doc.items!.items;
const shown = (doc: DocumentInput, item: DocumentItem): string =>
  doc.content.slice(item.start, item.end);
const words = (doc: DocumentInput, item: DocumentItem): string | undefined =>
  item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd);
const id = (m: BeeperMessage): string => beeperItemId(CHAT_ID, m.id);

describe("the items of a Beeper chat day", () => {
  test("a day that fits one document reads exactly as it did before items, one item a line", () => {
    const first = message({ timestamp: at("09:15"), text: "Are you free for a Q4 budget review?" });
    const second = own({ timestamp: at("09:40"), text: "Sure, Thursday works." });
    const [doc] = normalize(chat(), [first, second]);
    expect(doc!.content).toBe(
      [
        "# LinkedIn chat with Maya — 2026-03-08",
        "",
        "**09:15** Maya: Are you free for a Q4 budget review?",
        "**09:40** Nova: Sure, Thursday works.",
      ].join("\n"),
    );
    expect(doc!.title).toBe("LinkedIn chat with Maya — 2026-03-08");
    expect(doc!.externalId).toBe(`${CHAT_ID}:2026-03-08`);
    expect(doc!.continuation).toEqual({ of: `${CHAT_ID}:2026-03-08`, part: 1, parts: 1 });
    const [a, b] = itemsOf(doc!);
    expect(itemsOf(doc!)).toHaveLength(2);
    expect(shown(doc!, a!)).toBe("**09:15** Maya: Are you free for a Q4 budget review?");
    expect(words(doc!, a!)).toBe("Are you free for a Q4 budget review?");
    expect(a).toMatchObject({
      id: `${CHAT_ID}:${first.id}`,
      at: "2026-03-08T09:15:00.000Z",
      fingerprint: itemFingerprint("Are you free for a Q4 budget review?"),
    });
    expect(a!.flags).toBeUndefined();
    expect(shown(doc!, b!)).toBe("**09:40** Nova: Sure, Thursday works.");
    expect(words(doc!, b!)).toBe("Sure, Thursday works.");
    expect(b).toMatchObject({ author: { name: "Nova", isSelf: true }, flags: ["fromSelf"] });
    expect(b!.author!.identifiers).toBeUndefined();
  });

  test("an author carries the identifiers of their entry in the day's people", () => {
    const [doc] = normalize(chat(), [
      message({ timestamp: at("09:15"), text: "hello" }),
      own({ timestamp: at("09:16"), text: "hi" }),
    ]);
    const maya = (doc!.metadata.people ?? []).find((p) => p.name === "Maya")!;
    const author = itemsOf(doc!)[0]!.author!;
    expect(author.name).toBe("Maya");
    expect(author.identifiers).toEqual(personIdentifiers(maya));
    expect(author.identifiers).toEqual([
      { kind: "email", value: "maya@example.org" },
      { kind: "phone", value: "+12025550142" },
      { kind: "lid", value: `beeper:${MAYA}` },
      { kind: "lid", value: "beeper-linkedin:maya-r" },
    ]);
    // The owner is the people entry marked self: no identifier, in either place.
    const self = (doc!.metadata.people ?? []).find((p) => p.isSelf)!;
    expect(personIdentifiers(self)).toEqual([]);
    expect(itemsOf(doc!)[1]!.author).toEqual({ name: "Nova", isSelf: true });
  });

  test("the owner with no name is still the owner, and the body's stand-in is not a name", () => {
    const anonymous: BeeperAccount = { ...linkedin, user: { id: NOVA, isSelf: true } };
    const c = chat({
      participants: {
        items: [
          { id: NOVA, isSelf: true },
          { id: MAYA, fullName: "Maya" },
        ],
      },
    });
    const [doc] = normalize(c, [own({ timestamp: at("09:00"), text: "hi" })], undefined, anonymous);
    expect(doc!.content).toContain("**09:00** You: hi");
    expect(itemsOf(doc!)[0]!.author).toEqual({ isSelf: true });
    expect(itemsOf(doc!)[0]!.flags).toEqual(["fromSelf"]);
  });

  test("a sender nobody listed is identified by their Beeper id, and an unnamed one has no name", () => {
    const [doc] = normalize(group(), [
      message({
        timestamp: at("09:00"),
        text: "joining late",
        senderID: "@linkedin_guest:beeper.example",
        senderName: "David",
      }),
      message({
        timestamp: at("09:01"),
        text: "who is this",
        senderID: "@linkedin_ghost:beeper.example",
        senderName: "LinkedIn Member",
      }),
      message({ timestamp: at("09:02"), text: "no sender", senderID: null, senderName: null }),
    ]);
    const [guest, ghost, nobody] = itemsOf(doc!);
    expect(guest!.author).toEqual({
      name: "David",
      identifiers: [{ kind: "lid", value: "beeper:@linkedin_guest:beeper.example" }],
    });
    expect(shown(doc!, ghost!)).toBe("**09:01** Unknown: who is this");
    expect(ghost!.author).toEqual({
      identifiers: [{ kind: "lid", value: "beeper:@linkedin_ghost:beeper.example" }],
    });
    expect(shown(doc!, nobody!)).toBe("**09:02** Unknown: no sender");
    expect(nobody!.author).toBeUndefined();
  });

  test("a bot's message is automated and written by an agent with no identifiers", () => {
    const slack: BeeperAccount = {
      ...linkedin,
      accountID: "slack",
      network: "Slack",
      bridge: { id: "slack", type: "slackgo", provider: "cloud" },
    };
    const [doc] = normalize(group(), [
      message({
        timestamp: at("09:00"),
        text: "3 new posts",
        senderID: BOT,
        senderName: "Daily Digest",
      }),
      message({ timestamp: at("09:01"), text: "nice", senderID: JAMIE, senderName: "Jamie" }),
    ]);
    expect(itemsOf(doc!)[0]).toMatchObject({
      author: { name: "Daily Digest", kind: "agent" },
      flags: ["automated"],
    });
    expect(itemsOf(doc!)[0]!.author!.identifiers).toBeUndefined();
    expect(itemsOf(doc!)[1]!.flags).toBeUndefined();
    // Slack's own bot is one although Beeper does not mark it.
    const [slackDoc] = normalize(
      group(),
      [
        message({
          timestamp: at("09:00"),
          text: "Reminder: standup",
          senderID: "@slackgo_T1-USLACKBOT:beeper.example",
          senderName: "Slackbot",
        }),
      ],
      undefined,
      slack,
    );
    expect(itemsOf(slackDoc!)[0]).toMatchObject({
      author: { name: "Slackbot", kind: "agent" },
      flags: ["automated"],
    });
  });

  describe("what counts as the sender's words", () => {
    test("the edit and reaction markers are inside the item and outside the words", () => {
      const [doc] = normalize(chat(), [
        message({
          timestamp: at("09:00"),
          text: "See you at ten",
          editedTimestamp: at("09:05"),
          reactions: [
            { reactionKey: "👍", participantID: NOVA },
            { reactionKey: "👍", participantID: MAYA },
            { reactionKey: "❤️", participantID: NOVA },
          ],
        }),
      ]);
      const [item] = itemsOf(doc!);
      expect(shown(doc!, item!)).toBe(
        "**09:00** Maya: See you at ten _(edited)_ _(reactions: 👍×2 ❤️)_",
      );
      expect(words(doc!, item!)).toBe("See you at ten");
      expect(item!.flags).toEqual(["edited"]);
      expect(item!.fingerprint).toBe(itemFingerprint("See you at ten"));
    });

    test("an attachment's placeholder is outside the words; a caption is the words", () => {
      const [doc] = normalize(chat(), [
        message({
          timestamp: at("09:00"),
          text: "the floor plan",
          attachments: [{ type: "img", fileName: "plan.png" }],
        }),
        message({ timestamp: at("09:01"), text: "", attachments: [{ type: "img" }] }),
        message({
          timestamp: at("09:02"),
          attachments: [
            { type: "unknown", fileName: "a.pdf" },
            { type: "video", duration: 61 },
          ],
        }),
      ]);
      const [captioned, bare, two] = itemsOf(doc!);
      expect(shown(doc!, captioned!)).toBe("**09:00** Maya: the floor plan [image: plan.png]");
      expect(words(doc!, captioned!)).toBe("the floor plan");
      expect(shown(doc!, bare!)).toBe("**09:01** Maya: [image]");
      expect(words(doc!, bare!)).toBeUndefined();
      expect(bare!.fingerprint).toBe(itemFingerprint(""));
      expect(shown(doc!, two!)).toBe("**09:02** Maya: [file: a.pdf] [video 1:01]");
      expect(words(doc!, two!)).toBeUndefined();
      expect(doc!.metadata.extra).toMatchObject({ messageCount: 3, attachmentCount: 4 });
    });

    test("a voice note's transcript is its words when the message has no text", () => {
      const voice = { type: "audio", isVoiceNote: true, duration: 12 };
      const [doc] = normalize(chat(), [
        message({
          timestamp: at("09:00"),
          attachments: [
            { ...voice, transcription: { transcription: " running ten minutes late " } },
          ],
        }),
        message({
          timestamp: at("09:01"),
          text: "listen to this",
          attachments: [
            { ...voice, transcription: { transcription: "the gate code is four two" } },
          ],
        }),
        message({
          timestamp: at("09:02"),
          attachments: [
            { type: "img", fileName: "map.png" },
            { ...voice, transcription: { transcription: "second attachment speaks" } },
          ],
        }),
        message({
          timestamp: at("09:03"),
          attachments: [
            { ...voice, transcription: { transcription: "first" } },
            { ...voice, transcription: { transcription: "second" } },
          ],
        }),
        message({ timestamp: at("09:04"), attachments: [voice] }),
      ]);
      const [spoken, both, later, twice, silent] = itemsOf(doc!);
      expect(shown(doc!, spoken!)).toBe(
        "**09:00** Maya: [voice note 0:12] running ten minutes late",
      );
      expect(words(doc!, spoken!)).toBe("running ten minutes late");
      expect(spoken!.fingerprint).toBe(itemFingerprint("running ten minutes late"));

      // The mark says the item's words were spoken, so typed words never carry it.
      expect(itemsOf(doc!).map((item) => item.transcribed)).toEqual([
        true,
        undefined,
        undefined,
        true,
        undefined,
      ]);

      // With text, the text is the range; the transcript still decides the fingerprint.
      expect(shown(doc!, both!)).toBe(
        "**09:01** Maya: listen to this [voice note 0:12] the gate code is four two",
      );
      expect(words(doc!, both!)).toBe("listen to this");
      expect(both!.fingerprint).toBe(itemFingerprint("listen to this\nthe gate code is four two"));

      // A transcript that is not the first thing the message shows is no range.
      expect(shown(doc!, later!)).toBe(
        "**09:02** Maya: [image: map.png] [voice note 0:12] second attachment speaks",
      );
      expect(words(doc!, later!)).toBeUndefined();
      expect(later!.fingerprint).toBe(itemFingerprint("second attachment speaks"));

      expect(shown(doc!, twice!)).toBe(
        "**09:03** Maya: [voice note 0:12] first [voice note 0:12] second",
      );
      expect(words(doc!, twice!)).toBe("first");
      expect(twice!.fingerprint).toBe(itemFingerprint("first\nsecond"));

      expect(shown(doc!, silent!)).toBe("**09:04** Maya: [voice note 0:12]");
      expect(words(doc!, silent!)).toBeUndefined();
    });

    test("rich text is converted before it is declared, and a title leads the words", () => {
      const [doc] = normalize(chat(), [
        message({ timestamp: at("09:00"), text: "<p>Fish &amp; chips at <b>seven</b></p>" }),
        message({ timestamp: at("09:01"), text: "worth a read", fullTitle: "Tide tables 2026" }),
      ]);
      const [rich, titled] = itemsOf(doc!);
      expect(words(doc!, rich!)).toBe("Fish & chips at **seven**");
      expect(words(doc!, titled!)).toBe("Tide tables 2026\nworth a read");
    });

    test("a message that renders nothing is not an item; deleted and hidden ones neither", () => {
      const [doc] = normalize(chat(), [
        message({ timestamp: at("09:00"), text: "   " }),
        message({ timestamp: at("09:01"), text: "gone", isDeleted: true }),
        message({ timestamp: at("09:02"), text: "hidden", isHidden: true }),
        message({ timestamp: at("09:03"), text: "👍", type: "REACTION" }),
        message({ timestamp: at("09:04"), text: "kept" }),
      ]);
      expect(itemsOf(doc!).map((item) => words(doc!, item))).toEqual(["kept"]);
      expect(doc!.metadata.extra).toMatchObject({ messageCount: 1 });
    });
  });

  describe("ids and fingerprints", () => {
    test("an id is Beeper's message id under its chat, and a digest when that is too long", () => {
      expect(beeperItemId("!a:x", "m1")).toBe("!a:x:m1");
      const long = "m".repeat(DOCUMENT_ITEM_LIMITS.idChars);
      const hashed = beeperItemId("!a:x", long);
      expect(hashed).toMatch(/^sha256:[0-9a-f]{64}$/u);
      expect(beeperItemId("!a:x", long)).toBe(hashed);
      expect(beeperItemId("!b:x", long)).not.toBe(hashed);
      const [doc] = normalize(chat(), [message({ id: long, timestamp: at("09:00"), text: "x" })]);
      expect(itemsOf(doc!)[0]!.id).toBe(beeperItemId(CHAT_ID, long));
    });

    test("the same message id in two chats is two items", () => {
      const m = message({ id: "shared", timestamp: at("09:00"), text: "x" });
      const [one] = normalize(chat(), [m]);
      const [two] = normalizeChat(chat({ id: "!other:beeper.example" }), [m], ctx);
      expect(itemsOf(one!)[0]!.id).not.toBe(two!.items!.items[0]!.id);
    });

    test("a message Beeper returns twice is one item", () => {
      const m = message({ timestamp: at("09:00"), text: "once" });
      const [doc] = normalize(chat(), [m, { ...m }, m]);
      expect(itemsOf(doc!)).toHaveLength(1);
    });

    const base = (): BeeperMessage[] => [
      message({ id: "a", timestamp: at("09:00"), text: "first" }),
      own({ id: "b", timestamp: at("09:05"), text: "second" }),
    ];
    const facts = (doc: DocumentInput): Array<[string, string]> =>
      itemsOf(doc).map((item) => [item.id, item.fingerprint]);

    test("survive an earlier message arriving late, in any arrival order", () => {
      const [before] = normalize(chat(), base());
      const late = message({ id: "z", timestamp: at("08:00"), text: "earlier" });
      const [after] = normalize(chat(), [...base().reverse(), late]);
      expect(facts(after!).slice(1)).toEqual(facts(before!));
      expect(itemsOf(after!)[1]!.start - itemsOf(before!)[0]!.start).toBe(
        "**08:00** Maya: earlier\n".length,
      );
      expect(words(after!, itemsOf(after!)[2]!)).toBe("second");
    });

    test("survive a rename of the sender, the owner and the chat", () => {
      const [before] = normalize(chat(), base());
      const renamed = chat({
        title: "M. R.",
        participants: {
          items: [
            { id: NOVA, fullName: "Nova 🚀 Q.", isSelf: true },
            { id: MAYA, fullName: "Maya Reeves-Lin" },
          ],
        },
      });
      const messages = base().map((m) =>
        m.isSender ? m : { ...m, senderName: "Maya Reeves-Lin" },
      );
      const account: BeeperAccount = { ...linkedin, user: { id: NOVA, fullName: "Nova 🚀 Q." } };
      const [after] = normalize(renamed, messages, undefined, account);
      expect(after!.content).not.toBe(before!.content);
      expect(facts(after!)).toEqual(facts(before!));
      expect(itemsOf(after!).map((item) => words(after!, item))).toEqual(["first", "second"]);
      expect(itemsOf(after!)[0]!.author!.name).toBe("Maya Reeves-Lin");
      expect(itemsOf(after!)[1]!.author!.name).toBe("Nova 🚀 Q.");
    });

    test("an edit changes that message's fingerprint only; markers never do", () => {
      const [before] = normalize(chat(), base());
      const edited = base();
      edited[0] = { ...edited[0]!, text: "first, revised", edited: true };
      const [after] = normalize(chat(), edited);
      expect(itemsOf(after!)[0]!.id).toBe(itemsOf(before!)[0]!.id);
      expect(itemsOf(after!)[0]!.fingerprint).not.toBe(itemsOf(before!)[0]!.fingerprint);
      expect(facts(after!)[1]).toEqual(facts(before!)[1]);

      const marked = base();
      marked[0] = {
        ...marked[0]!,
        edited: true,
        reactions: ["🎉"],
        attachments: [{ type: "img", fileName: "x.png" }],
      };
      const [dressed] = normalize(chat(), marked);
      expect(shown(dressed!, itemsOf(dressed!)[0]!)).toBe(
        "**09:00** Maya: first [image: x.png] _(edited)_ _(reactions: 🎉)_",
      );
      expect(facts(dressed!)).toEqual(facts(before!));
    });

    test("a deleted message takes its item with it and leaves the others as they were", () => {
      const three = [...base(), message({ id: "c", timestamp: at("09:10"), text: "third" })];
      const [before] = normalize(chat(), three);
      const [after] = normalize(chat(), [three[0]!, { ...three[1]!, isDeleted: true }, three[2]!]);
      expect(facts(after!)).toEqual([facts(before!)[0], facts(before!)[2]]);
    });
  });

  describe("parents", () => {
    test("a reply names its parent by id in the same document", () => {
      const parent = own({ timestamp: at("09:00"), text: "Who has the keys?" });
      const reply = message({ timestamp: at("09:05"), text: "I do", linkedMessageID: parent.id });
      const [doc] = normalize(chat(), [parent, reply]);
      expect(itemsOf(doc!)[1]).toMatchObject({
        parent: { id: id(parent) },
        flags: ["repliesToSelf"],
      });
      expect(itemsOf(doc!)[1]!.parent!.externalId).toBeUndefined();
      // The link is a fact, not something the body shows.
      expect(shown(doc!, itemsOf(doc!)[1]!)).toBe("**09:05** Maya: I do");
    });

    test("a reply to a message of an earlier day names that day's document", () => {
      const parent = message({ timestamp: at("23:50", "2026-03-06"), text: "Lunch Friday?" });
      const reply = own({
        timestamp: at("08:00", "2026-03-08"),
        text: "Yes",
        linkedMessageID: parent.id,
      });
      const docs = normalize(chat(), [reply, parent]);
      expect(docs.map((d) => d.externalId)).toEqual([
        `${CHAT_ID}:2026-03-06`,
        `${CHAT_ID}:2026-03-08`,
      ]);
      expect(itemsOf(docs[1]!)[0]).toMatchObject({
        parent: { id: id(parent), externalId: `${CHAT_ID}:2026-03-06` },
        flags: ["fromSelf"],
      });
    });

    test("a parent on a day this call does not render is named in that day's first document", () => {
      const parent = own({ timestamp: at("10:00", "2026-03-01"), text: "Old question" });
      const reply = message({
        timestamp: at("08:00", "2026-03-08"),
        text: "Late answer",
        linkedMessageID: parent.id,
      });
      const docs = normalize(chat(), [parent, reply], "2026-03-08");
      expect(docs.map((d) => d.externalId)).toEqual([`${CHAT_ID}:2026-03-08`]);
      expect(itemsOf(docs[0]!)[0]).toMatchObject({
        parent: { id: id(parent), externalId: `${CHAT_ID}:2026-03-01` },
        flags: ["repliesToSelf"],
      });
    });

    test("no parent is named when its day cannot be told: unread, deleted, or without a line", () => {
      const deleted = message({ timestamp: at("09:00"), text: "gone", isDeleted: true });
      const empty = message({ timestamp: at("09:01"), text: "" });
      const replies = [
        message({ timestamp: at("09:10"), text: "a", linkedMessageID: "never-read" }),
        message({ timestamp: at("09:11"), text: "b", linkedMessageID: deleted.id }),
        message({ timestamp: at("09:12"), text: "c", linkedMessageID: empty.id }),
      ];
      const [doc] = normalize(chat(), [deleted, empty, ...replies]);
      expect(itemsOf(doc!)).toHaveLength(3);
      for (const item of itemsOf(doc!)) {
        expect(item.parent).toBeUndefined();
        expect(item.flags).toBeUndefined();
      }
    });

    test("a message never names itself as its parent", () => {
      const [doc] = normalize(chat(), [
        message({ id: "loop", timestamp: at("09:00"), text: "x", linkedMessageID: "loop" }),
      ]);
      expect(itemsOf(doc!)[0]!.parent).toBeUndefined();
    });

    test("replies chain to any depth, and a reply written before its parent still finds it", () => {
      const root = own({ id: "root", timestamp: at("09:00", "2026-03-06"), text: "root" });
      const middle = message({
        id: "middle",
        timestamp: at("09:00", "2026-03-07"),
        text: "middle",
        linkedMessageID: "root",
      });
      const leaf = message({
        id: "leaf",
        timestamp: at("09:00", "2026-03-08"),
        text: "leaf",
        linkedMessageID: "middle",
      });
      // A bridge can stamp a reply earlier than what it answers.
      const early = message({
        id: "early",
        timestamp: at("08:00", "2026-03-06"),
        text: "early",
        linkedMessageID: "root",
      });
      const docs = normalize(chat(), [leaf, middle, early, root]);
      const all = new Map(docs.flatMap((d) => itemsOf(d).map((item) => [item.id, item] as const)));
      expect(all.get(`${CHAT_ID}:middle`)).toMatchObject({
        parent: { id: `${CHAT_ID}:root`, externalId: `${CHAT_ID}:2026-03-06` },
        flags: ["repliesToSelf"],
      });
      expect(all.get(`${CHAT_ID}:leaf`)!.parent).toEqual({
        id: `${CHAT_ID}:middle`,
        externalId: `${CHAT_ID}:2026-03-07`,
      });
      expect(all.get(`${CHAT_ID}:leaf`)!.flags).toBeUndefined();
      expect(all.get(`${CHAT_ID}:early`)!.parent).toEqual({ id: `${CHAT_ID}:root` });
    });
  });

  describe("text that is hard to index", () => {
    const cases: Array<[string, string, string]> = [
      ["emoji with joiners and skin tones", "Maya 🧗🏽‍♀️", "on my way 👩‍👩‍👧‍👦🏳️‍🌈 👍🏿"],
      ["astral characters at both ends", "𝑀aya", "𝄞 clef and 𐍈"],
      ["CJK", "玛雅", "明天上午十点开会。場所は四階です"],
      ["right-to-left", "مايا", "نلتقي غدًا في العاشرة — שלום עולם"],
      ["markdown and line breaks", "Maya *R*", "**bold**\n> quoted\n_x_: y"],
    ];
    test.each(cases)("%s in names and text", (_label, name, text) => {
      const c = chat({
        participants: {
          items: [
            { id: NOVA, fullName: "Nova", isSelf: true },
            { id: MAYA, fullName: name },
          ],
        },
      });
      const first = message({ timestamp: at("09:00"), text, senderName: name });
      const [doc] = normalize(c, [
        first,
        own({
          timestamp: at("09:01"),
          text,
          linkedMessageID: first.id,
          editedTimestamp: at("09:02"),
          reactions: [{ reactionKey: "🧗🏽‍♀️" }],
          attachments: [{ type: "img", fileName: `${name}.png` }],
        }),
        message({
          timestamp: at("09:03"),
          senderName: name,
          attachments: [
            { type: "audio", isVoiceNote: true, transcription: { transcription: text } },
          ],
        }),
      ]);
      expect(doc!.title).toBe(`LinkedIn chat with ${name} — 2026-03-08`);
      expect(itemsOf(doc!)).toHaveLength(3);
      for (const item of itemsOf(doc!)) {
        expect(words(doc!, item)).toBe(text);
        expect(item.fingerprint).toBe(itemFingerprint(text));
      }
      expect(itemsOf(doc!)[0]!.author!.name).toBe(name);
      // Items tile the body: only the title and line breaks lie between them.
      let offset = `# ${doc!.title}\n\n`.length;
      for (const [index, item] of itemsOf(doc!).entries()) {
        expect(item.start).toBe(offset + (index > 0 ? 1 : 0));
        offset = item.end;
      }
      expect(offset).toBe(doc!.content.length);
    });

    test("a name too long to declare is left out of the author, not cut", () => {
      const name = "N".repeat(DOCUMENT_ITEM_LIMITS.nameChars + 1);
      const [doc] = normalize(chat(), [
        message({ timestamp: at("09:00"), text: "x", senderName: name }),
      ]);
      expect(itemsOf(doc!)[0]!.author!.name).toBeUndefined();
      expect(itemsOf(doc!)[0]!.author!.identifiers).toContainEqual({
        kind: "lid",
        value: `beeper:${MAYA}`,
      });
      expect(shown(doc!, itemsOf(doc!)[0]!)).toBe(`**09:00** ${name}: x`);
    });
  });
});

describe("a day too long for one document", () => {
  /** `count` messages a minute apart from 00:00, alternating sides, each `chars` long. */
  function longDay(count: number, chars: number, day = "2026-03-08"): BeeperMessage[] {
    return Array.from({ length: count }, (_, i) => {
      const time = `${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`;
      const text = `${i} 🗒️ ${"x".repeat(chars)}`.slice(0, chars);
      return i % 2 === 0
        ? message({ id: `${day}-${i}`, timestamp: at(time, day), text })
        : own({ id: `${day}-${i}`, timestamp: at(time, day), text });
    });
  }
  const BASE = `${CHAT_ID}:2026-03-08`;

  test("no message is cut, however long", () => {
    const text = `${"long ".repeat(10_000)}end`;
    const [doc] = normalize(chat(), [message({ timestamp: at("09:00"), text })]);
    expect(text.length).toBeGreaterThan(20_000);
    expect(words(doc!, itemsOf(doc!)[0]!)).toBe(text);
    expect(doc!.content.endsWith("end")).toBe(true);
    expect(doc!.content).not.toContain("…");
  });

  test("continues in further documents: every message once, whole, in order", () => {
    const messages = longDay(450, 1000);
    const docs = normalize(chat(), messages);
    expect(docs).toHaveLength(3);
    expect(docs.map((d) => d.externalId)).toEqual([BASE, `${BASE}#part-2`, `${BASE}#part-3`]);
    expect(docs.map((d) => d.externalId)).toEqual(
      [1, 2, 3].map((part) => continuationExternalId(BASE, part)),
    );
    expect(docs.map((d) => d.continuation)).toEqual([
      { of: BASE, part: 1, parts: 3 },
      { of: BASE, part: 2, parts: 3 },
      { of: BASE, part: 3, parts: 3 },
    ]);
    // The first document keeps the day's own title and header; later ones say which part they are.
    expect(docs.map((d) => d.title)).toEqual([
      "LinkedIn chat with Maya — 2026-03-08",
      "LinkedIn chat with Maya — 2026-03-08 (part 2)",
      "LinkedIn chat with Maya — 2026-03-08 (part 3)",
    ]);
    for (const doc of docs) {
      expect(doc.content.startsWith(`# ${doc.title}\n\n**`)).toBe(true);
      expect(doc.content.length).toBeLessThanOrEqual(MAX_PART_CHARS);
      expect(doc.content).not.toContain("more messages");
      // No item is cut: each is one whole line of its document.
      const lines = doc.content.split("\n").slice(2);
      expect(itemsOf(doc).map((item) => shown(doc, item))).toEqual(lines);
    }
    const all = docs.flatMap((d) => itemsOf(d).map((item) => [item.id, words(d, item)]));
    expect(all).toEqual(messages.map((m) => [id(m), m.text]));
  });

  test("each document's counts, people and times describe its own messages", () => {
    const messages = longDay(450, 1000);
    const docs = normalize(chat(), messages);
    const counts = docs.map((d) => Number(d.metadata.extra?.messageCount));
    expect(counts.reduce((sum, n) => sum + n, 0)).toBe(450);
    expect(counts.every((n) => n > 0)).toBe(true);
    let at0 = 0;
    for (const [index, doc] of docs.entries()) {
      const mine = messages.slice(at0, at0 + counts[index]!);
      at0 += mine.length;
      const own_ = mine.filter((m) => m.isSender);
      expect(itemsOf(doc)).toHaveLength(mine.length);
      expect(doc.metadata.extra).toMatchObject({
        date: "2026-03-08",
        messageCount: mine.length,
        attachmentCount: 0,
        selfMessageCount: own_.length,
        direction: "sent",
        lastMessageFromSelf: mine[mine.length - 1]!.isSender,
        lastSelfMessageAt: new Date(own_[own_.length - 1]!.time).toISOString(),
      });
      expect(doc.sourceCreatedAt).toBe(new Date(mine[0]!.time).toISOString());
      expect(doc.sourceUpdatedAt).toBe(new Date(mine[mine.length - 1]!.time).toISOString());
    }
    // In a group, a part links only who wrote in it.
    const g = group();
    const groupDay = [
      ...longDay(250, 1000).map((m) => ({
        ...m,
        isSender: false,
        senderID: MAYA,
        senderName: "Maya",
      })),
      message({
        id: "tail",
        timestamp: at("23:59"),
        text: "late",
        senderID: JAMIE,
        senderName: "Jamie",
      }),
    ];
    const parts = normalize(g, groupDay);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0]!.metadata.people!.map((p) => p.name)).toEqual(["Maya"]);
    expect(parts[parts.length - 1]!.metadata.people!.map((p) => p.name)).toEqual(["Maya", "Jamie"]);
    expect(parts[0]!.metadata.extra).toMatchObject({ direction: "received", selfMessageCount: 0 });
  });

  test("a single message longer than a document gets one to itself", () => {
    const huge = "y".repeat(MAX_PART_CHARS + 5);
    const docs = normalize(chat(), [
      message({ id: "before", timestamp: at("09:00"), text: "before" }),
      message({ id: "huge", timestamp: at("09:01"), text: huge }),
      message({ id: "after", timestamp: at("09:02"), text: "after" }),
    ]);
    expect(docs.map((d) => itemsOf(d).map((item) => item.id))).toEqual([
      [`${CHAT_ID}:before`],
      [`${CHAT_ID}:huge`],
      [`${CHAT_ID}:after`],
    ]);
    expect(words(docs[1]!, itemsOf(docs[1]!)[0]!)).toBe(huge);
  });

  test("the number of documents follows the day as it grows and shrinks", () => {
    const messages = longDay(450, 1000);
    const three = normalize(chat(), messages);
    const two = normalize(chat(), messages.slice(0, 300));
    const one = normalize(chat(), messages.slice(0, 100));
    expect([three.length, two.length, one.length]).toEqual([3, 2, 1]);
    expect(two.map((d) => d.continuation?.parts)).toEqual([2, 2]);
    // A day back under the limit is one document again, declared part 1 of 1.
    expect(one[0]!.continuation).toEqual({ of: BASE, part: 1, parts: 1 });
    expect(one[0]!.externalId).toBe(BASE);
    // Growing at the end leaves the documents before the last as they were.
    expect(two[0]!.contentHash).toBe(three[0]!.contentHash);
    expect(two[0]!.items).toEqual(three[0]!.items);
    // Ids never depend on which document a message lands in.
    const idsOf = (docs: DocumentInput[]): string[] =>
      docs.flatMap((d) => itemsOf(d).map((item) => item.id));
    expect(idsOf(two)).toEqual(idsOf(three).slice(0, 300));
    // A message arriving early in the day moves later ones across documents, not their ids.
    const early = message({ id: "early", timestamp: at("00:00"), text: "z".repeat(5000) });
    const shifted = normalize(chat(), [early, ...messages]);
    expect(new Set(idsOf(shifted))).toEqual(new Set([`${CHAT_ID}:early`, ...idsOf(three)]));
  });

  test("a parent in another document of the same day, or of another day, is named with it", () => {
    const yesterday = longDay(450, 1000, "2026-03-07");
    const today = longDay(450, 1000);
    const lastYesterday = yesterday[yesterday.length - 1]!;
    const firstToday = today[0]!;
    const replies = [
      // Same day, the parent in the first document and the reply in the last.
      message({
        id: "r1",
        timestamp: at("23:58"),
        text: "re first",
        linkedMessageID: firstToday.id,
      }),
      // Another day, the parent in that day's last document.
      message({
        id: "r2",
        timestamp: at("23:59"),
        text: "re old",
        linkedMessageID: lastYesterday.id,
      }),
      // Same document.
      message({ id: "r3", timestamp: at("23:59"), text: "re r1", linkedMessageID: "r1" }),
    ];
    const docs = normalize(chat(), [...yesterday, ...today, ...replies]);
    expect(docs).toHaveLength(6);
    const last = docs[5]!;
    const byId = new Map(itemsOf(last).map((item) => [item.id, item]));
    expect(byId.get(`${CHAT_ID}:r1`)!.parent).toEqual({ id: id(firstToday), externalId: BASE });
    expect(byId.get(`${CHAT_ID}:r2`)!.parent).toEqual({
      id: id(lastYesterday),
      externalId: `${CHAT_ID}:2026-03-07#part-3`,
    });
    expect(byId.get(`${CHAT_ID}:r2`)!.flags).toEqual(["repliesToSelf"]);
    expect(byId.get(`${CHAT_ID}:r3`)!.parent).toEqual({ id: `${CHAT_ID}:r1` });
    // When the earlier day is not rendered, its first document stands for it.
    const onlyToday = normalize(chat(), [...yesterday, ...today, ...replies], "2026-03-08");
    expect(onlyToday).toHaveLength(3);
    const again = itemsOf(onlyToday[2]!).find((item) => item.id === `${CHAT_ID}:r2`)!;
    expect(again.parent).toEqual({ id: id(lastYesterday), externalId: `${CHAT_ID}:2026-03-07` });
  });
});
