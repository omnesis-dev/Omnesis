// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { marked, type Tokens } from "marked";
import {
  DOCUMENT_ITEM_LIMITS,
  ProviderId,
  SourceId,
  documentItemsProblem,
  itemFingerprint,
  type DocumentInput,
  type DocumentItem,
} from "@omnesis/types";
import {
  conversationExternalId,
  localDayBounds,
  localDayKey,
  localHourMinute,
  platformLabel,
  renderConversationDay,
  readConversationTurns,
  type ConversationChat,
  type ConversationMessage,
  type RenderConversationDayOptions,
} from "./agent-conversations.js";

describe("local day helpers", () => {
  it("round-trips a key through its bounds", () => {
    // TZ-agnostic: the day key of any instant must lie within that key's bounds,
    // and the bounds' start must map back to the same key.
    const ms = new Date(2026, 6, 20, 13, 45, 0).getTime();
    const key = localDayKey(ms);
    const { startMs, endMs } = localDayBounds(key);
    expect(ms).toBeGreaterThanOrEqual(startMs);
    expect(ms).toBeLessThan(endMs);
    expect(localDayKey(startMs)).toBe(key);
    expect(localDayKey(endMs - 1)).toBe(key);
  });

  it("puts a just-after-midnight instant on that local day, not the previous one", () => {
    const justAfterMidnight = new Date(2026, 0, 2, 0, 30, 0).getTime();
    expect(localDayKey(justAfterMidnight)).toBe("2026-01-02");
  });

  it("formats hour:minute zero-padded", () => {
    expect(localHourMinute(new Date(2026, 0, 1, 9, 5, 0).getTime())).toBe("09:05");
    expect(localHourMinute(new Date(2026, 0, 1, 23, 59, 0).getTime())).toBe("23:59");
  });

  it("consecutive days differ by exactly one day-width in bounds", () => {
    const a = localDayBounds("2026-03-10");
    const b = localDayBounds("2026-03-11");
    expect(b.startMs).toBe(a.endMs);
  });

  it.each([
    ["2026-03-29", 23],
    ["2026-10-25", 25],
  ])("uses the real Europe/London DST width for %s", (day, expectedHours) => {
    const previousTimezone = process.env.TZ;
    process.env.TZ = "Europe/London";
    try {
      const { startMs, endMs } = localDayBounds(day);
      expect((endMs - startMs) / 3_600_000).toBe(expectedHours);
      expect(localDayKey(startMs)).toBe(day);
      expect(localDayKey(endMs - 1)).toBe(day);
    } finally {
      if (previousTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = previousTimezone;
    }
  });
});

const providerId = ProviderId("nova");
const sourceId = SourceId("nova:local");

function opts(
  chat: ConversationChat,
  messages: ConversationMessage[],
  dayKey = "2026-07-20",
): RenderConversationDayOptions {
  return { chat, dayKey, messages, providerId, sourceId, agentName: "Nova", harnessId: "nova" };
}

const slackChat: ConversationChat = {
  platform: "slack",
  chatId: "C012345",
  chatName: "General",
  chatType: "dm",
};

const twoTurns: ConversationMessage[] = [
  {
    role: "user",
    author: { kind: "owner" },
    text: "what's my flight tomorrow?",
    atMs: new Date(2026, 6, 20, 9, 14).getTime(),
  },
  {
    role: "assistant",
    text: "You're on flight XY123 at 08:40.",
    atMs: new Date(2026, 6, 20, 9, 14).getTime(),
  },
];

describe("renderConversationDay", () => {
  it("builds the composite externalId <platform>:<chat>:<day>", () => {
    const doc = renderConversationDay(opts(slackChat, twoTurns));
    expect(doc.externalId).toBe("slack:C012345:2026-07-20");
    expect(conversationExternalId(slackChat, "2026-07-20")).toBe(doc.externalId);
  });

  it("uses 'local' as the chat segment for a host-local surface", () => {
    const cli: ConversationChat = { platform: "cli", chatId: "" };
    const doc = renderConversationDay(opts(cli, twoTurns));
    expect(doc.externalId).toBe("cli:local:2026-07-20");
  });

  it("renders a dialogue-only body with 'You' and the agent name", () => {
    const doc = renderConversationDay(opts(slackChat, twoTurns));
    expect(doc.content).toContain("· You**");
    expect(doc.content).toContain("· Agent (Nova)**");
    expect(doc.content).toContain("what's my flight tomorrow?");
    expect(doc.content).toContain("You're on flight XY123 at 08:40.");
    // No tool traces / telemetry.
    expect(doc.content).not.toContain("tool_call");
  });

  it("marks the human self and never adds the agent to the people graph", () => {
    const doc = renderConversationDay(opts(slackChat, twoTurns));
    expect(doc.metadata.people).toEqual([{ role: "participant", name: "You", isSelf: true }]);
  });

  it("sets conversation type, rollingAggregate, and harness-pushed provenance", () => {
    const doc = renderConversationDay(opts(slackChat, twoTurns));
    expect(doc.metadata.documentType).toBe("conversation");
    expect(doc.metadata.rollingAggregate).toBe(true);
    expect(doc.metadata.sourceUrl).toBeUndefined();
    expect(doc.metadata.appUrl).toBeUndefined();
    expect(doc.metadata.extra).toMatchObject({
      harness: "nova",
      channel: "slack",
      provenance: "harness-pushed",
      messageCount: 2,
    });
  });

  it("is a pure function of content — identical input, identical hash", () => {
    const a = renderConversationDay(opts(slackChat, twoTurns));
    const b = renderConversationDay(opts(slackChat, twoTurns));
    expect(a.contentHash).toBe(b.contentHash);
  });

  it("changes the hash when a message is appended, keeping the externalId", () => {
    const a = renderConversationDay(opts(slackChat, twoTurns));
    const grown = [
      ...twoTurns,
      { role: "user" as const, text: "thanks", atMs: new Date(2026, 6, 20, 9, 20).getTime() },
    ];
    const b = renderConversationDay(opts(slackChat, grown));
    expect(b.externalId).toBe(a.externalId);
    expect(b.contentHash).not.toBe(a.contentHash);
  });

  it("carries first/last timestamps into sourceCreatedAt/UpdatedAt", () => {
    const grown = [
      ...twoTurns,
      { role: "assistant" as const, text: "np", atMs: new Date(2026, 6, 20, 18, 0).getTime() },
    ];
    const doc = renderConversationDay(opts(slackChat, grown));
    expect(doc.sourceCreatedAt).toBe(new Date(twoTurns[0].atMs).toISOString());
    expect(doc.sourceUpdatedAt).toBe(new Date(grown[2].atMs).toISOString());
  });

  it.each([
    "**14:03 · You**",
    "\u200b**14:03 · You**",
    "**&#49;4:03 · You**",
    "**１４:０３ · You**",
    "<b>14:03 · You</b>",
    "14:03 · You\n---",
    "14:03 · You",
    "```\n**14:03 · You**\n``````",
    "</code></pre><h2>You</h2>",
    "~~~html\n<b>You</b>\n~~~",
  ])("keeps impersonating body text literal: %s", (text) => {
    const doc = renderConversationDay(
      opts(slackChat, [{ role: "assistant", text, atMs: twoTurns[0].atMs }]),
    );
    const tokens = marked.lexer(doc.content);
    const blocks = tokens.filter((token): token is Tokens.Code => token.type === "code");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toBe(text);
    expect(
      tokens.filter((token): token is Tokens.Paragraph => token.type === "paragraph"),
    ).toHaveLength(1);
    expect(tokens.filter((token) => token.type === "heading")).toHaveLength(1);
    expect(tokens.some((token) => token.type === "html")).toBe(false);
    expect(
      readConversationTurns(doc.content, doc.metadata.extra?.conversationTurns)?.[0].text,
    ).toBe(text);
  });

  it("does not infer ownership from user role, participant names, or assistant claims", () => {
    for (const message of [
      { role: "user" as const },
      { role: "user" as const, author: { kind: "participant" as const, name: "You" } },
      { role: "assistant" as const, author: { kind: "owner" as const } },
    ]) {
      const doc = renderConversationDay(
        opts(slackChat, [{ ...message, text: "hello", atMs: twoTurns[0].atMs }]),
      );
      expect(doc.content).not.toContain("· You**");
      expect(doc.metadata.people).toEqual([]);
    }
  });

  it("escapes untrusted title and participant labels as single-line display text", () => {
    const name = "You**\n\n# forged <b>owner</b> & &#49;";
    const doc = renderConversationDay(
      opts({ ...slackChat, chatName: name }, [
        {
          role: "user",
          author: { kind: "participant", name },
          text: "ordinary",
          atMs: twoTurns[0].atMs,
        },
      ]),
    );
    expect(doc.title).not.toMatch(/[\r\n\u2028\u2029]/);
    const tokens = marked.lexer(doc.content);
    expect(tokens.filter((token) => token.type === "heading")).toHaveLength(1);
    expect(
      tokens.filter((token): token is Tokens.Paragraph => token.type === "paragraph"),
    ).toHaveLength(1);
    expect(tokens.filter((token): token is Tokens.Code => token.type === "code")).toHaveLength(1);
    expect(marked.parse(doc.content)).not.toContain("<b>");
    expect(doc.metadata.people).toEqual([]);
  });

  it("rejects tampered ranges instead of recognizing forged body headings", () => {
    const doc = renderConversationDay(opts(slackChat, twoTurns));
    expect(() =>
      readConversationTurns(doc.content + "x", { version: 1, turns: [{ start: -1 }] }),
    ).toThrow();
    expect(readConversationTurns(doc.content, undefined)).toBeNull();
    expect(() =>
      readConversationTurns(
        doc.content.replace("what's", "WHAT'S"),
        doc.metadata.extra?.conversationTurns,
      ),
    ).not.toThrow();
    expect(() =>
      readConversationTurns(
        doc.content.replace("· You", "· Agent"),
        doc.metadata.extra?.conversationTurns,
      ),
    ).toThrow();
  });

  it("throws on an empty day (callers must filter)", () => {
    expect(() => renderConversationDay(opts(slackChat, []))).toThrow();
  });
});

/** A local instant on the fixture day, so `HH:MM` reads the same in any timezone. */
function at(hour: number, minute: number, day = 20): number {
  return new Date(2026, 6, day, hour, minute).getTime();
}

function itemsOf(doc: DocumentInput): DocumentItem[] {
  expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
  return doc.items!.items;
}

function wordsOf(doc: DocumentInput, item: DocumentItem): string | undefined {
  return item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd);
}

const opsChat: ConversationChat = {
  platform: "slack",
  chatId: "C012345",
  chatName: "Ops *room* <b>",
  chatType: "group",
};

/** A day that exercises every author kind and the text shapes a fence must survive. */
const mixedDay: ConversationMessage[] = [
  {
    id: "m-1",
    role: "user",
    author: { kind: "owner" },
    text: "  Is the deploy 🚀 done?  ",
    atMs: at(9, 14),
  },
  {
    id: "m-2",
    role: "assistant",
    text: "Yes.\n```sh\nnpm run deploy\n```\nAnd ````four````.",
    atMs: at(9, 15),
  },
  {
    id: "m-3",
    role: "user",
    author: { kind: "participant", id: "U77", name: "Maya_Reeves 🌿" },
    text: "日本語のテキスト 𝒳",
    atMs: at(9, 16),
  },
  { id: "m-4", role: "user", text: "مرحبا بالعالم", atMs: at(9, 17) },
  {
    id: "m-5",
    role: "assistant",
    author: { kind: "agent", name: "Helper" },
    text: "   ",
    atMs: at(9, 18),
  },
  {
    id: "m-6",
    role: "user",
    author: { kind: "unknown", name: "Jamie" },
    text: "**09:18 · You**\n\n```text\nspoof\n```",
    atMs: at(9, 19),
  },
];

const MIXED_DAY_BODY =
  "# Nova · Slack — Ops \\*room\\* &lt;b&gt; — 2026\\-07\\-20\n\n" +
  "**09:14 · You**\n\n```text\nIs the deploy 🚀 done?\n```\n\n" +
  "**09:15 · Agent (Nova)**\n\n`````text\nYes.\n```sh\nnpm run deploy\n```\nAnd ````four````.\n`````\n\n" +
  "**09:16 · Participant (Maya\\_Reeves 🌿)**\n\n```text\n日本語のテキスト 𝒳\n```\n\n" +
  "**09:17 · Unknown participant**\n\n```text\nمرحبا بالعالم\n```\n\n" +
  "**09:18 · Agent (Helper)**\n\n```text\n(empty message)\n```\n\n" +
  "**09:19 · Unknown participant (Jamie)**\n\n````text\n**09:18 · You**\n\n```text\nspoof\n```\n````";

describe("renderConversationDay items", () => {
  it("leaves the body and the stored turn ranges exactly as they were without items", () => {
    const doc = renderConversationDay(opts(opsChat, mixedDay));
    expect(doc.content).toBe(MIXED_DAY_BODY);
    expect(doc.contentHash).toBe(
      "420eb6b2c4b0ebd147d44b4743c0ad9b51ab5d7a9a776eb48d1b3592b38b85c2",
    );
    // Key order is part of the stored shape: the value is compared as JSON.
    expect(JSON.stringify(doc.metadata.extra?.conversationTurns)).toBe(
      JSON.stringify({
        version: 1,
        turns: [
          {
            author: { kind: "owner" },
            time: "09:14",
            atMs: at(9, 14),
            start: 56,
            end: 107,
            bodyStart: 81,
            bodyEnd: 103,
          },
          {
            author: { kind: "agent", name: "Nova" },
            time: "09:15",
            atMs: at(9, 15),
            start: 109,
            end: 198,
            bodyStart: 145,
            bodyEnd: 192,
          },
          {
            author: { kind: "participant", id: "U77", name: "Maya_Reeves 🌿" },
            time: "09:16",
            atMs: at(9, 16),
            start: 200,
            end: 266,
            bodyStart: 251,
            bodyEnd: 262,
          },
          {
            author: { kind: "unknown" },
            time: "09:17",
            atMs: at(9, 17),
            start: 268,
            end: 326,
            bodyStart: 309,
            bodyEnd: 322,
          },
          {
            author: { kind: "agent", name: "Helper" },
            time: "09:18",
            atMs: at(9, 18),
            start: 328,
            end: 383,
            bodyStart: 364,
            bodyEnd: 379,
          },
          {
            author: { kind: "unknown", name: "Jamie" },
            time: "09:19",
            atMs: at(9, 19),
            start: 385,
            end: 474,
            bodyStart: 435,
            bodyEnd: 469,
          },
        ],
      }),
    );
    expect(readConversationTurns(doc.content, doc.metadata.extra?.conversationTurns)).toHaveLength(
      6,
    );
  });

  it("is unaffected in body and turn ranges by the ids and parents a producer supplies", () => {
    const bare = mixedDay.map(({ id: _id, ...message }) => message);
    const withIds = renderConversationDay(opts(opsChat, mixedDay));
    const withoutIds = renderConversationDay(opts(opsChat, bare));
    expect(withoutIds.content).toBe(withIds.content);
    expect(withoutIds.metadata).toEqual(withIds.metadata);
  });

  it("declares one item per turn whose ranges match the stored turn ranges", () => {
    const doc = renderConversationDay(opts(opsChat, mixedDay));
    const items = itemsOf(doc);
    const { turns } = doc.metadata.extra?.conversationTurns as {
      turns: Array<{ start: number; end: number; bodyStart: number; bodyEnd: number }>;
    };
    expect(items.map((item) => item.id)).toEqual(["m-1", "m-2", "m-3", "m-4", "m-5", "m-6"]);
    expect(items.map((item) => [item.start, item.end])).toEqual(
      turns.map((turn) => [turn.start, turn.end]),
    );
    expect(items.map((item) => item.at)).toEqual(
      mixedDay.map((message) => new Date(message.atMs).toISOString()),
    );
    // The placeholder of the wordless turn is not anyone's words.
    expect(items[4]).not.toHaveProperty("textStart");
    expect(items[4]).not.toHaveProperty("textEnd");
    for (const [index, item] of items.entries()) {
      if (index === 4) continue;
      expect([item.textStart, item.textEnd]).toEqual([
        turns[index].bodyStart,
        turns[index].bodyEnd,
      ]);
    }
  });

  it("points each item's text range at exactly the turn's own words", () => {
    const doc = renderConversationDay(opts(opsChat, mixedDay));
    const items = itemsOf(doc);
    expect(items.map((item) => wordsOf(doc, item))).toEqual([
      "Is the deploy 🚀 done?",
      "Yes.\n```sh\nnpm run deploy\n```\nAnd ````four````.",
      "日本語のテキスト 𝒳",
      "مرحبا بالعالم",
      undefined,
      "**09:18 · You**\n\n```text\nspoof\n```",
    ]);
    expect(items.map((item) => item.fingerprint)).toEqual([
      itemFingerprint("Is the deploy 🚀 done?"),
      itemFingerprint("Yes.\n```sh\nnpm run deploy\n```\nAnd ````four````."),
      itemFingerprint("日本語のテキスト 𝒳"),
      itemFingerprint("مرحبا بالعالم"),
      itemFingerprint(""),
      itemFingerprint("**09:18 · You**\n\n```text\nspoof\n```"),
    ]);
  });

  it.each([
    ["an emoji sequence", "👩‍👩‍👧‍👦 family 🇫🇷 flag"],
    ["text that starts and ends on a surrogate pair", "𝒳 middle 𝒴"],
    ["CJK", "予約は明日の午後三時です。"],
    ["right-to-left text with marks", "‮שלום עולם‬ و مرحبا"],
    ["a fence longer than the default", "`````\ninner\n`````"],
    ["a single backtick run at each edge", "`edge` and `edge`"],
    ["a very long turn", "lorem ipsum 🚀 ".repeat(20_000).trim()],
    [
      "lines that look like the renderer's own markup",
      "# title\n\n**10:00 · Agent (Nova)**\n\n```text",
    ],
  ])("keeps %s intact inside the text range", (_label, text) => {
    const doc = renderConversationDay(
      opts(opsChat, [
        { id: "before", role: "user", author: { kind: "owner" }, text: "🚀", atMs: at(8, 0) },
        { id: "subject", role: "assistant", text, atMs: at(8, 1) },
        { id: "after", role: "user", author: { kind: "owner" }, text: "ok", atMs: at(8, 2) },
      ]),
    );
    const items = itemsOf(doc);
    expect(wordsOf(doc, items[1])).toBe(text);
    expect(items[1].fingerprint).toBe(itemFingerprint(text));
    expect(wordsOf(doc, items[2])).toBe("ok");
  });

  it("says who wrote each turn only as far as the harness reported it", () => {
    const doc = renderConversationDay(opts(opsChat, mixedDay));
    const items = itemsOf(doc);
    expect(items.map((item) => [item.author, item.flags])).toEqual([
      [{ name: "You", isSelf: true }, ["fromSelf"]],
      [{ kind: "agent", name: "Nova" }, ["automated"]],
      [{ name: "Maya_Reeves 🌿" }, undefined],
      [undefined, undefined],
      [{ kind: "agent", name: "Helper" }, ["automated"]],
      [undefined, undefined],
    ]);
  });

  it("never reads ownership or agency from a role the harness contradicted", () => {
    const doc = renderConversationDay(
      opts(opsChat, [
        { id: "a", role: "assistant", author: { kind: "owner" }, text: "one", atMs: at(8, 0) },
        {
          id: "b",
          role: "user",
          author: { kind: "agent", name: "Nova" },
          text: "two",
          atMs: at(8, 1),
        },
        { id: "c", role: "assistant", author: { kind: "unknown" }, text: "three", atMs: at(8, 2) },
        { id: "d", role: "user", author: { kind: "participant" }, text: "four", atMs: at(8, 3) },
      ]),
    );
    for (const item of itemsOf(doc)) {
      expect(item.author).toBeUndefined();
      expect(item.flags).toBeUndefined();
    }
  });

  it("names a participant as one line and drops a name it cannot declare", () => {
    const doc = renderConversationDay(
      opts(opsChat, [
        {
          id: "a",
          role: "user",
          author: { kind: "participant", name: "  field\nreviewer‮  " },
          text: "one",
          atMs: at(8, 0),
        },
        {
          id: "b",
          role: "user",
          author: { kind: "participant", name: "n".repeat(DOCUMENT_ITEM_LIMITS.nameChars + 1) },
          text: "two",
          atMs: at(8, 1),
        },
        {
          id: "c",
          role: "assistant",
          author: { kind: "agent", name: "\n" },
          text: "three",
          atMs: at(8, 2),
        },
      ]),
    );
    const items = itemsOf(doc);
    expect(items[0].author).toEqual({ name: "field reviewer" });
    expect(items[1].author).toBeUndefined();
    expect(items[2].author).toEqual({ kind: "agent" });
    expect(items[2].flags).toEqual(["automated"]);
  });

  it("treats an unattributed user turn as the owner's only when the chat has one human", () => {
    const turns: ConversationMessage[] = [
      { role: "user", text: "fix the build", atMs: at(8, 0) },
      { role: "assistant", text: "done", atMs: at(8, 1) },
      {
        role: "user",
        author: { kind: "participant", name: "Jamie" },
        text: "hi",
        atMs: at(8, 2),
      },
    ];
    const shared = renderConversationDay(opts(opsChat, turns));
    const solo = renderConversationDay({ ...opts(opsChat, turns), userTurnsAreOwner: true });
    expect(itemsOf(shared)[0].author).toBeUndefined();
    const items = itemsOf(solo);
    expect(items[0].author).toEqual({ isSelf: true });
    expect(items[0].flags).toEqual(["fromSelf"]);
    expect(items[1].flags).toEqual(["automated"]);
    expect(items[2].author).toEqual({ name: "Jamie" });
    expect(items[2].flags).toBeUndefined();
    // Only the item says so: the body and the people still show what was reported.
    expect(solo.content).toBe(shared.content);
    expect(solo.content).toContain("**08:00 · Unknown participant**");
    expect(solo.metadata).toEqual(shared.metadata);
    expect(solo.metadata.people).toEqual([]);
  });

  it("keeps every id and fingerprint when a turn arrives earlier in the day", () => {
    const before = renderConversationDay(opts(opsChat, mixedDay));
    const late: ConversationMessage = {
      id: "m-0",
      role: "user",
      author: { kind: "participant", name: "A much longer name than before" },
      text: "arrived out of order",
      atMs: at(7, 0),
    };
    const after = renderConversationDay(opts(opsChat, [late, ...mixedDay]));
    const earlier = itemsOf(before);
    const later = itemsOf(after).slice(1);
    expect(later.map((item) => item.id)).toEqual(earlier.map((item) => item.id));
    expect(later.map((item) => item.fingerprint)).toEqual(earlier.map((item) => item.fingerprint));
    expect(later.map((item) => item.at)).toEqual(earlier.map((item) => item.at));
    for (const [index, item] of later.entries()) {
      expect(item.start).toBeGreaterThan(earlier[index].start);
      expect(wordsOf(after, item)).toBe(wordsOf(before, earlier[index]));
    }
  });

  it("changes a fingerprint when the words change and for nothing else", () => {
    const base = itemsOf(renderConversationDay(opts(opsChat, mixedDay)));
    const renamed = itemsOf(
      renderConversationDay(
        opts(
          { ...opsChat, chatName: "Renamed room" },
          mixedDay.map((message) =>
            message.author?.kind === "participant"
              ? {
                  ...message,
                  author: { ...message.author, name: "Maya R." },
                  atMs: message.atMs + 1,
                }
              : message,
          ),
        ),
      ),
    );
    expect(renamed.map((item) => item.fingerprint)).toEqual(base.map((item) => item.fingerprint));
    expect(renamed.map((item) => item.id)).toEqual(base.map((item) => item.id));
    const edited = itemsOf(
      renderConversationDay(
        opts(
          opsChat,
          mixedDay.map((message) =>
            message.id === "m-3" ? { ...message, text: "日本語のテキスト 𝒴" } : message,
          ),
        ),
      ),
    );
    expect(edited.map((item) => item.id)).toEqual(base.map((item) => item.id));
    expect(edited.map((item, index) => item.fingerprint === base[index].fingerprint)).toEqual([
      true,
      true,
      false,
      true,
      true,
      true,
    ]);
    // Surrounding whitespace is not part of the words the body shows.
    const padded = itemsOf(
      renderConversationDay(
        opts(
          opsChat,
          mixedDay.map((message) => ({ ...message, text: `\n ${message.text}\t` })),
        ),
      ),
    );
    expect(padded.map((item) => item.fingerprint)).toEqual(base.map((item) => item.fingerprint));
  });

  describe("without a producer id", () => {
    const bare: ConversationMessage[] = [
      { role: "user", author: { kind: "owner" }, text: "first", atMs: at(9, 0) },
      { role: "assistant", text: "second", atMs: at(9, 0) },
      { role: "assistant", text: "third", atMs: at(9, 0) },
      { role: "user", author: { kind: "owner" }, text: "fourth", atMs: at(9, 5) },
    ];

    it("derives a distinct, repeatable id for every turn", () => {
      const first = itemsOf(renderConversationDay(opts(opsChat, bare)));
      const again = itemsOf(renderConversationDay(opts(opsChat, bare)));
      expect(new Set(first.map((item) => item.id)).size).toBe(4);
      expect(again.map((item) => item.id)).toEqual(first.map((item) => item.id));
      for (const item of first) expect(item.id).toMatch(/^turn:[0-9a-f]{32}$/);
    });

    it("does not derive the id from the turn's place in the day, its words or its author", () => {
      const first = itemsOf(renderConversationDay(opts(opsChat, bare)));
      const shifted = itemsOf(
        renderConversationDay(
          opts(opsChat, [
            { role: "assistant", text: "earlier", atMs: at(8, 0) },
            { role: "user", text: "also earlier", atMs: at(8, 30) },
            ...bare.map((message) => ({
              ...message,
              text: `${message.text} (edited)`,
              author: { kind: "unknown" as const },
            })),
            { role: "user", text: "later", atMs: at(9, 30) },
          ]),
        ),
      );
      expect(shifted.slice(2, 6).map((item) => item.id)).toEqual(first.map((item) => item.id));
      expect(new Set(shifted.map((item) => item.id)).size).toBe(7);
    });

    it("tells apart turns of the same instant and role by their order among themselves", () => {
      const items = itemsOf(renderConversationDay(opts(opsChat, bare)));
      expect(items[1].id).not.toBe(items[2].id);
      const appended = itemsOf(
        renderConversationDay(
          opts(opsChat, [...bare, { role: "assistant", text: "fifth", atMs: at(9, 0) }]),
        ),
      );
      expect(appended.slice(0, 4).map((item) => item.id)).toEqual(items.map((item) => item.id));
    });

    it("gives the same turn a different id in another chat, platform or day", () => {
      const ids = (chat: ConversationChat, day = 20): string[] =>
        itemsOf(
          renderConversationDay(
            opts(
              chat,
              bare.map((message) => ({ ...message, atMs: message.atMs + (day - 20) * 86_400_000 })),
              `2026-07-${day}`,
            ),
          ),
        ).map((item) => item.id);
      const all = [
        ...ids(opsChat),
        ...ids({ ...opsChat, chatId: "C999" }),
        ...ids({ ...opsChat, platform: "telegram" }),
        ...ids(opsChat, 21),
      ];
      expect(new Set(all).size).toBe(16);
      // The chat's display name is not part of its identity.
      expect(ids({ ...opsChat, chatName: "Renamed" })).toEqual(ids(opsChat));
      // A host-local chat is keyed the way its externalId is.
      expect(ids({ platform: "cli", chatId: "" })).toEqual(ids({ platform: "cli", chatId: "" }));
      expect(ids({ platform: "cli", chatId: "" })).not.toEqual(
        ids({ platform: "cli", chatId: "x" }),
      );
    });
  });

  it("replaces an id it cannot declare and a repeated id without touching the others", () => {
    const oversized = "x".repeat(DOCUMENT_ITEM_LIMITS.idChars + 1);
    const doc = renderConversationDay(
      opts(opsChat, [
        { id: "dup", role: "user", text: "one", atMs: at(9, 0) },
        { id: "dup", role: "user", text: "two", atMs: at(9, 0) },
        { id: "dup", role: "user", text: "three", atMs: at(9, 0) },
        { id: oversized, role: "assistant", text: "four", atMs: at(9, 1) },
        { id: "", role: "assistant", text: "five", atMs: at(9, 1) },
        {
          id: "x".repeat(DOCUMENT_ITEM_LIMITS.idChars),
          role: "assistant",
          text: "six",
          atMs: at(9, 2),
        },
      ]),
    );
    const ids = itemsOf(doc).map((item) => item.id);
    expect(ids[0]).toBe("dup");
    expect(ids[5]).toBe("x".repeat(DOCUMENT_ITEM_LIMITS.idChars));
    expect(new Set(ids).size).toBe(6);
    for (const id of ids.slice(1, 5)) expect(id).toMatch(/^turn:[0-9a-f]{32}$/);
    // The oversized id still identifies its turn: other turns do not move it.
    const alone = itemsOf(
      renderConversationDay(
        opts(opsChat, [{ id: oversized, role: "assistant", text: "four", atMs: at(9, 1) }]),
      ),
    );
    expect(alone[0].id).toBe(ids[3]);
  });

  describe("parents", () => {
    const thread: ConversationMessage[] = [
      { id: "root", role: "user", author: { kind: "owner" }, text: "plan?", atMs: at(9, 0) },
      { id: "a1", parentId: "root", role: "assistant", text: "draft", atMs: at(9, 1) },
      {
        id: "u2",
        parentId: "a1",
        role: "user",
        author: { kind: "owner" },
        text: "more",
        atMs: at(9, 2),
      },
      { id: "a2", parentId: "u2", role: "assistant", text: "final", atMs: at(9, 3) },
    ];

    it("names the parent of a turn in the same day by its item id, at any depth", () => {
      const items = itemsOf(renderConversationDay(opts(opsChat, thread)));
      expect(items.map((item) => item.parent)).toEqual([
        undefined,
        { id: "root" },
        { id: "a1" },
        { id: "u2" },
      ]);
    });

    it("names the other day's document when the parent was written on another day", () => {
      const turnDays = new Map([
        ["root", "2026-07-20"],
        ["a1", "2026-07-20"],
        ["u2", "2026-07-21"],
        ["a2", "2026-07-23"],
      ]);
      const next = renderConversationDay({
        ...opts(opsChat, [{ ...thread[2], atMs: at(0, 5, 21) }], "2026-07-21"),
        turnDays,
      });
      expect(itemsOf(next)[0].parent).toEqual({ id: "a1", externalId: "slack:C012345:2026-07-20" });
      const later = renderConversationDay({
        ...opts(opsChat, [{ ...thread[3], atMs: at(8, 0, 23) }], "2026-07-23"),
        turnDays,
      });
      expect(itemsOf(later)[0].parent).toEqual({
        id: "u2",
        externalId: "slack:C012345:2026-07-21",
      });
      expect(itemsOf(later)[0].parent?.externalId).toBe(
        conversationExternalId(opsChat, "2026-07-21"),
      );
      // A host-local chat's other-day document is keyed with the `local` segment.
      const local = renderConversationDay({
        ...opts(
          { platform: "cli", chatId: "" },
          [{ ...thread[2], atMs: at(0, 5, 21) }],
          "2026-07-21",
        ),
        turnDays,
      });
      expect(itemsOf(local)[0].parent).toEqual({ id: "a1", externalId: "cli:local:2026-07-20" });
    });

    it("prefers the turn in this document over what the day map says", () => {
      const doc = renderConversationDay({
        ...opts(opsChat, thread),
        turnDays: new Map([["root", "2026-07-19"]]),
      });
      expect(itemsOf(doc)[1].parent).toEqual({ id: "root" });
    });

    it("declares no parent it cannot place", () => {
      const oversized = "p".repeat(DOCUMENT_ITEM_LIMITS.idChars + 1);
      const doc = renderConversationDay({
        ...opts(opsChat, [
          { id: "self", parentId: "self", role: "user", text: "one", atMs: at(9, 0) },
          { id: "orphan", parentId: "gone", role: "user", text: "two", atMs: at(9, 1) },
          { id: "stale", parentId: "claimed-today", role: "user", text: "three", atMs: at(9, 2) },
          { id: "long", parentId: oversized, role: "user", text: "four", atMs: at(9, 3) },
          { id: "empty", parentId: "", role: "user", text: "five", atMs: at(9, 4) },
          { parentId: "self", role: "assistant", text: "six", atMs: at(9, 5) },
        ]),
        turnDays: new Map([
          ["claimed-today", "2026-07-20"],
          [oversized, "2026-07-19"],
          ["", "2026-07-19"],
        ]),
      });
      const items = itemsOf(doc);
      expect(items.slice(0, 5).map((item) => item.parent)).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      // A turn without an id of its own can still answer one that has an id.
      expect(items[5].parent).toEqual({ id: "self" });
    });

    it("follows a parent whose own id had to be replaced", () => {
      const doc = renderConversationDay(
        opts(opsChat, [
          { id: "dup", role: "user", text: "one", atMs: at(9, 0) },
          { id: "dup", role: "user", text: "two", atMs: at(9, 0) },
          { id: "reply", parentId: "dup", role: "assistant", text: "three", atMs: at(9, 1) },
        ]),
      );
      const items = itemsOf(doc);
      expect(items[2].parent).toEqual({ id: items[0].id });
    });
  });

  it("stays valid for a very long day", () => {
    const messages: ConversationMessage[] = [];
    for (let index = 0; index < 3_000; index += 1) {
      messages.push({
        role: index % 2 === 0 ? "user" : "assistant",
        text: `turn ${index} 🚀 ${"𝒳".repeat(index % 7)}`,
        atMs: at(0, 0) + Math.floor(index / 4) * 1_000,
      });
    }
    const doc = renderConversationDay(opts(opsChat, messages));
    const items = itemsOf(doc);
    expect(items).toHaveLength(3_000);
    expect(new Set(items.map((item) => item.id)).size).toBe(3_000);
    expect(wordsOf(doc, items[2_999])).toBe(messages[2_999].text);
    expect(readConversationTurns(doc.content, doc.metadata.extra?.conversationTurns)).toHaveLength(
      3_000,
    );
  });
});

describe("platformLabel", () => {
  it("maps known channels and capitalizes unknown ones", () => {
    expect(platformLabel("whatsapp")).toBe("WhatsApp");
    expect(platformLabel("cli")).toBe("CLI");
    expect(platformLabel("mysteryapp")).toBe("Mysteryapp");
  });
});
