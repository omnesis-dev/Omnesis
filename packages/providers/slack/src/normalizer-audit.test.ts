// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { describe, it, expect } from "vitest";
import { cleanPersonName } from "@omnesis/core";
import {
  ProviderId,
  SourceId,
  documentContinuationProblem,
  documentItemsProblem,
  personIdentifiers,
} from "@omnesis/types";
import { MAX_CONTENT_CHARS, messageDay, normalizeDay } from "./normalizer.js";
import { CHANNEL, IDENTITY } from "./fake-slack.js";
import { DAY, slackTs, tsMs } from "./types.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";
import type { Message, SlackUser } from "./types.js";

const ids = {
  providerId: ProviderId("slack:TEXAMPLE-USELF00"),
  sourceId: SourceId("slack:TEXAMPLE-USELF00"),
};
const SELF = IDENTITY.user_id;
const LONG_NAME = "Nadia ".repeat(60).trim();
const USERS: SlackUser[] = [
  { id: SELF, name: "alex", profile: { display_name: "Alex Example", email: "Alex@Example.com" } },
  { id: "UOTHER0", name: "river", profile: { display_name: "**River** _(edited)_" } },
  { id: "UEMOJI0", name: "zo", profile: { display_name: "Zoë 🌊 Quill 👩‍👩‍👧" } },
  { id: "UCJK000", name: "taro", profile: { real_name: "山田 太郎" } },
  { id: "URTL000", name: "noa", profile: { display_name: "‏שלום עולם" } },
  { id: "UCOMB00", name: "angel", profile: { display_name: "Ángel Ruiz" } },
  { id: "UMARK00", name: "mark", profile: { display_name: "> _quote_ ↳ [File: x] <@UOTHER0>" } },
  { id: "UBOT000", name: "deploybot", is_bot: true, profile: { real_name: "Deploy Bot" } },
  { id: "UBLANK0", name: "blank", profile: { display_name: "Blank Mail", email: "   " } },
  {
    id: "ULONG00",
    name: "long",
    profile: { display_name: LONG_NAME, email: `${"a".repeat(400)}@example.com` },
  },
];
const BY_ID = new Map(USERS.map((u) => [u.id, u]));
const AUTHORS = [...USERS.map((u) => u.id), "UGHOST0", undefined];
const ATOMS = [
  "Kiln two held",
  "the glaze test",
  "🌊",
  "👩‍👩‍👧",
  "山田さんへ",
  "שלום",
  "é",
  "\n",
  "\n\n# Heading",
  "  ↳ ",
  "**12:00** Someone: ",
  " _(edited)_",
  " [File: plan.pdf]",
  "> _quoted_",
  `<@${SELF}>`,
  `<@${SELF}|alex>`,
  "<@UOTHER0>",
  "<@UMARK00>",
  "<@UGHOST0>",
  "<@UBOT000>",
  "…",
  "\uD83D",
  " ",
];
const SYSTEM = ["channel_topic", "pinned_item", "group_join"];
const MENTION = /<@([A-Z0-9]+)>/g;

/** A small deterministic generator, so a failure names a seed that reproduces it. */
function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const known = (id: string): string | undefined =>
  cleanPersonName(BY_ID.get(id)?.profile?.display_name) ??
  cleanPersonName(BY_ID.get(id)?.profile?.real_name) ??
  cleanPersonName(BY_ID.get(id)?.name);
const label = (id: string): string => known(id) ?? "Slack participant";
const authorLabel = (m: Message): string => (m.user ? label(m.user) : "Slack");
const rewritten = (text: string): string =>
  text.replace(MENTION, (_, id: string) => "@" + label(id));
const isReply = (m: Message): boolean => !!m.thread_ts && m.thread_ts !== m.ts;
const isBot = (id: string | undefined): boolean => !!id && BY_ID.get(id)?.is_bot === true;
const trailer = (m: Message): string =>
  (m.files ?? [])
    .map((f) => ` [File: ${f.name ?? "file"}${f.permalink ? " — " + f.permalink : ""}]`)
    .join("") + (m.edited ? " _(edited)_" : "");

/** The body a day had before it declared items, for a day whose threads all began on it. */
function referenceBody(day: string, messages: Message[]): string {
  const sorted = [...messages].sort((a, b) => a.ts.localeCompare(b.ts));
  const line = (m: Message): string =>
    `**${new Date(tsMs(m.ts)).toISOString()}** ${authorLabel(m)}: ${rewritten(m.text)}${trailer(m)}`;
  const lines: string[] = [];
  for (const root of sorted.filter((m) => !isReply(m))) {
    lines.push(line(root));
    for (const reply of sorted.filter((m) => m.thread_ts === root.ts && m.ts !== root.ts))
      lines.push("  ↳ " + line(reply));
  }
  return `# ${IDENTITY.team} · ${CHANNEL.name} — ${day}\n\n${lines.join("\n\n")}`;
}

function history(random: () => number, start: number, long: boolean): Message[] {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
  const count = 1 + Math.floor(random() * (long ? 14 : 28));
  const used = new Set<number>();
  const messages: Message[] = [];
  for (let n = 0; n < count; n++) {
    let ms = start + Math.floor(random() * 3 * DAY);
    while (used.has(ms)) ms += 1;
    used.add(ms);
    let text = Array.from({ length: Math.floor(random() * 5) }, () => pick(ATOMS)).join(" ");
    if (long && random() < 0.6)
      text += " " + "長い🌊".repeat(8_000 + Math.floor(random() * 12_000));
    const user = pick(AUTHORS);
    const m: Message = { ts: slackTs(ms), text, ...(user ? { user } : {}) };
    const roll = random();
    if (roll < 0.12) m.subtype = pick(SYSTEM);
    else if (roll < 0.2) Object.assign(m, { subtype: "bot_message", bot_id: "BEXAMPLE" });
    else if (roll < 0.25) m.bot_id = "BEXAMPLE";
    if (random() < 0.2) m.edited = { ts: slackTs(ms + 1000) };
    if (random() < 0.15)
      m.files = [
        { name: "plan _(edited)_.pdf", permalink: "https://files.example.com/plan.pdf" },
        ...(random() < 0.5 ? [{}] : []),
      ];
    messages.push(m);
  }
  messages.sort((a, b) => a.ts.localeCompare(b.ts));
  // Some messages answer an earlier root, on its day or a later one.
  for (let n = 1; n < messages.length; n++) {
    if (random() >= 0.4) continue;
    const roots = messages.slice(0, n).filter((m) => !m.thread_ts);
    if (roots.length) messages[n] = { ...messages[n], thread_ts: pick(roots).ts };
  }
  return messages;
}

function expectedFlags(m: Message, root: Message | undefined): string[] {
  const system = !!m.subtype && SYSTEM.includes(m.subtype);
  const flags: string[] = [];
  if (m.user === SELF) flags.push("fromSelf");
  if (!system && (m.text.includes(`<@${SELF}>`) || m.text.includes(`<@${SELF}|`)))
    flags.push("mentionsSelf");
  if (m.bot_id !== undefined || m.subtype === "bot_message" || isBot(m.user))
    flags.push("automated");
  if (m.edited) flags.push("edited");
  if (system) flags.push("system");
  if (root && root.user === SELF) flags.push("repliesToSelf");
  return flags.sort();
}

/** Check every document of a conversation's whole history; returns them by external id. */
function check(messages: Message[], seed: number): Map<string, DocumentInput> {
  const context = `seed ${seed}`;
  const byTs = new Map(messages.map((m) => [m.ts, m]));
  const days = [...new Set(messages.map((m) => messageDay(m.ts)))].sort();
  const stored = new Map<string, DocumentInput>();
  const home = new Map<string, string>();
  for (const day of days) {
    for (const doc of normalizeDay(CHANNEL, day, messages, USERS, IDENTITY, ids)) {
      expect(stored.has(doc.externalId), context).toBe(false);
      stored.set(doc.externalId, doc);
      for (const item of doc.items!.items) {
        // No message is an item of two documents or two parts.
        expect(home.has(item.id), `${context}: ${item.id} twice`).toBe(false);
        home.set(item.id, doc.externalId);
      }
    }
  }
  expect([...home.keys()].sort(), context).toEqual(
    messages.map((m) => `${CHANNEL.id}:${m.ts}`).sort(),
  );
  for (const doc of stored.values()) {
    const items = doc.items!.items;
    expect(documentItemsProblem(doc.content, doc.items), context).toBeNull();
    if (doc.continuation)
      expect(documentContinuationProblem(doc.externalId, doc.continuation), context).toBeNull();
    expect(doc.metadata.extra?.messageCount, context).toBe(items.length);
    // The body is its title and its items, with nothing else between them.
    expect(doc.content, context).toBe(
      `# ${doc.title}\n\n` +
        items.map((item) => doc.content.slice(item.start, item.end)).join("\n\n"),
    );
    const day = String(doc.metadata.extra?.date);
    const firstOfThread = new Set<string>();
    for (const item of items) {
      const m = byTs.get(item.id.slice(CHANNEL.id.length + 1))!;
      const where = `${context}: ${item.id}`;
      expect(messageDay(m.ts), where).toBe(day);
      const root = isReply(m) ? byTs.get(m.thread_ts!) : undefined;
      const thread = m.thread_ts ?? m.ts;
      // Items of a thread are contiguous in a day, so the first one seen in
      // this document is the day's first only in the day's first document
      // holding the thread.
      const opensThreadHere = !firstOfThread.has(thread);
      firstOfThread.add(thread);
      const earlierPartHoldsThread = [...stored.values()].some(
        (other) =>
          other !== doc &&
          other.metadata.extra?.date === day &&
          other.externalId < doc.externalId &&
          other.items!.items.some((i) => {
            const o = byTs.get(i.id.slice(CHANNEL.id.length + 1))!;
            return (o.thread_ts ?? o.ts) === thread;
          }),
      );
      const quoted =
        root && messageDay(root.ts) !== day && opensThreadHere && !earlierPartHoldsThread;
      const system = !!m.subtype && SYSTEM.includes(m.subtype);
      const said = rewritten(m.text);
      const shown = doc.content.slice(item.start, item.end);
      const head = `${isReply(m) ? "  ↳ " : ""}**${new Date(tsMs(m.ts)).toISOString()}** ${authorLabel(m)}: `;
      if (quoted) {
        expect(shown.startsWith(`> _${authorLabel(root)}: `), where).toBe(true);
        const quoteEnd = shown.indexOf("_\n" + head);
        expect(quoteEnd, where).toBeGreaterThan(0);
        expect(shown.slice(quoteEnd + 2), where).toBe(head + said + trailer(m));
      } else expect(shown, where).toBe(head + said + trailer(m));
      if (system || said === "") {
        expect(item.textStart, where).toBeUndefined();
        expect(item.textEnd, where).toBeUndefined();
      } else {
        expect(doc.content.slice(item.textStart, item.textEnd), where).toBe(said);
        expect(item.end - item.textEnd!, where).toBe(trailer(m).length);
      }
      expect(item.at, where).toBe(new Date(tsMs(m.ts)).toISOString());
      expect([...(item.flags ?? [])].sort(), where).toEqual(expectedFlags(m, root));
      if (root) {
        const rootId = `${CHANNEL.id}:${root.ts}`;
        const rootHome = home.get(rootId)!;
        const named =
          messageDay(root.ts) === day ? rootHome : `${CHANNEL.id}:${messageDay(root.ts)}`;
        expect(item.parent, where).toEqual({
          id: rootId,
          ...(named !== doc.externalId ? { externalId: named } : {}),
        });
        expect(rootId, where).not.toBe(item.id);
        // A parent in another day names that day's first document; the root is in one of its parts.
        if (messageDay(root.ts) !== day) expect(rootHome.split("#")[0], where).toBe(named);
      } else expect(item.parent, where).toBeUndefined();
      const name = authorLabel(m);
      if (!m.user || isBot(m.user)) {
        expect(item.author, where).toEqual({
          ...(name.length <= 256 ? { name } : {}),
          kind: "agent",
        });
      } else {
        const entry = doc.metadata.people!.find((p) => p.lids?.[0] === `slack:TEXAMPLE-${m.user}`)!;
        expect(entry, where).toBeDefined();
        expect(entry.role, where).toBe("participant");
        expect(item.author, where).toEqual({
          ...(name.length <= 256 ? { name } : {}),
          identifiers: personIdentifiers(entry),
          ...(m.user === SELF ? { isSelf: true } : {}),
        });
        expect(!!entry.isSelf, where).toBe(m.user === SELF);
      }
    }
  }
  return stored;
}

describe("randomized Slack conversations", () => {
  it("declares every message once, with exact ranges, parents, authors and flags", () => {
    const start = Date.parse("2026-05-17T00:00:00Z");
    let split = 0;
    let compared = 0;
    for (let seed = 1; seed <= 140; seed++) {
      const random = generator(seed);
      const long = seed % 10 === 0;
      const messages = history(random, start, long);
      const stored = check(messages, seed);
      if ([...stored.values()].some((d) => d.continuation!.parts > 1)) split += 1;

      // The order messages arrive in, and a message arriving twice, change nothing.
      const shuffled = [...messages, messages[0]].sort(() => random() - 0.5);
      for (const day of new Set(messages.map((m) => messageDay(m.ts))))
        expect(normalizeDay(CHANNEL, day, shuffled, USERS, IDENTITY, ids), `seed ${seed}`).toEqual(
          normalizeDay(CHANNEL, day, messages, USERS, IDENTITY, ids),
        );

      // A day whose threads all began on it reads exactly as it did before items.
      for (const day of new Set(messages.map((m) => messageDay(m.ts)))) {
        const own = messages.filter((m) => messageDay(m.ts) === day);
        if (own.some((m) => isReply(m) && messageDay(m.thread_ts!) !== day)) continue;
        const reference = referenceBody(day, own);
        if (reference.length > MAX_CONTENT_CHARS) continue;
        const docs = normalizeDay(CHANNEL, day, own, USERS, IDENTITY, ids);
        expect(docs, `seed ${seed}`).toHaveLength(1);
        expect(docs[0].content, `seed ${seed} ${day}`).toBe(reference);
        expect(docs[0].continuation).toEqual({ of: `${CHANNEL.id}:${day}`, part: 1, parts: 1 });
        compared += 1;
      }
    }
    // The generator reaches both shapes; otherwise the assertions above prove less than they say.
    expect(split).toBeGreaterThan(3);
    expect(compared).toBeGreaterThan(100);
  });
});

describe("Slack item declarations at their limits", () => {
  const at = (iso: string): string => slackTs(Date.parse(iso));
  const one = (messages: Message[], users: SlackUser[] = USERS): DocumentInput => {
    const docs = normalizeDay(CHANNEL, "2026-05-19", messages, users, IDENTITY, ids);
    expect(docs).toHaveLength(1);
    expect(documentItemsProblem(docs[0].content, docs[0].items)).toBeNull();
    return docs[0];
  };
  const item = (doc: DocumentInput, n = 0): DocumentItem => doc.items!.items[n];

  it("carries no email for a blank or oversized address, on the person and on the author alike", () => {
    const doc = one([
      { ts: at("2026-05-19T09:00:00Z"), user: "UBLANK0", text: "No address" },
      { ts: at("2026-05-19T09:01:00Z"), user: "ULONG00", text: "A long one" },
    ]);
    expect(doc.metadata.people).toEqual([
      { name: "Blank Mail", role: "participant", lids: ["slack:TEXAMPLE-UBLANK0"] },
      { name: LONG_NAME, role: "participant", lids: ["slack:TEXAMPLE-ULONG00"] },
    ]);
    expect(item(doc, 0).author).toEqual({
      name: "Blank Mail",
      identifiers: [{ kind: "lid", value: "slack:TEXAMPLE-UBLANK0" }],
    });
  });

  it("renders a name longer than an item may declare, and leaves it out of the declaration", () => {
    expect(LONG_NAME.length).toBeGreaterThan(256);
    const doc = one([{ ts: at("2026-05-19T09:00:00Z"), user: "ULONG00", text: "Hello" }]);
    expect(doc.content).toContain(`** ${LONG_NAME}: Hello`);
    expect(item(doc).author).toEqual({
      identifiers: [{ kind: "lid", value: "slack:TEXAMPLE-ULONG00" }],
    });
  });

  it("reads a mention of the owner in either form Slack writes it", () => {
    const doc = one([
      { ts: at("2026-05-19T09:00:00Z"), user: "UOTHER0", text: `ping <@${SELF}|alex>` },
      { ts: at("2026-05-19T09:01:00Z"), user: "UOTHER0", text: `ping <@${SELF}>` },
      { ts: at("2026-05-19T09:02:00Z"), user: "UOTHER0", text: `ping <@${SELF}0>` },
    ]);
    expect(doc.items!.items.map((i) => i.flags)).toEqual([
      ["mentionsSelf"],
      ["mentionsSelf"],
      undefined,
    ]);
  });

  it("declares a line Slack wrote as a system item with no words, in the same body", () => {
    const line = {
      ts: at("2026-05-19T09:00:00Z"),
      user: SELF,
      text: `<@${SELF}> set the channel topic: Kiln`,
    };
    const typed = one([line]);
    const system = one([{ ...line, subtype: "channel_topic" }]);
    expect(system.content).toBe(typed.content);
    expect(item(typed)).toMatchObject({ flags: ["fromSelf", "mentionsSelf"] });
    expect(item(typed).textStart).toBeDefined();
    expect(item(system).flags).toEqual(["fromSelf", "system"]);
    expect(item(system).textStart).toBeUndefined();
    expect(item(system).textEnd).toBeUndefined();
    // The line is still told apart from an edited one.
    expect(item(system).fingerprint).toBe(item(typed).fingerprint);
    // A subtype that marks who posted, not what Slack wrote, keeps its words.
    const broadcast = one([{ ...line, subtype: "thread_broadcast" }]);
    expect(item(broadcast).textStart).toBeDefined();
  });

  it("gives a message of a hundred thousand characters one uncut item", () => {
    const text = "🌊".repeat(50_000);
    const doc = one([
      {
        ts: at("2026-05-19T09:00:00Z"),
        user: "UOTHER0",
        text,
        edited: { ts: at("2026-05-19T09:05:00Z") },
      },
    ]);
    expect(doc.content.slice(item(doc).textStart, item(doc).textEnd)).toBe(text);
    expect(doc.content.endsWith(text + " _(edited)_")).toBe(true);
  });
});
