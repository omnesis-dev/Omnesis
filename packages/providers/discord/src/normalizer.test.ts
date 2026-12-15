// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  ProviderId,
  SourceId,
  documentContinuationProblem,
  documentItemsProblem,
} from "@omnesis/types";
import { DAVID, JAMIE, MAYA, SARAH, TICKER_BOT, msg } from "./fake-discord.js";
import {
  MAX_CONTENT_CHARS,
  normalizeChannelDay,
  renderMentions,
  renderMessage,
} from "./normalizer.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";
import type { NormalizeContext } from "./normalizer.js";
import type { ChannelRef, DiscordMessage } from "./types.js";

const ctx = {
  providerId: ProviderId("discord:900000000000000001"),
  sourceId: SourceId("discord:900000000000000001"),
  selfUserId: MAYA.id,
};

const general: ChannelRef = {
  id: "10",
  guildId: "1",
  guildName: "Northstar Labs",
  name: "general",
  kind: "text",
};

const post: ChannelRef = {
  id: "30",
  guildId: "1",
  guildName: "Northstar Labs",
  name: "Q4 budget review",
  kind: "forum-post",
  parentName: "planning",
};

describe("renderMentions", () => {
  it("names mentioned users and flattens custom emoji", () => {
    expect(
      renderMentions(`hey <@${JAMIE.id}> and <@!${DAVID.id}> <:party:123456> <#55> <@&66>`, [
        JAMIE,
        DAVID,
      ]),
    ).toBe("hey @Jamie Lopez and @David Lin :party: <#55> <@&66>");
  });

  it("keeps an unknown mention as-is", () => {
    expect(renderMentions("<@42>", [])).toBe("<@42>");
  });
});

describe("renderMessage", () => {
  it("renders time, author, text, attachments, embeds, edits and the quoted reply", () => {
    const parent = msg("10", JAMIE, "2026-03-08T08:59:00.000Z", "plan?\nsecond line");
    const m = msg("10", MAYA, "2026-03-08T09:04:30.000Z", "here you go", {
      type: 19,
      edited_timestamp: "2026-03-08T09:10:00.000Z",
      attachments: [
        { id: "a", filename: "budget.xlsx", size: 10, url: "https://cdn.example.com/x" },
      ],
      embeds: [{ title: "Q4 plan", url: "https://example.com/plan" }],
      referenced_message: parent,
    });
    expect(renderMessage(m)).toBe(
      "> _Jamie Lopez: plan?_\n**09:04** Maya Reeves: here you go [Attachment: budget.xlsx] [Embed: Q4 plan] _(edited)_",
    );
  });

  it("falls back to the username when no display name is set", () => {
    expect(renderMessage(msg("10", SARAH, "2026-03-08T09:04:30.000Z", "hi"))).toBe(
      "**09:04** smendez: hi",
    );
  });

  it("reads Discord's +00:00 offset spelling as the same UTC instant", () => {
    const doc = normalizeChannelDay(
      general,
      "2026-03-08",
      [msg("10", SARAH, "2026-03-08T23:59:30.123000+00:00", "late")],
      ctx,
    )[0];
    expect(doc.content).toContain("**23:59** smendez: late");
    expect(doc.sourceCreatedAt).toBe("2026-03-08T23:59:30.123Z");
  });

  it("renders nothing for a message with no content, attachment or embed", () => {
    expect(renderMessage(msg("10", MAYA, "2026-03-08T09:04:30.000Z", ""))).toBe("");
  });
});

describe("normalizeChannelDay", () => {
  const day = "2026-03-08";
  const messages = [
    msg("10", MAYA, "2026-03-08T09:00:00.000Z", `morning <@${DAVID.id}>`, { mentions: [DAVID] }),
    msg("10", TICKER_BOT, "2026-03-08T09:01:00.000Z", "AAPL 1.2%"),
    msg("10", JAMIE, "2026-03-08T09:02:00.000Z", "joined", { type: 7 }),
    msg("10", JAMIE, "2026-03-08T09:03:00.000Z", "morning!"),
    msg("10", JAMIE, "2026-03-08T09:04:00.000Z", "again", {
      edited_timestamp: "2026-03-08T10:00:00.000Z",
    }),
    msg("10", JAMIE, "2026-03-08T09:05:00.000Z", `<@${TICKER_BOT.id}> quote?`, {
      mentions: [TICKER_BOT],
    }),
  ];

  it("builds one conversation document with a stable id and a link to its first message", () => {
    const doc = normalizeChannelDay(general, day, messages, ctx)[0];
    expect(doc.externalId).toBe("10:2026-03-08");
    expect(doc.title).toBe("Northstar Labs #general — 2026-03-08");
    expect(doc.metadata.sourceUrl).toBe(`https://discord.com/channels/1/10/${messages[0].id}`);
    expect(doc.metadata.documentType).toBe("conversation");
    expect(doc.content).toBe(
      [
        "# Northstar Labs #general — 2026-03-08",
        "",
        "**09:00** Maya Reeves: morning @David Lin",
        "**09:01** ticker: AAPL 1.2%",
        "**09:03** Jamie Lopez: morning!",
        "**09:04** Jamie Lopez: again _(edited)_",
        "**09:05** Jamie Lopez: @ticker quote?",
      ].join("\n"),
    );
  });

  it("skips system notices and dates the document by its first and last change", () => {
    const doc = normalizeChannelDay(general, day, messages, ctx)[0];
    expect(doc.metadata.extra?.messageCount).toBe(5);
    expect(doc.sourceCreatedAt).toBe("2026-03-08T09:00:00.000Z");
    // The edit at 10:00 is the newest change, later than the last message.
    expect(doc.sourceUpdatedAt).toBe("2026-03-08T10:00:00.000Z");
  });

  it("emits humans as namespaced participants, self flagged, bots excluded, mentions apart", () => {
    const doc = normalizeChannelDay(general, day, messages, ctx)[0];
    expect(doc.metadata.people).toEqual([
      { role: "participant", name: "Maya Reeves", lids: [`discord:${MAYA.id}`], isSelf: true },
      { role: "participant", name: "Jamie Lopez", lids: [`discord:${JAMIE.id}`] },
      { role: "mentioned", name: "David Lin", lids: [`discord:${DAVID.id}`] },
    ]);
    expect(doc.metadata.extra?.participants).toEqual(["Maya Reeves", "Jamie Lopez"]);
  });

  it("describes a forum post with its parent channel", () => {
    const doc = normalizeChannelDay(post, day, messages, ctx)[0];
    expect(doc.title).toBe("Northstar Labs #planning › Q4 budget review — 2026-03-08");
    expect(doc.metadata.extra).toMatchObject({
      guildName: "Northstar Labs",
      channelName: "Q4 budget review",
      channelKind: "forum-post",
      parentChannelName: "planning",
    });
  });

  it("flags the operator when they are mentioned, not only when they post", () => {
    const doc = normalizeChannelDay(
      general,
      day,
      [msg("10", JAMIE, "2026-03-08T09:00:00.000Z", `ping <@${MAYA.id}>`, { mentions: [MAYA] })],
      ctx,
    )[0];
    expect(doc.metadata.people).toEqual([
      { role: "participant", name: "Jamie Lopez", lids: [`discord:${JAMIE.id}`] },
      { role: "mentioned", name: "Maya Reeves", lids: [`discord:${MAYA.id}`], isSelf: true },
    ]);
  });

  it("falls back to the username when the display name is an address or blank", () => {
    const odd = {
      id: "100000000000000005",
      username: "riverside",
      global_name: "riverside@example.com",
    };
    const blank = { id: "100000000000000006", username: "northstar", global_name: "   " };
    const doc = normalizeChannelDay(
      general,
      day,
      [
        msg("10", odd, "2026-03-08T09:00:00.000Z", "hi"),
        msg("10", blank, "2026-03-08T09:01:00.000Z", "hey"),
      ],
      ctx,
    )[0];
    expect(doc.metadata.people!.map((p) => p.name)).toEqual(["riverside", "northstar"]);
  });

  it("treats a webhook post as automated even when its author lacks the bot flag", () => {
    const hook = { id: "900000000000000007", username: "Deploys" };
    const doc = normalizeChannelDay(
      general,
      day,
      [
        msg("10", hook, "2026-03-08T09:00:00.000Z", "deployed v2", {
          webhook_id: "700000000000000001",
        }),
        msg("10", JAMIE, "2026-03-08T09:01:00.000Z", "nice"),
      ],
      ctx,
    )[0];
    expect(doc.content).toContain("**09:00** Deploys: deployed v2");
    expect(doc.metadata.people!.map((p) => p.name)).toEqual(["Jamie Lopez"]);
  });

  it("returns nothing for a day of system notices only", () => {
    const joins = [msg("10", JAMIE, "2026-03-08T09:02:00.000Z", "", { type: 7 })];
    expect(normalizeChannelDay(general, day, joins, ctx)).toEqual([]);
  });
});

const items = (doc: DocumentInput): DocumentItem[] => doc.items!.items;
const shown = (doc: DocumentInput, item: DocumentItem): string =>
  doc.content.slice(item.start, item.end);
const words = (doc: DocumentInput, item: DocumentItem): string | undefined =>
  item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd);
/** Every document a test produces declares sound items and, when split, a sound continuation. */
function sound(docs: DocumentInput[]): void {
  for (const doc of docs) {
    expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
    if (doc.continuation)
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
    expect(doc.metadata.extra?.messageCount).toBe(items(doc).length);
  }
}
const one = (messages: DiscordMessage[], context: NormalizeContext = ctx): DocumentInput => {
  const docs = normalizeChannelDay(general, "2026-03-08", messages, context);
  expect(docs).toHaveLength(1);
  sound(docs);
  return docs[0];
};

describe("the items of a Discord day", () => {
  const ZOE = { id: "100000000000000008", username: "zoe", global_name: "Zoë 🌊 Quill" };
  const HOOK = { id: "900000000000000007", username: "Deploys" };

  it("declares one item per rendered message with its id, time, author and exact words", () => {
    const messages = [
      msg("10", MAYA, "2026-03-08T09:00:00.000Z", `morning <@${DAVID.id}>`, { mentions: [DAVID] }),
      msg("10", TICKER_BOT, "2026-03-08T09:01:00.000Z", "AAPL 1.2%"),
      msg("10", JAMIE, "2026-03-08T09:02:00.000Z", "joined", { type: 7 }),
      msg("10", JAMIE, "2026-03-08T09:03:30.250Z", "  morning!  "),
      msg("10", JAMIE, "2026-03-08T09:04:00.000Z", "again", {
        edited_timestamp: "2026-03-08T10:00:00.000Z",
      }),
      msg("10", HOOK, "2026-03-08T09:05:00.000Z", "deployed v2", {
        webhook_id: "700000000000000001",
      }),
      msg("10", JAMIE, "2026-03-08T09:06:00.000Z", ""),
    ];
    const doc = one(messages);
    expect(items(doc).map((item) => item.id)).toEqual(
      [0, 1, 3, 4, 5].map((index) => messages[index].id),
    );
    const [maya, bot, jamie, edited, hook] = items(doc);
    expect(maya).toMatchObject({
      at: "2026-03-08T09:00:00.000Z",
      author: {
        name: "Maya Reeves",
        isSelf: true,
        identifiers: [{ kind: "lid", value: `discord:${MAYA.id}` }],
      },
      flags: ["fromSelf"],
    });
    expect(shown(doc, maya)).toBe("**09:00** Maya Reeves: morning @David Lin");
    expect(words(doc, maya)).toBe("morning @David Lin");
    expect(bot).toMatchObject({ author: { name: "ticker", kind: "agent" }, flags: ["automated"] });
    expect(bot.author).not.toHaveProperty("identifiers");
    expect(jamie).toMatchObject({
      at: "2026-03-08T09:03:30.250Z",
      author: { name: "Jamie Lopez", identifiers: [{ kind: "lid", value: `discord:${JAMIE.id}` }] },
    });
    expect(jamie).not.toHaveProperty("flags");
    expect(jamie.author).not.toHaveProperty("isSelf");
    expect(words(doc, jamie)).toBe("morning!");
    expect(shown(doc, edited)).toBe("**09:04** Jamie Lopez: again _(edited)_");
    expect(words(doc, edited)).toBe("again");
    expect(edited.flags).toEqual(["edited"]);
    expect(hook).toMatchObject({
      author: { name: "Deploys", kind: "agent" },
      flags: ["automated"],
    });
    for (const item of items(doc)) expect(item).not.toHaveProperty("parent");
    // Authors carry exactly what the document's people entries carry.
    expect(doc.metadata.people!.map((p) => p.lids)).toEqual([
      [`discord:${MAYA.id}`],
      [`discord:${JAMIE.id}`],
      [`discord:${DAVID.id}`],
    ]);
  });

  it("keeps placeholders, the quote and the edit marker out of the words", () => {
    const parent = msg("10", MAYA, "2026-03-08T08:59:00.000Z", "plan?\nsecond line");
    const reply = msg("10", JAMIE, "2026-03-08T09:04:30.000Z", "here you go", {
      type: 19,
      edited_timestamp: "2026-03-08T09:10:00.000Z",
      attachments: [
        { id: "a", filename: "budget.xlsx", size: 10, url: "https://cdn.example.com/x" },
      ],
      embeds: [{ title: "Q4 plan", url: "https://example.com/plan" }, {}],
      referenced_message: parent,
    });
    const onlyFile = msg("10", JAMIE, "2026-03-08T09:05:00.000Z", "", {
      attachments: [
        { id: "b", filename: "a.png", size: 1, url: "https://cdn.example.com/a" },
        { id: "c", filename: "b.png", size: 1, url: "https://cdn.example.com/b" },
      ],
    });
    const onlyEmbed = msg("10", JAMIE, "2026-03-08T09:06:00.000Z", "   ", {
      embeds: [{ description: "First line of the card\nsecond" }],
      edited_timestamp: "2026-03-08T09:07:00.000Z",
    });
    const doc = one([parent, reply, onlyFile, onlyEmbed]);
    expect(doc.content).toBe(
      [
        "# Northstar Labs #general — 2026-03-08",
        "",
        "**08:59** Maya Reeves: plan?",
        "second line",
        "> _Maya Reeves: plan?_",
        "**09:04** Jamie Lopez: here you go [Attachment: budget.xlsx] [Embed: Q4 plan] _(edited)_",
        "**09:05** Jamie Lopez: [Attachment: a.png] [Attachment: b.png]",
        "**09:06** Jamie Lopez: [Embed: First line of the card] _(edited)_",
      ].join("\n"),
    );
    const [first, second, file, embed] = items(doc);
    expect(words(doc, first)).toBe("plan?\nsecond line");
    expect(shown(doc, second)).toBe(
      "> _Maya Reeves: plan?_\n**09:04** Jamie Lopez: here you go [Attachment: budget.xlsx] [Embed: Q4 plan] _(edited)_",
    );
    expect(words(doc, second)).toBe("here you go");
    expect(second).toMatchObject({
      parent: { id: parent.id },
      flags: ["edited", "repliesToSelf"],
    });
    expect(second.parent).not.toHaveProperty("externalId");
    for (const item of [file, embed]) {
      expect(item).not.toHaveProperty("textStart");
      expect(item).not.toHaveProperty("textEnd");
    }
    expect(embed.flags).toEqual(["edited"]);
    expect(renderMessage(reply)).toBe(shown(doc, second));
    expect(renderMessage(onlyFile)).toBe(shown(doc, file));
  });

  it("names the document an answered message of another day or channel lives in", () => {
    const yesterday = msg("10", JAMIE, "2026-03-07T23:59:00.000Z", "see you tomorrow");
    const elsewhere = msg("77", DAVID, "2026-03-08T07:00:00.000Z", "posted in announcements");
    const system = msg("10", JAMIE, "2026-03-08T08:00:00.000Z", "", { type: 7 });
    const undated = { ...msg("10", JAMIE, "2026-03-08T08:00:00.000Z", "no time"), timestamp: "" };
    const doc = one([
      msg("10", MAYA, "2026-03-08T09:00:00.000Z", "morning", {
        type: 19,
        referenced_message: yesterday,
      }),
      msg("10", MAYA, "2026-03-08T09:01:00.000Z", "relaying", {
        type: 19,
        referenced_message: elsewhere,
      }),
      msg("10", DAVID, "2026-03-08T09:02:00.000Z", "welcome", {
        type: 19,
        referenced_message: system,
      }),
      msg("10", DAVID, "2026-03-08T09:03:00.000Z", "hm", { type: 19, referenced_message: undated }),
      msg("10", DAVID, "2026-03-08T09:04:00.000Z", "gone", { type: 19, referenced_message: null }),
    ]);
    const [a, b, c, d, e] = items(doc);
    expect(a.parent).toEqual({ id: yesterday.id, externalId: "10:2026-03-07" });
    expect(b.parent).toEqual({ id: elsewhere.id, externalId: "77:2026-03-08" });
    // An answered message of this day that the day does not render is no item to point at.
    expect(c).not.toHaveProperty("parent");
    expect(d).not.toHaveProperty("parent");
    expect(e).not.toHaveProperty("parent");
    expect(shown(doc, a)).toBe("> _Jamie Lopez: see you tomorrow_\n**09:00** Maya Reeves: morning");
    expect(words(doc, a)).toBe("morning");
  });

  it("flags a mention of the owner, an answer to the owner, and neither without an owner", () => {
    const mine = msg("10", MAYA, "2026-03-08T08:00:00.000Z", "who's in?");
    const messages = [
      mine,
      msg("10", JAMIE, "2026-03-08T09:00:00.000Z", `<@!${MAYA.id}> me`, { mentions: [MAYA] }),
      msg("10", JAMIE, "2026-03-08T09:01:00.000Z", "me too", {
        type: 19,
        referenced_message: mine,
        mentions: [MAYA],
      }),
      msg("10", JAMIE, "2026-03-08T09:02:00.000Z", `raw <@${MAYA.id}> without a mentions list`),
      msg("10", JAMIE, "2026-03-08T09:03:00.000Z", `<@${DAVID.id}> you?`, { mentions: [DAVID] }),
    ];
    const doc = one(messages);
    expect(items(doc).map((item) => item.flags)).toEqual([
      ["fromSelf"],
      ["mentionsSelf"],
      ["mentionsSelf", "repliesToSelf"],
      ["mentionsSelf"],
      undefined,
    ]);
    expect(words(doc, items(doc)[1])).toBe("@Maya Reeves me");
    expect(words(doc, items(doc)[3])).toBe(`raw <@${MAYA.id}> without a mentions list`);
    const anonymous = one(messages, { providerId: ctx.providerId, sourceId: ctx.sourceId });
    expect(items(anonymous).map((item) => item.flags)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    for (const item of items(anonymous)) expect(item.author).not.toHaveProperty("isSelf");
    expect(anonymous.content).toBe(doc.content);
  });

  it("keeps the words range exact through emoji names, custom emoji, CJK and right-to-left text", () => {
    const texts = [
      `hi <@${ZOE.id}> 🎉 <:party:123456>`,
      "会議は三時です、よろしく",
      "שלום مرحبا بالعالم",
      "👩‍👩‍👧‍👦 family\n\nsecond paragraph",
    ];
    const doc = one(
      texts.map((text, index) =>
        msg("10", index % 2 ? ZOE : JAMIE, `2026-03-08T09:0${index}:00.000Z`, text, {
          mentions: [ZOE],
        }),
      ),
    );
    expect(items(doc).map((item) => words(doc, item))).toEqual([
      "hi @Zoë 🌊 Quill 🎉 :party:",
      "会議は三時です、よろしく",
      "שלום مرحبا بالعالم",
      "👩‍👩‍👧‍👦 family\n\nsecond paragraph",
    ]);
    expect(shown(doc, items(doc)[1])).toBe("**09:01** Zoë 🌊 Quill: 会議は三時です、よろしく");
  });

  it("changes only offsets when someone is renamed, and only one fingerprint when words change", () => {
    const first = msg("10", JAMIE, "2026-03-08T09:00:00.000Z", `ping <@${JAMIE.id}>`, {
      mentions: [JAMIE],
    });
    const second = msg("10", MAYA, "2026-03-08T09:01:00.000Z", "second");
    const before = one([first, second]);
    const renamedUser = { ...JAMIE, global_name: "Jamie 🛶 Lopez-Longname" };
    const renamed = one([{ ...first, author: renamedUser, mentions: [renamedUser] }, second]);
    const stable = (doc: DocumentInput) =>
      items(doc).map(({ id, at, fingerprint, flags, parent }) => ({
        id,
        at,
        fingerprint,
        flags,
        parent,
      }));
    expect(stable(renamed)).toEqual(stable(before));
    expect(items(renamed)[1].start).toBeGreaterThan(items(before)[1].start);
    expect(words(renamed, items(renamed)[0])).toBe("ping @Jamie 🛶 Lopez-Longname");
    expect(words(renamed, items(renamed)[1])).toBe("second");

    const edited = one([
      first,
      { ...second, content: "second, revised", edited_timestamp: "2026-03-08T09:05:00.000Z" },
    ]);
    expect(items(edited)[0].fingerprint).toBe(items(before)[0].fingerprint);
    expect(items(edited)[1].fingerprint).not.toBe(items(before)[1].fingerprint);
    expect(items(edited)[1]).toMatchObject({ id: second.id, flags: ["fromSelf", "edited"] });

    const deleted = one([second]);
    expect(items(deleted)).toHaveLength(1);
    expect(items(deleted)[0]).toMatchObject({
      id: second.id,
      fingerprint: items(before)[1].fingerprint,
    });
  });

  it("renders a message handed over twice once", () => {
    const m = msg("10", JAMIE, "2026-03-08T09:00:00.000Z", "once");
    const doc = one([m, m]);
    expect(items(doc)).toHaveLength(1);
    expect(doc.content).toBe(
      "# Northstar Labs #general — 2026-03-08\n\n**09:00** Jamie Lopez: once",
    );
  });
});

describe("a Discord day longer than one document", () => {
  const wall = "x".repeat(2000);
  const at = (i: number): string =>
    `2026-03-08T${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00.000Z`;
  /** `count` long messages a minute apart; every tenth answers the first. */
  const busy = (count: number): DiscordMessage[] => {
    const out: DiscordMessage[] = [];
    for (let i = 0; i < count; i++) {
      out.push(
        msg("10", i % 2 ? JAMIE : MAYA, at(i), `${i} ${wall}`, {
          ...(i > 0 && i % 10 === 0 ? { type: 19, referenced_message: out[0] } : {}),
        }),
      );
    }
    return out;
  };
  const render = (messages: DiscordMessage[]) =>
    normalizeChannelDay(general, "2026-03-08", messages, ctx);

  it("continues in further documents instead of leaving messages out", () => {
    const messages = busy(250);
    const docs = render(messages);
    sound(docs);
    expect(docs.map((d) => d.externalId)).toEqual([
      "10:2026-03-08",
      "10:2026-03-08#part-2",
      "10:2026-03-08#part-3",
    ]);
    expect(docs.map((d) => d.continuation)).toEqual([
      { of: "10:2026-03-08", part: 1, parts: 3 },
      { of: "10:2026-03-08", part: 2, parts: 3 },
      { of: "10:2026-03-08", part: 3, parts: 3 },
    ]);
    expect(docs.map((d) => d.title)).toEqual([
      "Northstar Labs #general — 2026-03-08",
      "Northstar Labs #general — 2026-03-08 (part 2 of 3)",
      "Northstar Labs #general — 2026-03-08 (part 3 of 3)",
    ]);
    for (const doc of docs) {
      expect(doc.content.startsWith(`# ${doc.title}\n\n`)).toBe(true);
      expect(doc.content.length).toBeLessThanOrEqual(MAX_CONTENT_CHARS);
      expect(doc.content).not.toContain("not shown");
    }
    const everywhere = docs.flatMap(items);
    expect(everywhere.map((item) => item.id)).toEqual(messages.map((m) => m.id));
    expect(new Set(everywhere.map((item) => item.id)).size).toBe(250);
    const byId = new Map(messages.map((m) => [m.id, m]));
    for (const doc of docs) {
      for (const item of items(doc)) expect(words(doc, item)).toBe(byId.get(item.id)!.content);
      // Each document describes its own messages.
      expect(doc.metadata.sourceUrl).toBe(`https://discord.com/channels/1/10/${items(doc)[0].id}`);
      expect(doc.sourceCreatedAt).toBe(items(doc)[0].at);
      expect(doc.sourceUpdatedAt).toBe(items(doc).at(-1)!.at);
      expect(doc.metadata.extra?.participants).toEqual(
        items(doc)[0].author?.name === "Maya Reeves"
          ? ["Maya Reeves", "Jamie Lopez"]
          : ["Jamie Lopez", "Maya Reeves"],
      );
    }
    expect(docs.reduce((sum, d) => sum + Number(d.metadata.extra?.messageCount), 0)).toBe(250);
  });

  it("points an answer at the document the answered message landed in, only when it is another", () => {
    const messages = busy(250);
    const docs = render(messages);
    const rootId = messages[0].id;
    const answers = (doc: DocumentInput) => items(doc).filter((item) => item.parent);
    expect(answers(docs[0]).length).toBeGreaterThan(0);
    for (const item of answers(docs[0])) expect(item.parent).toEqual({ id: rootId });
    for (const doc of docs.slice(1)) {
      expect(answers(doc).length).toBeGreaterThan(0);
      for (const item of answers(doc))
        expect(item.parent).toEqual({ id: rootId, externalId: "10:2026-03-08" });
    }
    // An answer to a message in a later document names that document.
    const tail = messages.at(-1)!;
    const forward = render([
      ...messages.slice(0, 249),
      { ...tail, type: 19, referenced_message: messages[240] },
    ]);
    sound(forward);
    expect(forward.at(-1)!.items!.items.at(-1)!.parent).toEqual({ id: messages[240].id });
    const across = render([
      ...messages.slice(0, 249),
      { ...tail, type: 19, referenced_message: messages[120] },
    ]);
    expect(across.at(-1)!.items!.items.at(-1)!.parent).toEqual({
      id: messages[120].id,
      externalId: "10:2026-03-08#part-2",
    });
  });

  it("grows and shrinks the number of documents with the day, keeping every id and the first body", () => {
    const messages = busy(250);
    const single = render(messages.slice(0, 90));
    const two = render(messages.slice(0, 150));
    const three = render(messages);
    sound([...single, ...two, ...three]);
    expect([single.length, two.length, three.length]).toEqual([1, 2, 3]);
    expect(single[0].continuation).toEqual({ of: "10:2026-03-08", part: 1, parts: 1 });
    expect(two.map((d) => d.continuation?.parts)).toEqual([2, 2]);
    expect(three[0].content).toBe(two[0].content);
    expect(
      two[1].content.startsWith("# Northstar Labs #general — 2026-03-08 (part 2 of 2)\n\n"),
    ).toBe(true);
    expect(two.flatMap(items).map((item) => item.id)).toEqual(
      three
        .flatMap(items)
        .slice(0, 150)
        .map((item) => item.id),
    );
  });

  it("gives a message longer than a whole document a document to itself, uncut", () => {
    const huge = "z".repeat(MAX_CONTENT_CHARS + 100);
    const docs = render([
      msg("10", JAMIE, at(0), "before"),
      msg("10", JAMIE, at(1), huge),
      msg("10", MAYA, at(2), "after"),
    ]);
    sound(docs);
    expect(docs).toHaveLength(3);
    expect(words(docs[1], items(docs[1])[0])).toBe(huge);
    expect(docs.map((d) => d.metadata.extra?.messageCount)).toEqual([1, 1, 1]);
    expect(docs.map((d) => d.metadata.people!.map((p) => p.name))).toEqual([
      ["Jamie Lopez"],
      ["Jamie Lopez"],
      ["Maya Reeves"],
    ]);
  });
});
