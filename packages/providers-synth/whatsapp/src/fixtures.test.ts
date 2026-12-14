// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { SourceId, ProviderId, documentItemsProblem } from "@omnesis/types";

vi.mock("@omnesis/providers-synth-common", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@omnesis/providers-synth-common")>();
  const people = {
    self: { id: "owner", name: "Jamie Lopez" },
    owner: { id: "owner", name: "Jamie Lopez" },
    maya: { id: "maya", name: "Maya Reeves" },
    david: { id: "david", name: "David Lin" },
  };
  const getPerson = (ref: string) => {
    const person = people[ref as keyof typeof people];
    if (!person) throw new Error(`Unknown persona ${ref}`);
    return person;
  };
  const identity = (ref: string) => {
    const person = getPerson(ref);
    return {
      name: person.name,
      emails: [`${person.id}@example.com`],
      phones: person.id === "david" ? [] : [`+1 (555) 010-000${person.id.length}`],
      lids: person.id === "maya" ? ["900100101@lid"] : [],
      isSelf: person.id === "owner",
    };
  };
  return {
    ...actual,
    getPerson,
    resolvePerson: identity,
    personMention: (ref: string, role: string) => ({ ...getPerson(ref), ...identity(ref), role }),
  };
});
import { mapChat } from "./fixtures.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";

const ctx = {
  sourceId: SourceId("whatsapp-messages:fiction@example.com"),
  providerId: ProviderId("whatsapp:fiction@example.com"),
};
const fixture = {
  externalId: "chat-day",
  chatId: "group",
  chatTitle: "Weekend plans",
  date: "2026-10-03",
  counterparty: "maya",
  messages: [
    { from: "self", at: "2026-10-03T10:00:00Z", text: "Which day?" },
    { from: "maya", at: "2026-10-03T10:01:00Z", text: "Saturday." },
    { from: "david", at: "2026-10-03T10:02:00Z", text: "Correction: Sunday." },
  ],
};
const first = (result: ReturnType<typeof mapChat>) => (Array.isArray(result) ? result[0]! : result);

describe("synthetic conversation identity", () => {
  test("group speakers and all participants resolve through cast once", () => {
    const doc = first(
      mapChat({ ...fixture, participants: ["owner", "maya", "maya", "david"] }, ctx),
    );
    expect(doc.content).toContain("You: Which day?");
    expect(doc.content).toContain("Maya Reeves: Saturday.");
    expect(doc.content).toContain("David Lin: Correction: Sunday.");
    expect(doc.metadata.people?.map((person) => person.name)).toEqual([
      "Jamie Lopez",
      "Maya Reeves",
      "David Lin",
    ]);
  });
  test("a day carries its chat at the path the real source declares for filters", () => {
    expect(first(mapChat(fixture, ctx)).metadata.extra?.chatJid).toBe("group");
  });
  test("legacy conversations retain their chat-title speaker and counterpart", () => {
    const doc = first(mapChat(fixture, ctx));
    expect(doc.content).toContain("Weekend plans: Saturday.");
    expect(doc.metadata.people?.map((person) => person.name)).toEqual([
      "Jamie Lopez",
      "Maya Reeves",
    ]);
  });
  test("undeclared group sender is included, but unknown cast sender fails loudly", () => {
    expect(
      first(mapChat({ ...fixture, participants: ["maya"] }, ctx)).metadata.people,
    ).toHaveLength(3);
    expect(() =>
      mapChat(
        {
          ...fixture,
          participants: ["maya"],
          messages: [{ from: "missing", at: "2026-10-03T10:00:00Z", text: "Hello" }],
        },
        ctx,
      ),
    ).toThrow("Unknown persona");
  });
});

describe("synthetic conversation items", () => {
  const group = { ...fixture, participants: ["maya", "david"] };
  type Entry = Parameters<typeof mapChat>[0];
  const itemsOf = (doc: DocumentInput): DocumentItem[] => {
    expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
    return doc.items!.items;
  };
  const words = (doc: DocumentInput, item: DocumentItem): string | undefined =>
    item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd);
  const shown = (doc: DocumentInput, item: DocumentItem): string =>
    doc.content.slice(item.start, item.end);

  test("a plain day's body is its title and one line per message", () => {
    expect(first(mapChat(group, ctx)).content).toBe(
      "# Weekend plans — 2026-10-03\n\n" +
        "[10:00] You: Which day?\n[10:01] Maya Reeves: Saturday.\n[10:02] David Lin: Correction: Sunday.",
    );
    expect(first(mapChat(fixture, ctx)).content).toBe(
      "# Weekend plans — 2026-10-03\n\n" +
        "[10:00] You: Which day?\n[10:01] Weekend plans: Saturday.\n[10:02] Weekend plans: Correction: Sunday.",
    );
  });

  test("one item per message: words, time, and an id taken from the entry when none is given", () => {
    const doc = first(mapChat(group, ctx));
    const items = itemsOf(doc);
    expect(items.map((item) => item.id)).toEqual([
      "group:chat-day#1",
      "group:chat-day#2",
      "group:chat-day#3",
    ]);
    expect(items.map((item) => words(doc, item))).toEqual([
      "Which day?",
      "Saturday.",
      "Correction: Sunday.",
    ]);
    expect(items.map((item) => item.at)).toEqual(group.messages.map((message) => message.at));
    expect(shown(doc, items[1]!)).toBe("[10:01] Maya Reeves: Saturday.");
  });

  test("an author carries the identifiers of that person's participant entry", () => {
    const doc = first(mapChat(group, ctx));
    const [own, maya, david] = itemsOf(doc);
    expect(own!.author).toEqual({
      name: "You",
      identifiers: [
        { kind: "email", value: "owner@example.com" },
        { kind: "phone", value: "+1 (555) 010-0005" },
      ],
      isSelf: true,
    });
    expect(own!.flags).toEqual(["fromSelf"]);
    expect(maya!.author).toEqual({
      name: "Maya Reeves",
      identifiers: [
        { kind: "email", value: "maya@example.com" },
        { kind: "phone", value: "+1 (555) 010-0004" },
        { kind: "lid", value: "900100101@lid" },
      ],
    });
    expect(maya!.flags).toBeUndefined();
    expect(david!.author?.identifiers).toEqual([{ kind: "email", value: "david@example.com" }]);
    const people = doc.metadata.people!;
    for (const [item, name] of [
      [own!, "Jamie Lopez"],
      [maya!, "Maya Reeves"],
      [david!, "David Lin"],
    ] as const) {
      const entry = people.find((person) => person.name === name)!;
      expect(item.author?.identifiers).toEqual([
        ...(entry.emails ?? []).map((value) => ({ kind: "email", value })),
        ...(entry.phones ?? []).map((value) => ({ kind: "phone", value })),
        ...(entry.lids ?? []).map((value) => ({ kind: "lid", value })),
      ]);
    }
  });

  test("without a roster every incoming message is the counterparty's, under the chat's title", () => {
    const doc = first(mapChat(fixture, ctx));
    const [, second, third] = itemsOf(doc);
    for (const item of [second!, third!]) {
      expect(item.author?.name).toBe("Weekend plans");
      expect(item.author?.identifiers?.[0]).toEqual({ kind: "email", value: "maya@example.com" });
    }
  });

  const rich: Entry = {
    ...group,
    messages: [
      { id: "q", from: "self", at: "2026-10-03T10:00:00Z", text: "Which day?\nAnd where?" },
      { id: "a", from: "maya", at: "2026-10-03T10:01:00Z", text: "Saturday 🌊", replyTo: "q" },
      {
        id: "m",
        from: "david",
        at: "2026-10-03T10:02:00Z",
        text: "@Jamie 日曜日 الأحد",
        mentionsSelf: true,
        edited: true,
      },
      { id: "x", from: "david", at: "2026-10-03T10:03:00Z", text: "wrong chat", deleted: true },
      {
        id: "s",
        from: "self",
        at: "2026-10-03T10:04:00Z",
        text: "Maya changed the icon",
        system: true,
      },
      {
        id: "v",
        from: "maya",
        at: "2026-10-03T10:05:00Z",
        text: "running five minutes late",
        media: { kind: "voice", seconds: 75 },
      },
      {
        id: "i",
        from: "david",
        at: "2026-10-03T10:06:00Z",
        text: "the map",
        media: { kind: "image", filename: "map.jpg" },
      },
      {
        id: "d",
        from: "david",
        at: "2026-10-03T10:07:00Z",
        text: "",
        media: { kind: "document", filename: "tickets.pdf" },
      },
      { id: "o", from: "maya", at: "2026-10-03T10:08:00Z", text: "what was it?", replyTo: "x" },
    ],
  };

  test("replies, mentions, edits, media, system lines and deletions", () => {
    const doc = first(mapChat(rich, ctx));
    expect(doc.content).toBe(
      [
        "# Weekend plans — 2026-10-03",
        "",
        "[10:00] You: Which day?\nAnd where?",
        "> _You: Which day?_",
        "[10:01] Maya Reeves: Saturday 🌊",
        "[10:02] David Lin: @Jamie 日曜日 الأحد",
        "[10:04] _Maya changed the icon_",
        "[10:05] Maya Reeves: [Voice note, 1:15]: running five minutes late",
        "[10:06] David Lin: [Image: map.jpg] the map",
        "[10:07] David Lin: [Document: tickets.pdf]",
        "> _David Lin: wrong chat_",
        "[10:08] Maya Reeves: what was it?",
      ].join("\n"),
    );
    const items = itemsOf(doc);
    expect(items.map((item) => item.id)).toEqual(
      ["q", "a", "m", "s", "v", "i", "d", "o"].map((id) => `group:${id}`),
    );
    expect(items.map((item) => words(doc, item))).toEqual([
      "Which day?\nAnd where?",
      "Saturday 🌊",
      "@Jamie 日曜日 الأحد",
      undefined,
      "running five minutes late",
      "the map",
      undefined,
      "what was it?",
    ]);
    expect(items.map((item) => item.flags)).toEqual([
      ["fromSelf"],
      ["repliesToSelf"],
      ["mentionsSelf", "edited"],
      ["system"],
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    // A same-day reply names its parent by id; a reply to a deleted message names none.
    expect(items[1]!.parent).toEqual({ id: "group:q" });
    expect(items[7]!.parent).toBeUndefined();
    expect(shown(doc, items[1]!)).toBe("> _You: Which day?_\n[10:01] Maya Reeves: Saturday 🌊");
    expect(items[3]!.author).toBeUndefined();
    expect(doc.metadata.extra?.messageCount).toBe(8);
    expect(doc.sourceUpdatedAt).toBe("2026-10-03T10:08:00Z");
    // The deleted message's sender still spoke that day through other messages;
    // the system line adds nobody.
    expect(doc.metadata.people?.map((person) => person.name)).toEqual([
      "Jamie Lopez",
      "Maya Reeves",
      "David Lin",
    ]);
  });

  test("a reply to a message of another day names that day's document", () => {
    const next: Entry = {
      ...group,
      externalId: "chat-day-2",
      date: "2026-10-04",
      messages: [
        { id: "n1", from: "david", at: "2026-10-04T08:00:00Z", text: "Sunday then", replyTo: "q" },
        { id: "n2", from: "self", at: "2026-10-04T08:01:00Z", text: "Yes", replyTo: "n1" },
      ],
    };
    const elsewhere: Entry = {
      ...next,
      externalId: "other-chat-day",
      chatId: "other",
      messages: [{ id: "q", from: "maya", at: "2026-10-04T09:00:00Z", text: "unrelated" }],
    };
    const entries = [rich, elsewhere, next];
    const doc = first(mapChat(next, ctx, entries));
    const [crossDay, sameDay] = itemsOf(doc);
    expect(crossDay!.parent).toEqual({ id: "group:q", externalId: "chat-day" });
    expect(crossDay!.flags).toEqual(["repliesToSelf"]);
    expect(sameDay!.parent).toEqual({ id: "group:n1" });
    expect(sameDay!.flags).toEqual(["fromSelf"]);
    // The same id in another chat is a different message.
    const other = first(mapChat(elsewhere, ctx, entries));
    expect(itemsOf(other)[0]!.id).toBe("other:q");
  });

  test("a reply to an id no day of the chat declares fails loudly", () => {
    const broken: Entry = {
      ...group,
      messages: [{ from: "maya", at: "2026-10-03T10:00:00Z", text: "hm", replyTo: "nowhere" }],
    };
    expect(() => mapChat(broken, ctx)).toThrow("replies to unknown id nowhere");
    // A message without an id of its own cannot be replied to either.
    const positional: Entry = {
      ...group,
      messages: [
        { from: "maya", at: "2026-10-03T10:00:00Z", text: "first" },
        { from: "david", at: "2026-10-03T10:01:00Z", text: "second", replyTo: "chat-day#1" },
      ],
    };
    expect(() => mapChat(positional, ctx)).toThrow("replies to unknown id");
    // Nor can a message be its own parent.
    const circular: Entry = {
      ...group,
      messages: [
        { id: "loop", from: "maya", at: "2026-10-03T10:00:00Z", text: "hm", replyTo: "loop" },
      ],
    };
    expect(() => mapChat(circular, ctx)).toThrow("message loop replies to itself");
  });

  test("two messages declaring one id in a day fail loudly", () => {
    const dup: Entry = {
      ...group,
      messages: [
        { id: "same", from: "maya", at: "2026-10-03T10:00:00Z", text: "a" },
        { id: "same", from: "david", at: "2026-10-03T10:01:00Z", text: "b" },
      ],
    };
    expect(() => mapChat(dup, ctx)).toThrow("written twice");
  });

  test("an edit changes the fingerprint and nothing else about the item", () => {
    const before = itemsOf(first(mapChat(group, ctx)))[1]!;
    const edited: Entry = {
      ...group,
      messages: group.messages.map((message, index) =>
        index === 1 ? { ...message, text: "Saturday, 9am.", edited: true } : message,
      ),
    };
    const after = itemsOf(first(mapChat(edited, ctx)))[1]!;
    expect(after.id).toBe(before.id);
    expect(after.fingerprint).not.toBe(before.fingerprint);
    expect(after.flags).toEqual(["edited"]);
  });

  test("attachment markers follow the last item and the child documents declare no items", () => {
    const result = mapChat(
      {
        ...group,
        attachments: [
          { filename: "plan.pdf", mimeType: "application/pdf", sizeBytes: 10, extractedText: "x" },
        ],
      },
      ctx,
    );
    expect(Array.isArray(result)).toBe(true);
    const [parent, child] = result as DocumentInput[];
    const items = itemsOf(parent!);
    expect(items).toHaveLength(3);
    expect(parent!.content.slice(items[2]!.end)).toContain("plan.pdf");
    expect(child!.items).toBeUndefined();
  });

  test("a day whose every message was deleted has a title and no items", () => {
    const doc = first(
      mapChat(
        {
          ...group,
          messages: [{ from: "maya", at: "2026-10-03T10:00:00Z", text: "gone", deleted: true }],
        },
        ctx,
      ),
    );
    expect(doc.content).toBe("# Weekend plans — 2026-10-03\n");
    expect(doc.items).toEqual({ version: 1, items: [] });
    expect(doc.metadata.extra?.messageCount).toBe(0);
  });
});
