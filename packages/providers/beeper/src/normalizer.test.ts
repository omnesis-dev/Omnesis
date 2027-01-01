// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import { describe, expect, test } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { handlePlatform, networkTag, normalizeChat } from "./normalizer.js";
import { parseChat, parseMessage } from "./types.js";
import type { BeeperAccount, BeeperChat, BeeperMessage } from "./types.js";

const ctx = {
  providerId: ProviderId("beeper:nova-beeper.example"),
  sourceId: SourceId("beeper:nova-beeper.example"),
};

const linkedin: BeeperAccount = {
  accountID: "linkedin",
  network: "LinkedIn",
  bridge: { id: "linkedin", type: "linkedin", provider: "cloud" },
  user: { id: "@linkedin_nova:beeper.example", fullName: "Nova", isSelf: true },
  status: "connected",
};

function chat(overrides: Record<string, unknown> = {}): BeeperChat {
  return parseChat({
    id: "!li-maya:beeper.example",
    accountID: "linkedin",
    network: "LinkedIn",
    title: "Maya",
    type: "single",
    participants: {
      items: [
        { id: "@linkedin_nova:beeper.example", fullName: "Nova", isSelf: true },
        {
          id: "@linkedin_maya:beeper.example",
          fullName: "Maya",
          email: "Maya@Example.org",
          phoneNumber: "+1 202 555 0142",
        },
      ],
      hasMore: false,
      total: 2,
    },
    lastActivity: "2026-03-08T08:00:00.000Z",
    unreadCount: 0,
    ...overrides,
  })!;
}

let seq = 0;
function message(overrides: Record<string, unknown>): BeeperMessage {
  return parseMessage({
    id: `m-${++seq}`,
    chatID: "!li-maya:beeper.example",
    accountID: "linkedin",
    senderID: "@linkedin_maya:beeper.example",
    senderName: "Maya",
    sortKey: String(seq).padStart(6, "0"),
    type: "TEXT",
    ...overrides,
  })!;
}

describe("normalizeChat", () => {
  test("one document per UTC day, titled with the network and the other person", () => {
    const docs = normalizeChat(
      chat(),
      [
        message({ timestamp: "2026-03-07T23:50:00.000Z", text: "Late on the seventh." }),
        message({
          timestamp: "2026-03-08T00:10:00.000Z",
          text: "Early on the eighth.",
          senderID: "@linkedin_nova:beeper.example",
          isSender: true,
        }),
      ],
      { ...ctx, account: linkedin },
    );
    expect(docs.map((d) => d.externalId)).toEqual([
      "!li-maya:beeper.example:2026-03-07",
      "!li-maya:beeper.example:2026-03-08",
    ]);
    const [first, second] = docs;
    expect(first.title).toBe("LinkedIn chat with Maya — 2026-03-07");
    expect(first.content).toBe(
      "# LinkedIn chat with Maya — 2026-03-07\n\n**23:50** Maya: Late on the seventh.",
    );
    expect(second.content).toContain("**00:10** Nova: Early on the eighth.");
    expect(first.sourceCreatedAt).toBe("2026-03-07T23:50:00.000Z");
    expect(first.sourceUpdatedAt).toBe("2026-03-07T23:50:00.000Z");
    expect(first.contentHash).toMatch(/^[0-9a-f]+$/);
    expect(first.metadata.sourceUrl).toBeUndefined();
  });

  test("labels the network three ways so a search can filter to one", () => {
    const [doc] = normalizeChat(
      chat({ labels: [{ id: "l1", name: "Recruiters" }] }),
      [message({ timestamp: "2026-03-08T08:00:00.000Z", text: "Hello" })],
      { ...ctx, account: linkedin },
    );
    expect(doc.metadata.tags).toEqual(["linkedin", "Recruiters"]);
    expect(doc.metadata.extra).toMatchObject({
      network: "LinkedIn",
      bridgeType: "linkedin",
      accountId: "linkedin",
      labels: ["Recruiters"],
    });
    expect(networkTag("  Some network! ")).toBe("some-network");
    expect(networkTag(undefined)).toBeUndefined();
  });

  test("people: the owner is self, others carry a namespaced id and normalised contacts", () => {
    const [doc] = normalizeChat(
      chat(),
      [
        message({ timestamp: "2026-03-08T08:00:00.000Z", text: "Hello" }),
        message({
          timestamp: "2026-03-08T08:05:00.000Z",
          text: "Hi",
          senderID: "@linkedin_nova:beeper.example",
          isSender: true,
        }),
      ],
      { ...ctx, account: linkedin },
    );
    expect(doc.metadata.people).toEqual([
      { role: "participant", isSelf: true, name: "Nova" },
      {
        role: "participant",
        name: "Maya",
        emails: ["maya@example.org"],
        phones: ["+12025550142"],
        lids: ["beeper:@linkedin_maya:beeper.example"],
      },
    ]);
    expect(doc.metadata.extra).toMatchObject({
      chatName: "Maya",
      participants: ["Maya"],
      participantIds: ["@linkedin_maya:beeper.example"],
      isGroup: false,
      direction: "sent",
      selfMessageCount: 1,
      lastMessageFromSelf: true,
      lastSelfMessageAt: "2026-03-08T08:05:00.000Z",
    });
  });

  test("a group chat keeps its title, skips network bots, and adds unlisted senders", () => {
    const group = chat({
      id: "!wa-trail:beeper.example",
      title: "Trail crew",
      type: "group",
      network: "WhatsApp",
      participants: {
        items: [
          { id: "@whatsapp_nova:beeper.example", fullName: "Nova", isSelf: true },
          { id: "@whatsapp_jamie:beeper.example", fullName: "Jamie" },
          { id: "@whatsappbot:beeper.example", fullName: "Bridge bot", isNetworkBot: true },
        ],
        hasMore: true,
        total: 40,
      },
    });
    const [doc] = normalizeChat(
      group,
      [
        message({
          timestamp: "2026-03-08T08:00:00.000Z",
          text: "Who is in on Saturday?",
          senderID: "@whatsapp_jamie:beeper.example",
          senderName: "Jamie",
        }),
        message({
          timestamp: "2026-03-08T08:01:00.000Z",
          text: "Me.",
          senderID: "@whatsapp_david:beeper.example",
          senderName: "David",
        }),
      ],
      ctx,
    );
    expect(doc.title).toBe("WhatsApp group chat Trail crew — 2026-03-08");
    expect(doc.metadata.extra).toMatchObject({
      chatName: "Trail crew",
      isGroup: true,
      participants: ["Jamie", "David"],
      direction: "received",
    });
    // The owner wrote nothing that day, so only the two who did are linked.
    expect(doc.metadata.people?.map((p) => p.name)).toEqual(["Jamie", "David"]);
    expect(doc.metadata.people?.[1].lids).toEqual(["beeper:@whatsapp_david:beeper.example"]);
  });

  test("renders attachments, voice transcriptions, edits and reactions as text", () => {
    const [doc] = normalizeChat(
      chat(),
      [
        message({
          timestamp: "2026-03-08T08:00:00.000Z",
          text: "The plan",
          editedTimestamp: "2026-03-08T08:02:00.000Z",
          attachments: [{ type: "img", fileName: "plan.png" }],
          reactions: [
            { id: "r1", reactionKey: "👍", participantID: "a" },
            { id: "r2", reactionKey: "👍", participantID: "b" },
          ],
        }),
        message({
          timestamp: "2026-03-08T08:03:00.000Z",
          type: "VOICE",
          attachments: [
            {
              type: "audio",
              isVoiceNote: true,
              duration: 72,
              transcription: { transcription: "Call me after lunch.", engine: "local" },
            },
          ],
        }),
      ],
      ctx,
    );
    expect(doc.content).toContain(
      "**08:00** Maya: The plan [image: plan.png] _(edited)_ _(reactions: 👍×2)_",
    );
    expect(doc.content).toContain("**08:03** Maya: [voice note 1:12] Call me after lunch.");
    expect(doc.metadata.extra).toMatchObject({ messageCount: 2, attachmentCount: 2 });
  });

  test("leaves out deleted, hidden, notice and reaction messages, and duplicates", () => {
    const kept = message({ timestamp: "2026-03-08T08:00:00.000Z", text: "Kept" });
    const docs = normalizeChat(
      chat(),
      [
        kept,
        kept,
        message({ timestamp: "2026-03-08T08:01:00.000Z", text: "Gone", isDeleted: true }),
        message({ timestamp: "2026-03-08T08:02:00.000Z", text: "Hidden", isHidden: true }),
        message({ timestamp: "2026-03-08T08:03:00.000Z", text: "joined", type: "NOTICE" }),
        message({ timestamp: "2026-03-08T08:04:00.000Z", text: "👍", type: "REACTION" }),
        message({ timestamp: "2026-03-09T08:00:00.000Z", text: "Only deleted", isDeleted: true }),
      ],
      ctx,
    );
    expect(docs).toHaveLength(1);
    expect(docs[0].metadata.extra?.messageCount).toBe(1);
    expect(docs[0].content).not.toMatch(/Gone|Hidden|joined/);
  });

  test.each([
    [
      "This image can only be replayed once. Use the Instagram app to view.",
      "[photo that can only be viewed on Instagram]",
    ],
    [
      "This photo can only be viewed once. Use the Messenger app to view.",
      "[photo that can only be viewed on Messenger]",
    ],
    [
      "This video can only be viewed once. Use the Instagram app to view.",
      "[video that can only be viewed on Instagram]",
    ],
  ])("shows that something was sent to be seen once: %s", (text, line) => {
    const [doc] = normalizeChat(
      chat(),
      [message({ timestamp: "2026-03-08T08:00:00.000Z", text, type: "NOTICE" })],
      ctx,
    );
    expect(doc.content.split("\n")).toContain(`**08:00** Maya: ${line}`);
    expect(doc.content).not.toContain("Use the");
    expect(doc.metadata.extra).toMatchObject({ messageCount: 1, attachmentCount: 0 });
    // The line is not the sender's words, so the item declares none.
    expect(doc.items?.items).toHaveLength(1);
    expect(doc.items?.items[0]).not.toHaveProperty("textStart");
  });

  test("a seen-once notice that was deleted is left out, and its wording typed by a person is kept", () => {
    const text = "This image can only be viewed once. Use the Instagram app to view.";
    const [doc, ...rest] = normalizeChat(
      chat(),
      [
        message({ timestamp: "2026-03-08T08:00:00.000Z", text }),
        message({
          timestamp: "2026-03-08T08:01:00.000Z",
          text,
          type: "NOTICE",
          isDeleted: true,
        }),
      ],
      ctx,
    );
    expect(rest).toEqual([]);
    expect(doc.content).toContain(`**08:00** Maya: ${text}`);
    expect(doc.content).not.toContain("that can only be viewed on");
  });

  test("converts rich-text markup and keeps plain text as it is", () => {
    const [doc] = normalizeChat(
      chat(),
      [
        message({
          timestamp: "2026-03-08T08:00:00.000Z",
          text: "See <strong>this</strong><br>and reply",
        }),
        message({ timestamp: "2026-03-08T08:01:00.000Z", text: "2 < 3 and 5 > 4" }),
        message({ timestamp: "2026-03-08T08:02:00.000Z", text: "She said &quot;fine&quot;" }),
      ],
      ctx,
    );
    expect(doc.content).toContain('She said "fine"');
    expect(doc.content).toContain("**this**");
    expect(doc.content).not.toContain("<strong>");
    expect(doc.content).toContain("2 < 3 and 5 > 4");
  });

  test("renders only days from the given day on, and nothing when none qualify", () => {
    const messages = [
      message({ timestamp: "2026-03-06T08:00:00.000Z", text: "old" }),
      message({ timestamp: "2026-03-08T08:00:00.000Z", text: "new" }),
    ];
    expect(normalizeChat(chat(), messages, ctx, "2026-03-07").map((d) => d.externalId)).toEqual([
      "!li-maya:beeper.example:2026-03-08",
    ]);
    expect(normalizeChat(chat(), messages, ctx, "2026-03-09")).toEqual([]);
  });

  test("orders messages by time, then by sort key", () => {
    const [doc] = normalizeChat(
      chat(),
      [
        message({ timestamp: "2026-03-08T08:00:00.000Z", text: "second", sortKey: "b" }),
        message({ timestamp: "2026-03-08T08:00:00.000Z", text: "first", sortKey: "a" }),
        message({ timestamp: "2026-03-08T07:00:00.000Z", text: "zeroth", sortKey: "z" }),
      ],
      ctx,
    );
    expect(doc.content.indexOf("zeroth")).toBeLessThan(doc.content.indexOf("first"));
    expect(doc.content.indexOf("first")).toBeLessThan(doc.content.indexOf("second"));
  });
});

describe("parsing", () => {
  test("a chat or message missing what a document needs is refused, not guessed", () => {
    expect(parseChat({ accountID: "linkedin" })).toBeNull();
    expect(parseMessage({ id: "m", timestamp: "nope" })).toBeNull();
    expect(parseMessage({ timestamp: "2026-03-08T08:00:00.000Z" })).toBeNull();
  });

  test("an odd attachment or participant costs only itself", () => {
    const parsed = parseMessage({
      id: "m",
      timestamp: "2026-03-08T08:00:00.000Z",
      attachments: [{ type: "img" }, "nonsense", { fileSize: "big" }],
    })!;
    expect(parsed.attachments).toHaveLength(1);
    const parsedChat = parseChat({
      id: "c",
      accountID: "a",
      participants: { items: [{ id: "u1" }, { fullName: "no id" }] },
    })!;
    expect(parsedChat.participants.map((p) => p.id)).toEqual(["u1"]);
  });

  test("a merged chat names its member chats", () => {
    expect(
      parseChat({ id: "c", accountID: "a", merge: { chatIDs: ["x", "y"] } })!.memberChatIDs,
    ).toEqual(["x", "y"]);
    expect(parseChat({ id: "c", accountID: "a" })!.memberChatIDs).toBeUndefined();
  });
});

describe("people", () => {
  describe("who a day links to", () => {
    const members = [
      { id: "@whatsapp_nova:beeper.example", fullName: "Nova", isSelf: true },
      { id: "@whatsapp_jamie:beeper.example", fullName: "Jamie" },
      { id: "@whatsapp_david:beeper.example", fullName: "David" },
      { id: "@whatsapp_sarah:beeper.example", fullName: "Rowan" },
      { id: "@whatsapp_lin:beeper.example", fullName: "Tobin" },
    ];
    const group = chat({
      id: "!wa-club:beeper.example",
      title: "Book club",
      type: "group",
      network: "WhatsApp",
      participants: { items: members, hasMore: false, total: members.length },
    });
    const say = (who: string, name: string, timestamp: string, isSender = false): BeeperMessage =>
      message({ timestamp, text: "Hello", senderID: who, senderName: name, isSender });

    test("a group day links only the day's senders, and the owner only when they wrote", () => {
      const [first, second] = normalizeChat(
        group,
        [
          say("@whatsapp_jamie:beeper.example", "Jamie", "2026-03-08T08:00:00.000Z"),
          say("@whatsapp_nova:beeper.example", "Nova", "2026-03-08T08:05:00.000Z", true),
          say("@whatsapp_david:beeper.example", "David", "2026-03-09T09:00:00.000Z"),
        ],
        ctx,
      );
      expect(first.metadata.people?.map((p) => p.name ?? (p.isSelf ? "self" : "?"))).toEqual([
        "Nova",
        "Jamie",
      ]);
      expect(first.metadata.people?.[0].isSelf).toBe(true);
      // The silent members are named in the roster but linked to no day.
      expect(second.metadata.people?.map((p) => p.name)).toEqual(["David"]);
      expect(second.metadata.extra).toMatchObject({
        participants: ["Jamie", "David", "Rowan", "Tobin"],
      });
    });

    test("a one-to-one day links the counterpart and the owner even when only they wrote", () => {
      const [doc] = normalizeChat(
        chat(),
        [message({ timestamp: "2026-03-08T08:00:00.000Z", text: "Hi" })],
        { ...ctx, account: linkedin },
      );
      expect(doc.metadata.people?.map((p) => p.name)).toEqual(["Nova", "Maya"]);
    });
  });

  describe("people as each network describes them", () => {
    const account = (type: string, network: string, selfId: string): BeeperAccount => ({
      accountID: `${type}.example`,
      network,
      bridge: { id: type, type, provider: "cloud" },
      user: { id: selfId, fullName: "Nova", isSelf: true },
      status: "connected",
    });
    const single = (network: string, other: Record<string, unknown>, selfId: string) =>
      chat({
        id: `!${network.toLowerCase()}-chat:beeper.example`,
        network,
        title: undefined,
        participants: {
          items: [{ id: selfId, fullName: "Nova", isSelf: true }, other],
          hasMore: false,
          total: 2,
        },
      });

    test("an Instagram handle is a network-scoped identifier, and never a name", () => {
      const selfId = "@instagramgo_1001:beeper.local";
      const other = {
        id: "@instagramgo_2002:beeper.local",
        fullName: "jamie.lopez",
        username: "jamie.lopez",
      };
      const [doc] = normalizeChat(
        single("Instagram", other, selfId),
        [
          message({
            timestamp: "2026-03-08T08:00:00.000Z",
            text: "Hey",
            senderID: other.id,
            senderName: "jamie.lopez",
          }),
        ],
        { ...ctx, account: account("instagramgo", "Instagram", selfId) },
      );
      const mention = doc.metadata.people?.find((p) => !p.isSelf);
      expect(mention?.name).toBeUndefined();
      expect(mention?.lids).toEqual([
        "beeper:@instagramgo_2002:beeper.local",
        "beeper-instagram:jamie.lopez",
      ]);
    });

    test("a handle beside a real name keeps the name", () => {
      const selfId = "@twitter_1:beeper.local";
      const other = {
        id: "@twitter_77:beeper.local",
        fullName: "Maya",
        username: "@MayaR",
      };
      const [doc] = normalizeChat(
        single("Twitter", other, selfId),
        [
          message({
            timestamp: "2026-03-08T08:00:00.000Z",
            text: "Hey",
            senderID: other.id,
            senderName: "Maya",
          }),
        ],
        { ...ctx, account: account("twitter", "Twitter", selfId) },
      );
      const mention = doc.metadata.people?.find((p) => !p.isSelf);
      expect(mention?.name).toBe("Maya");
      expect(mention?.lids).toContain("beeper-twitter:mayar");
    });

    test("a placeholder name LinkedIn shows for someone outside the network is no name", () => {
      const selfId = "@linkedin_nova:beeper.example";
      for (const placeholder of ["LinkedIn Member", "LinkedIn User", "Unknown"]) {
        const other = { id: "@linkedin_x:beeper.example", fullName: placeholder };
        const [doc] = normalizeChat(
          single("LinkedIn", other, selfId),
          [
            message({
              timestamp: "2026-03-08T08:00:00.000Z",
              text: "Hello",
              senderID: other.id,
              senderName: placeholder,
            }),
          ],
          { ...ctx, account: linkedin },
        );
        expect(doc.metadata.people?.find((p) => !p.isSelf)?.name).toBeUndefined();
        expect(doc.metadata.extra).toMatchObject({ participants: [] });
      }
    });

    test("Slack's built-in bot is not a person, though its messages are kept", () => {
      const selfId = "@slackgo_T0EXAMPLE-U0NOVA:beeper.local";
      const bot = { id: "@slackgo_T0EXAMPLE-USLACKBOT:beeper.local", fullName: "Slackbot" };
      const colleague = {
        id: "@slackgo_T0EXAMPLE-U0SARAH:beeper.local",
        fullName: "Rowan",
        email: "rowan@example.com",
      };
      const slack = chat({
        id: "!slack-general:beeper.local",
        network: "Slack",
        title: "general",
        type: "group",
        participants: {
          items: [{ id: selfId, fullName: "Nova", isSelf: true }, bot, colleague],
          hasMore: false,
          total: 3,
        },
      });
      const [doc] = normalizeChat(
        slack,
        [
          message({
            timestamp: "2026-03-08T08:00:00.000Z",
            text: "Reminder: standup",
            senderID: bot.id,
            senderName: "Slackbot",
          }),
          message({
            timestamp: "2026-03-08T08:01:00.000Z",
            text: "Thanks",
            senderID: colleague.id,
            senderName: "Rowan",
          }),
        ],
        { ...ctx, account: account("slackgo", "Slack", selfId) },
      );
      expect(doc.metadata.people?.map((p) => p.name)).toEqual(["Rowan"]);
      expect(doc.metadata.people?.[0].emails).toEqual(["rowan@example.com"]);
      expect(doc.content).toContain("Slackbot: Reminder: standup");
      expect(doc.metadata.extra).toMatchObject({ participants: ["Rowan"] });
    });

    test("a WhatsApp contact carries the phone number Beeper exposes", () => {
      const selfId = "@whatsapp_lid-1:beeper.local";
      const other = {
        id: "@whatsapp_lid-2:beeper.local",
        fullName: "Tobin",
        phoneNumber: "+1 202 555 0143",
      };
      const [doc] = normalizeChat(
        single("WhatsApp", other, selfId),
        [
          message({
            timestamp: "2026-03-08T08:00:00.000Z",
            text: "On my way",
            senderID: other.id,
            senderName: "Tobin",
          }),
        ],
        { ...ctx, account: account("whatsapp", "WhatsApp", selfId) },
      );
      const mention = doc.metadata.people?.find((p) => !p.isSelf);
      expect(mention).toMatchObject({ name: "Tobin", phones: ["+12025550143"] });
    });
  });

  test("handles are filed under the network, whichever bridge carries it", () => {
    expect(handlePlatform("instagramgo")).toBe("beeper-instagram");
    expect(handlePlatform("instagram")).toBe("beeper-instagram");
    expect(handlePlatform("chatgpt-dots")).toBe("beeper-chatgptdots");
    expect(handlePlatform("matrix")).toBeUndefined();
    expect(handlePlatform(undefined)).toBeUndefined();
  });
});
