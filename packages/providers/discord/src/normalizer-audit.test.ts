// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { cleanPersonName } from "@omnesis/core";
import {
  ProviderId,
  SourceId,
  documentContinuationProblem,
  documentItemsProblem,
} from "@omnesis/types";
import {
  MAX_CONTENT_CHARS,
  discordLid,
  normalizeChannelDay,
  renderMentions,
} from "./normalizer.js";
import { RENDERED_MESSAGE_TYPES, snowflakeAt } from "./types.js";
import { discordDocumentProfile } from "./index.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";
import type { ChannelRef, DiscordMessage, DiscordUser } from "./types.js";

const DAY = "2026-03-08";
const SELF = "100000000000000001";
const ctx = {
  providerId: ProviderId("discord:900000000000000001"),
  sourceId: SourceId("discord:900000000000000001"),
  selfUserId: SELF,
};
const channel: ChannelRef = {
  id: "10",
  guildId: "1",
  guildName: "Northstar Labs",
  name: "general",
  kind: "text",
};

/** A small deterministic generator (mulberry32), so a failure reproduces from its seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pieces chosen to break offsets and markers: surrogate pairs, joined emoji,
 * combining marks, CJK, right-to-left text, and every marker a day writes
 * around a message's words.
 */
const FRAGMENTS = [
  "plain words",
  "😀",
  "👩‍👩‍👧‍👦",
  "🇮🇹🏳️‍🌈",
  "éäô",
  "東京の天気は晴れ",
  "مرحبا بالعالم",
  "שלום עולם",
  "‮override‬",
  " _(edited)_",
  "**09:00** Someone: ",
  "> _quoted: line_",
  "[Attachment: fake.png]",
  "[Embed: fake]",
  "# heading — 2026-03-08 (part 2 of 3)",
  "\n",
  "\n\n",
  "   ",
  "\t",
  "<:party:123456>",
  "<a:spin:654321>",
  "<#55>",
  "<@&66>",
  "@everyone",
  "…",
  "x".repeat(300),
];

const NAMES: Array<string | null | undefined> = [
  "Maya Reeves",
  "Jamie 😀 Lopez",
  "דוד לין",
  "林 大卫",
  "Zoé _(edited)_",
  "**09:00** Imp: ",
  "> _Quoter_",
  "<@100000000000000002>",
  "<:name:1>",
  null,
  undefined,
  "",
];

function makeUsers(next: () => number): DiscordUser[] {
  const users: DiscordUser[] = [{ id: SELF, username: "owner", global_name: "Owner Person" }];
  for (let i = 0; i < 6; i++) {
    const name = NAMES[Math.floor(next() * NAMES.length)];
    users.push({
      id: `10000000000000001${i}`,
      username: `user${i}`,
      ...(name === undefined ? {} : { global_name: name }),
      ...(next() < 0.15 ? { bot: true } : {}),
    });
  }
  return users;
}

function makeDay(seed: number, count: number): DiscordMessage[] {
  const next = rng(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const users = makeUsers(next);
  const start = Date.parse(`${DAY}T00:00:00.000Z`);
  const previousDay: DiscordMessage = {
    id: (BigInt(snowflakeAt(start - 3_600_000)) + 7n).toString(),
    channel_id: channel.id,
    author: pick(users),
    content: "from the day before",
    timestamp: new Date(start - 3_600_000).toISOString(),
    type: 0,
  };
  const messages: DiscordMessage[] = [];
  for (let n = 0; n < count; n++) {
    const at = start + n * 1000 + Math.floor(next() * 900);
    let content = "";
    const mentioned: DiscordUser[] = [];
    const pieces = Math.floor(next() * 5);
    for (let k = 0; k < pieces; k++) {
      if (next() < 0.25) {
        const user = pick(users);
        content += next() < 0.5 ? `<@${user.id}>` : `<@!${user.id}>`;
        // Discord lists most mentioned users; an unlisted one stays markup.
        if (next() < 0.8 && !mentioned.includes(user)) mentioned.push(user);
      } else {
        content += pick(FRAGMENTS);
      }
      if (next() < 0.5) content += " ";
    }
    const message: DiscordMessage = {
      id: (BigInt(snowflakeAt(at)) + BigInt(n + 1)).toString(),
      channel_id: channel.id,
      author: pick(users),
      content,
      timestamp: new Date(at).toISOString(),
      type: pick([0, 0, 0, 0, 19, 20, 7, 6]),
      ...(mentioned.length > 0 ? { mentions: mentioned } : {}),
      ...(next() < 0.2 ? { edited_timestamp: new Date(at + 60_000).toISOString() } : {}),
      ...(next() < 0.1 ? { webhook_id: "700000000000000001" } : {}),
      ...(next() < 0.2
        ? {
            attachments: [
              {
                id: "1",
                filename: pick(["a.png", "報告.pdf", "😀.gif"]),
                size: 1,
                url: "https://cdn.example.com/a",
              },
            ],
          }
        : {}),
      ...(next() < 0.2
        ? {
            embeds: [
              pick([
                { title: "A title" },
                { url: "https://example.com/page" },
                { description: `${"é".repeat(next() < 0.1 ? 79 : 40)}😀 tail\nsecond line` },
                { description: "" },
                {},
              ]),
            ],
          }
        : {}),
    };
    const roll = next();
    if (roll < 0.25 && messages.length > 0) message.referenced_message = pick(messages);
    else if (roll < 0.3) message.referenced_message = previousDay;
    else if (roll < 0.33) message.referenced_message = null;
    else if (roll < 0.36) message.referenced_message = { ...message, referenced_message: null };
    messages.push(message);
  }
  return messages;
}

function shownName(user: DiscordUser): string {
  return cleanPersonName(user.global_name ?? undefined) ?? user.username;
}

/** The body a day had before it declared items, for a day short enough to be one document. */
function referenceBody(messages: readonly DiscordMessage[]): string | null {
  const line = (m: DiscordMessage): string => {
    const parts: string[] = [];
    const text = renderMentions(m.content, m.mentions).trim();
    if (text) parts.push(text);
    for (const a of m.attachments ?? []) parts.push(`[Attachment: ${a.filename}]`);
    for (const e of m.embeds ?? []) {
      const label = e.title?.trim() || e.url || e.description?.split("\n")[0]?.slice(0, 80);
      if (label) parts.push(`[Embed: ${label}]`);
    }
    if (parts.length === 0) return "";
    const time = new Date(m.timestamp).toISOString().slice(11, 16);
    let out = `**${time}** ${shownName(m.author)}: ${parts.join(" ")}`;
    if (m.edited_timestamp) out += " _(edited)_";
    const ref = m.referenced_message;
    if (ref) {
      const quoted = renderMentions(ref.content, ref.mentions).split("\n")[0].trim();
      out = `> _${shownName(ref.author)}: ${quoted || "…"}_\n${out}`;
    }
    return out;
  };
  const lines = messages
    .filter((m) => RENDERED_MESSAGE_TYPES.has(m.type))
    .map(line)
    .filter((l) => l !== "");
  if (lines.length === 0) return null;
  return [`# Northstar Labs #general — ${DAY}`, "", ...lines].join("\n");
}

function hasLoneSurrogate(text: string): boolean {
  return !text.isWellFormed();
}

/** Assert everything a day's documents promise about their items. */
function expectSound(docs: readonly DocumentInput[], messages: readonly DiscordMessage[]): void {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const allowed = new Set(discordDocumentProfile.items?.flags ?? []);
  const seen = new Set<string>();
  const homeOf = new Map<string, string>();
  for (const doc of docs) for (const item of doc.items!.items) homeOf.set(item.id, doc.externalId);
  docs.forEach((doc, index) => {
    expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
    if (docs.length > 1) {
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
      expect(doc.continuation).toMatchObject({ part: index + 1, parts: docs.length });
    } else {
      expect(doc).not.toHaveProperty("continuation");
    }
    expect(doc.metadata.extra?.messageCount).toBe(doc.items!.items.length);
    for (const item of doc.items!.items) {
      expect(seen.has(item.id)).toBe(false);
      seen.add(item.id);
      const m = byId.get(item.id)!;
      const words = renderMentions(m.content, m.mentions).trim();
      if (words === "") {
        expect(item).not.toHaveProperty("textStart");
      } else {
        expect(doc.content.slice(item.textStart, item.textEnd)).toBe(words);
      }
      expect(item.at).toBe(new Date(m.timestamp).toISOString());
      for (const flag of item.flags ?? []) expect(allowed.has(flag)).toBe(true);
      const automated = m.author.bot === true || m.webhook_id !== undefined;
      expect(item.flags?.includes("automated") ?? false).toBe(automated);
      expect(item.flags?.includes("edited") ?? false).toBe(Boolean(m.edited_timestamp));
      expect(item.flags?.includes("fromSelf") ?? false).toBe(m.author.id === SELF);
      expect(item.flags?.includes("mentionsSelf") ?? false).toBe(
        (m.mentions ?? []).some((u) => u.id === SELF) ||
          m.content.includes(`<@${SELF}>`) ||
          m.content.includes(`<@!${SELF}>`),
      );
      if (automated) {
        expect(item.author).toEqual({ name: shownName(m.author), kind: "agent" });
      } else {
        const person = doc.metadata.people!.find((p) => p.lids?.[0] === discordLid(m.author.id))!;
        expect(person.role).toBe("participant");
        expect(item.author?.identifiers).toEqual([{ kind: "lid", value: person.lids![0] }]);
        expect(item.author?.name).toBe(person.name);
        expect(item.author?.isSelf).toBe(person.isSelf);
      }
      expectParent(item, m, doc.externalId, homeOf);
    }
  });
  const shown = messages.filter((m) => {
    if (!RENDERED_MESSAGE_TYPES.has(m.type)) return false;
    const words = renderMentions(m.content, m.mentions).trim();
    const embeds = (m.embeds ?? []).some(
      (e) => e.title?.trim() || e.url || e.description?.split("\n")[0],
    );
    return words !== "" || (m.attachments?.length ?? 0) > 0 || embeds;
  });
  expect([...seen]).toEqual(shown.map((m) => m.id));
}

function expectParent(
  item: DocumentItem,
  m: DiscordMessage,
  home: string,
  homeOf: ReadonlyMap<string, string>,
): void {
  const ref = m.referenced_message;
  if (!ref || ref.id === m.id) {
    expect(item).not.toHaveProperty("parent");
    return;
  }
  expect(item.flags?.includes("repliesToSelf") ?? false).toBe(ref.author.id === SELF);
  const parentHome = homeOf.get(ref.id);
  if (parentHome !== undefined) {
    expect(item.parent).toEqual({
      id: ref.id,
      ...(parentHome === home ? {} : { externalId: parentHome }),
    });
  } else if (ref.timestamp.startsWith(DAY)) {
    // An answered message of this day that the day does not show is no item.
    expect(item).not.toHaveProperty("parent");
  } else {
    expect(item.parent).toEqual({ id: ref.id, externalId: `10:${ref.timestamp.slice(0, 10)}` });
  }
}

describe("randomized Discord days", () => {
  it("declares sound items and keeps a one-document body as it was before items", () => {
    let compared = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const messages = makeDay(seed, 1 + (seed % 40));
      const docs = normalizeChannelDay(channel, DAY, messages, ctx);
      const reference = referenceBody(messages);
      if (reference === null) {
        expect(docs).toEqual([]);
        continue;
      }
      expectSound(docs, messages);
      expect(docs).toHaveLength(1);
      // The one deliberate difference: an embed label cut inside a character.
      if (!hasLoneSurrogate(reference)) {
        expect(docs[0].content).toBe(reference);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(100);
  });

  it("splits long random days into parts that lose and repeat nothing", () => {
    for (let seed = 1000; seed < 1006; seed++) {
      const messages = makeDay(seed, 8000);
      const docs = normalizeChannelDay(channel, DAY, messages, ctx);
      expect(docs.length).toBeGreaterThan(1);
      expectSound(docs, messages);
      for (const doc of docs) expect(doc.content.length).toBeLessThanOrEqual(MAX_CONTENT_CHARS);
      const again = normalizeChannelDay(channel, DAY, messages, ctx);
      expect(again).toEqual(docs);
    }
  });
});

describe("what a Discord day refuses to get wrong", () => {
  const at = (minute: number): string => `${DAY}T09:${String(minute).padStart(2, "0")}:00.000Z`;
  const message = (n: number, extra: Partial<DiscordMessage> = {}): DiscordMessage => ({
    id: (BigInt(snowflakeAt(Date.parse(at(n)))) + BigInt(n + 1)).toString(),
    channel_id: channel.id,
    author: { id: "100000000000000002", username: "jamielopez", global_name: "Jamie Lopez" },
    content: `message ${n}`,
    timestamp: at(n),
    type: 0,
    ...extra,
  });

  it("names no parent for an answered message this day should hold and does not show", () => {
    const notice = message(0, { type: 7, content: "" });
    const blank = message(1, { content: "   " });
    const docs = normalizeChannelDay(
      channel,
      DAY,
      [
        notice,
        blank,
        message(2, { type: 19, referenced_message: notice }),
        message(3, { type: 19, referenced_message: blank }),
      ],
      ctx,
    );
    expect(docs).toHaveLength(1);
    expect(docs[0].items!.items.map((item) => item.parent)).toEqual([undefined, undefined]);
  });

  it("names no parent for an answered message of another day that its day does not show", () => {
    const notice: DiscordMessage = {
      ...message(0, { type: 7, content: "" }),
      timestamp: "2026-03-07T09:00:00.000Z",
    };
    const said: DiscordMessage = { ...message(1), timestamp: "2026-03-07T09:01:00.000Z" };
    const [doc] = normalizeChannelDay(
      channel,
      DAY,
      [
        message(2, { type: 19, referenced_message: notice }),
        message(3, { type: 19, referenced_message: said }),
      ],
      ctx,
    );
    expect(doc.items!.items.map((item) => item.parent)).toEqual([
      undefined,
      { id: said.id, externalId: "10:2026-03-07" },
    ]);
  });

  it("renders a reply whose answered message lacks an author as a plain message", () => {
    const broken = { id: "5", content: "half a row" } as unknown as DiscordMessage;
    const [doc] = normalizeChannelDay(
      channel,
      DAY,
      [message(0, { type: 19, referenced_message: broken })],
      ctx,
    );
    expect(doc.content).toBe(
      `# Northstar Labs #general — ${DAY}\n\n**09:00** Jamie Lopez: message 0`,
    );
    expect(doc.items!.items[0]).not.toHaveProperty("parent");
    expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
  });

  it("does not read the owner's id as a pattern", () => {
    const odd = { ...ctx, selfUserId: "1(" };
    const [doc] = normalizeChannelDay(
      channel,
      DAY,
      [message(0, { content: "to <@1(> and <@!1(>" }), message(1)],
      odd,
    );
    expect(doc.items!.items.map((item) => item.flags)).toEqual([["mentionsSelf"], undefined]);
  });

  it("leaves out an author name an item could not carry and keeps the item", () => {
    const [doc] = normalizeChannelDay(
      channel,
      DAY,
      [
        message(0, { author: { id: "100000000000000009", username: "" } }),
        message(1, { author: { id: "100000000000000008", username: "n".repeat(300) } }),
      ],
      ctx,
    );
    expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
    expect(doc.items!.items.map((item) => item.author)).toEqual([
      { identifiers: [{ kind: "lid", value: "discord:100000000000000009" }] },
      { identifiers: [{ kind: "lid", value: "discord:100000000000000008" }] },
    ]);
  });

  it("never ends an embed label on half a character", () => {
    const [doc] = normalizeChannelDay(
      channel,
      DAY,
      [message(0, { content: "", embeds: [{ description: `${"a".repeat(79)}😀 and more` }] })],
      ctx,
    );
    expect(doc.content.isWellFormed()).toBe(true);
    expect(doc.content.endsWith(`: [Embed: ${"a".repeat(79)}]`)).toBe(true);
    const [whole] = normalizeChannelDay(
      channel,
      DAY,
      [message(0, { content: "", embeds: [{ description: `${"a".repeat(78)}😀 and more` }] })],
      ctx,
    );
    expect(whole.content.endsWith(`: [Embed: ${"a".repeat(78)}😀]`)).toBe(true);
  });

  it("carries a message of a hundred thousand characters whole, with exact words", () => {
    const long = `${"長い😀".repeat(25_000)}`;
    const docs = normalizeChannelDay(
      channel,
      DAY,
      [message(0), message(1, { content: long }), message(2, { content: long }), message(3)],
      ctx,
    );
    expect(docs.length).toBeGreaterThan(1);
    const texts = docs.flatMap((doc) =>
      doc.items!.items.map((item) => doc.content.slice(item.textStart, item.textEnd)),
    );
    expect(texts).toEqual(["message 0", long, long, "message 3"]);
    for (const doc of docs) expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
  });
});
