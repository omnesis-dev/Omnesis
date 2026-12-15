// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { describe, it, expect } from "vitest";
import {
  ProviderId,
  SourceId,
  documentContinuationProblem,
  documentItemsProblem,
} from "@omnesis/types";
import { normalizeDay, MAX_CONTENT_CHARS, messageDay } from "./normalizer.js";
import { CHANNEL, IDENTITY } from "./fake-slack.js";
import { slackTs } from "./types.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";
import type { Message, SlackUser } from "./types.js";

const ids = {
  providerId: ProviderId("slack:TEXAMPLE-USELF00"),
  sourceId: SourceId("slack:TEXAMPLE-USELF00"),
};
const at = (iso: string): string => slackTs(Date.parse(iso));
const USERS: SlackUser[] = [
  {
    id: "USELF00",
    name: "alex",
    profile: { display_name: "Alex Example", email: "Alex@Example.com" },
  },
  { id: "UOTHER0", name: "river", profile: { display_name: "River Example" } },
  { id: "UEMOJI0", name: "zo", profile: { display_name: "Zoë 🌊 Quill" } },
  { id: "UBOT000", name: "deploybot", is_bot: true, profile: { real_name: "Deploy Bot" } },
];
const render = (day: string, messages: Message[], users: SlackUser[] = USERS): DocumentInput[] =>
  normalizeDay(CHANNEL, day, messages, users, IDENTITY, ids);
const one = (day: string, messages: Message[], users: SlackUser[] = USERS): DocumentInput => {
  const docs = render(day, messages, users);
  expect(docs).toHaveLength(1);
  return docs[0];
};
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

describe("daily Slack normalizer", () => {
  it("renders a day's body exactly as a root, its same-day reply, a file and an edit read", () => {
    const root = at("2026-05-19T10:00:00Z");
    const reply = at("2026-05-19T10:05:00Z");
    const doc = one("2026-05-19", [
      {
        ts: reply,
        thread_ts: root,
        text: "Reply",
        user: "USELF00",
        files: [{ name: "example.txt", permalink: "https://example.com/file" }, {}],
        edited: { ts: at("2026-05-19T10:06:00Z") },
      },
      { ts: root, text: "Hello <@USELF00>", user: "UOTHER0" },
    ]);
    sound([doc]);
    expect(doc.content).toBe(
      "# Example Workshop · workshop — 2026-05-19\n\n" +
        "**2026-05-19T10:00:00.000Z** River Example: Hello @Alex Example\n\n" +
        "  ↳ **2026-05-19T10:05:00.000Z** Alex Example: Reply [File: example.txt — https://example.com/file] [File: file] _(edited)_",
    );
    expect(doc.externalId).toBe("CEXAMPLE:2026-05-19");
    expect(doc.title).toBe("Example Workshop · workshop — 2026-05-19");
    expect(doc.continuation).toEqual({ of: "CEXAMPLE:2026-05-19", part: 1, parts: 1 });
    expect(doc.metadata.people).toEqual([
      { name: "River Example", role: "participant", lids: ["slack:TEXAMPLE-UOTHER0"] },
      {
        name: "Alex Example",
        role: "participant",
        lids: ["slack:TEXAMPLE-USELF00"],
        emails: ["alex@example.com"],
        isSelf: true,
      },
      {
        name: "Alex Example",
        role: "mentioned",
        lids: ["slack:TEXAMPLE-USELF00"],
        emails: ["alex@example.com"],
        isSelf: true,
      },
    ]);
    expect(doc.metadata.sourceUrl).toBe(
      `https://example-workshop.slack.com/archives/CEXAMPLE/p${root.replace(".", "")}`,
    );
    expect(doc.metadata.extra).toMatchObject({
      messageCount: 2,
      conversationKind: "channel",
      isGroup: true,
    });
  });
  it("records someone who both posted and was mentioned under each role, once", () => {
    const doc = one("2026-05-19", [
      { ts: at("2026-05-19T09:00:00Z"), text: "Morning", user: "USELF00" },
      {
        ts: at("2026-05-19T09:05:00Z"),
        text: "Could <@USELF00> and <@UOTHER0> look?",
        user: "UOTHER0",
      },
      { ts: at("2026-05-19T09:10:00Z"), text: "Again <@USELF00>, <!channel>", user: "UOTHER0" },
    ]);
    sound([doc]);
    expect(doc.metadata.people?.map((p) => [p.lids?.[0], p.role, p.isSelf ?? false])).toEqual([
      ["slack:TEXAMPLE-USELF00", "participant", true],
      ["slack:TEXAMPLE-UOTHER0", "participant", false],
      ["slack:TEXAMPLE-USELF00", "mentioned", true],
      ["slack:TEXAMPLE-UOTHER0", "mentioned", false],
    ]);
    expect(doc.metadata.extra).toMatchObject({ participants: ["Alex Example", "River Example"] });
    expect(items(doc).map((item) => words(doc, item))).toEqual([
      "Morning",
      "Could @Alex Example and @River Example look?",
      "Again @Alex Example, <!channel>",
    ]);
  });

  it("declares one item per message with its id, time, author, flags, parent and exact words", () => {
    const root = at("2026-05-19T10:00:00Z");
    const reply = at("2026-05-19T10:05:00Z");
    const doc = one("2026-05-19", [
      { ts: root, text: "Hello <@USELF00>", user: "UOTHER0" },
      {
        ts: reply,
        thread_ts: root,
        text: "Reply",
        user: "USELF00",
        files: [{ name: "example.txt" }],
        edited: { ts: at("2026-05-19T10:06:00Z") },
      },
    ]);
    sound([doc]);
    const [first, second] = items(doc);
    expect(first).toMatchObject({
      id: `CEXAMPLE:${root}`,
      at: "2026-05-19T10:00:00.000Z",
      author: {
        name: "River Example",
        identifiers: [{ kind: "lid", value: "slack:TEXAMPLE-UOTHER0" }],
      },
      flags: ["mentionsSelf"],
    });
    expect(first).not.toHaveProperty("parent");
    expect(first.author).not.toHaveProperty("isSelf");
    expect(shown(doc, first)).toBe(
      "**2026-05-19T10:00:00.000Z** River Example: Hello @Alex Example",
    );
    expect(words(doc, first)).toBe("Hello @Alex Example");
    expect(second).toMatchObject({
      id: `CEXAMPLE:${reply}`,
      at: "2026-05-19T10:05:00.000Z",
      author: {
        name: "Alex Example",
        isSelf: true,
        identifiers: [
          { kind: "email", value: "alex@example.com" },
          { kind: "lid", value: "slack:TEXAMPLE-USELF00" },
        ],
      },
      flags: ["fromSelf", "edited"],
      parent: { id: `CEXAMPLE:${root}` },
    });
    expect(second.parent).not.toHaveProperty("externalId");
    expect(shown(doc, second)).toBe(
      "  ↳ **2026-05-19T10:05:00.000Z** Alex Example: Reply [File: example.txt] _(edited)_",
    );
    expect(words(doc, second)).toBe("Reply");
  });

  it("gives an author exactly the identifiers the document's people entry carries", () => {
    const doc = one("2026-05-19", [
      { ts: at("2026-05-19T10:00:00Z"), text: "One", user: "USELF00" },
      { ts: at("2026-05-19T10:01:00Z"), text: "Two", user: "UOTHER0" },
      { ts: at("2026-05-19T10:02:00Z"), text: "Three", user: "UGUEST0" },
    ]);
    sound([doc]);
    const people = doc.metadata.people!;
    items(doc).forEach((item, index) => {
      const person = people[index];
      expect(item.author?.identifiers).toEqual([
        ...(person.emails ?? []).map((value) => ({ kind: "email", value })),
        ...(person.lids ?? []).map((value) => ({ kind: "lid", value })),
      ]);
    });
    // Someone the workspace listing does not know is still named in the body and by their id.
    expect(items(doc)[2].author).toEqual({
      name: "Slack participant",
      identifiers: [{ kind: "lid", value: "slack:TEXAMPLE-UGUEST0" }],
    });
    expect(people[2]).not.toHaveProperty("name");
  });

  it("flags app and bot posts as automated and never resolves them to a person", () => {
    const doc = one("2026-05-19", [
      { ts: at("2026-05-19T10:00:00Z"), text: "Deploy finished", user: "UBOT000" },
      {
        ts: at("2026-05-19T10:01:00Z"),
        text: "Build 42 passed",
        subtype: "bot_message",
        bot_id: "BEXAMPLE",
      },
      {
        ts: at("2026-05-19T10:02:00Z"),
        text: "Posted by an app as me",
        user: "USELF00",
        bot_id: "BEXAMPLE",
      },
      { ts: at("2026-05-19T10:03:00Z"), text: "A person", user: "UOTHER0" },
    ]);
    sound([doc]);
    const [botUser, bare, asUser, human] = items(doc);
    expect(botUser).toMatchObject({
      author: { name: "Deploy Bot", kind: "agent" },
      flags: ["automated"],
    });
    expect(botUser.author).not.toHaveProperty("identifiers");
    expect(shown(doc, bare)).toBe("**2026-05-19T10:01:00.000Z** Slack: Build 42 passed");
    expect(bare).toMatchObject({ author: { name: "Slack", kind: "agent" }, flags: ["automated"] });
    expect(asUser).toMatchObject({
      author: { name: "Alex Example", isSelf: true },
      flags: ["fromSelf", "automated"],
    });
    expect(asUser.author).not.toHaveProperty("kind");
    expect(human).not.toHaveProperty("flags");
    // A bot is nobody: only the people are listed.
    expect(doc.metadata.people!.map((p) => p.name)).toEqual(["Alex Example", "River Example"]);
  });

  it("renders a post with no user and no bot marker under the Slack label, unflagged", () => {
    const doc = one("2026-05-19", [{ ts: at("2026-05-19T10:00:00Z"), text: "Topic set" }]);
    sound([doc]);
    expect(doc.content).toBe(
      "# Example Workshop · workshop — 2026-05-19\n\n**2026-05-19T10:00:00.000Z** Slack: Topic set",
    );
    expect(items(doc)[0]).not.toHaveProperty("flags");
    expect(items(doc)[0].author).toEqual({ name: "Slack", kind: "agent" });
  });

  it("keeps the words range on the rewritten text through emoji names, CJK and right-to-left text", () => {
    const texts = [
      "ping <@UEMOJI0> and <@USELF00>! 🎉",
      "<@UEMOJI0>",
      "会議は三時です <@UEMOJI0> よろしく",
      "שלום <@UOTHER0> مرحبا بالعالم",
      "👩‍👩‍👧‍👦 family\nsecond line\n\nthird paragraph",
      "  padded  ",
    ];
    const doc = one(
      "2026-05-19",
      texts.map((text, index) => ({
        ts: at(`2026-05-19T10:0${index}:00Z`),
        text,
        user: index % 2 ? "UEMOJI0" : "UOTHER0",
      })),
    );
    sound([doc]);
    expect(items(doc).map((item) => words(doc, item))).toEqual([
      "ping @Zoë 🌊 Quill and @Alex Example! 🎉",
      "@Zoë 🌊 Quill",
      "会議は三時です @Zoë 🌊 Quill よろしく",
      "שלום @River Example مرحبا بالعالم",
      "👩‍👩‍👧‍👦 family\nsecond line\n\nthird paragraph",
      "  padded  ",
    ]);
    expect(shown(doc, items(doc)[1])).toBe(
      "**2026-05-19T10:01:00.000Z** Zoë 🌊 Quill: @Zoë 🌊 Quill",
    );
    expect(items(doc).map((item) => item.flags)).toEqual([
      ["mentionsSelf"],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(doc.metadata.people).toEqual(
      expect.arrayContaining([expect.objectContaining({ role: "mentioned", isSelf: true })]),
    );
  });

  it("declares no words for a message that is only a file, and keeps markers out of the words", () => {
    const doc = one("2026-05-19", [
      { ts: at("2026-05-19T10:00:00Z"), text: "", user: "UOTHER0", files: [{ name: "plan.pdf" }] },
      {
        ts: at("2026-05-19T10:01:00Z"),
        text: "",
        user: "UOTHER0",
        edited: { ts: at("2026-05-19T10:02:00Z") },
      },
    ]);
    sound([doc]);
    const [file, blank] = items(doc);
    expect(shown(doc, file)).toBe("**2026-05-19T10:00:00.000Z** River Example:  [File: plan.pdf]");
    expect(file).not.toHaveProperty("textStart");
    expect(file).not.toHaveProperty("textEnd");
    expect(shown(doc, blank)).toBe("**2026-05-19T10:01:00.000Z** River Example:  _(edited)_");
    expect(blank).not.toHaveProperty("textStart");
    expect(blank.flags).toEqual(["edited"]);
  });

  it("files a reply under the day it was written, pointing at its root in the other document", () => {
    const root = at("2026-05-18T10:00:00Z");
    const sameDay = at("2026-05-18T11:00:00Z");
    const late = at("2026-05-20T09:00:00Z");
    const later = at("2026-05-20T09:30:00Z");
    const unrelated = at("2026-05-20T08:00:00Z");
    const thread: Message[] = [
      { ts: root, text: "Who can review <@UOTHER0>'s plan?\nDetails below", user: "USELF00" },
      { ts: sameDay, thread_ts: root, text: "Looking", user: "UOTHER0" },
      { ts: late, thread_ts: root, text: "Done, see notes", user: "UOTHER0" },
      { ts: later, thread_ts: root, text: "Thanks", user: "UEMOJI0" },
      { ts: unrelated, text: "Morning", user: "UEMOJI0" },
    ];
    const first = one("2026-05-18", thread);
    const second = one("2026-05-20", thread);
    sound([first, second]);
    expect(render("2026-05-19", thread)).toEqual([]);
    expect(first.content).toBe(
      "# Example Workshop · workshop — 2026-05-18\n\n" +
        "**2026-05-18T10:00:00.000Z** Alex Example: Who can review @River Example's plan?\nDetails below\n\n" +
        "  ↳ **2026-05-18T11:00:00.000Z** River Example: Looking",
    );
    expect(second.content).toBe(
      "# Example Workshop · workshop — 2026-05-20\n\n" +
        "**2026-05-20T08:00:00.000Z** Zoë 🌊 Quill: Morning\n\n" +
        "> _Alex Example: Who can review @River Example's plan?_\n" +
        "  ↳ **2026-05-20T09:00:00.000Z** River Example: Done, see notes\n\n" +
        "  ↳ **2026-05-20T09:30:00.000Z** Zoë 🌊 Quill: Thanks",
    );
    const [, lateItem, laterItem] = items(second);
    for (const item of [lateItem, laterItem]) {
      expect(item.parent).toEqual({ id: `CEXAMPLE:${root}`, externalId: "CEXAMPLE:2026-05-18" });
      expect(item.flags).toEqual(["repliesToSelf"]);
    }
    // The quoted root is shown with the reply but is not the reply's words.
    expect(shown(second, lateItem)).toBe(
      "> _Alex Example: Who can review @River Example's plan?_\n  ↳ **2026-05-20T09:00:00.000Z** River Example: Done, see notes",
    );
    expect(words(second, lateItem)).toBe("Done, see notes");
    expect(words(second, laterItem)).toBe("Thanks");
    expect(items(first)[1]).toMatchObject({
      parent: { id: `CEXAMPLE:${root}` },
      flags: ["repliesToSelf"],
    });
    expect(items(first)[1].parent).not.toHaveProperty("externalId");
    // No message is an item of two documents.
    const everywhere = [...items(first), ...items(second)].map((item) => item.id);
    expect(new Set(everywhere).size).toBe(everywhere.length);
    expect(everywhere.sort()).toEqual(thread.map((m) => `CEXAMPLE:${m.ts}`).sort());
    // The quoted author did not write on the later day.
    expect(second.metadata.people!.map((p) => p.name)).toEqual(["Zoë 🌊 Quill", "River Example"]);
    expect(second.metadata.sourceUrl).toBe(
      `https://example-workshop.slack.com/archives/CEXAMPLE/p${unrelated.replace(".", "")}`,
    );
  });

  it("links a day of only late replies to the reply inside its thread, and bounds the quote", () => {
    const root = at("2026-05-18T10:00:00Z");
    const reply = at("2026-05-19T10:00:00Z");
    const long = "🌊".repeat(250);
    const doc = one("2026-05-19", [
      { ts: root, text: long, user: "UOTHER0" },
      { ts: reply, thread_ts: root, text: "Reply", user: "USELF00" },
    ]);
    sound([doc]);
    expect(doc.content).toBe(
      "# Example Workshop · workshop — 2026-05-19\n\n" +
        `> _River Example: ${"🌊".repeat(200)}…_\n` +
        "  ↳ **2026-05-19T10:00:00.000Z** Alex Example: Reply",
    );
    expect(doc.metadata.sourceUrl).toBe(
      `https://example-workshop.slack.com/archives/CEXAMPLE/p${reply.replace(".", "")}?thread_ts=${root}&cid=CEXAMPLE`,
    );
    expect(items(doc)[0].flags).toEqual(["fromSelf"]);
  });

  it("renders a reply whose root is unknown without a quote and without a parent", () => {
    const root = at("2026-05-18T10:00:00Z");
    const sameDayRoot = at("2026-05-19T08:00:00Z");
    const doc = one("2026-05-19", [
      { ts: at("2026-05-19T10:00:00Z"), thread_ts: root, text: "Orphan", user: "USELF00" },
      { ts: at("2026-05-19T11:00:00Z"), thread_ts: sameDayRoot, text: "Rootless", user: "UOTHER0" },
    ]);
    sound([doc]);
    expect(doc.content).toBe(
      "# Example Workshop · workshop — 2026-05-19\n\n" +
        "  ↳ **2026-05-19T10:00:00.000Z** Alex Example: Orphan\n\n" +
        "  ↳ **2026-05-19T11:00:00.000Z** River Example: Rootless",
    );
    // Neither root is a message this source knows, so neither is named as an item.
    expect(root).not.toBe(sameDayRoot);
    expect(items(doc).map((item) => item.parent)).toEqual([undefined, undefined]);
    expect(items(doc).map((item) => item.flags)).toEqual([["fromSelf"], undefined]);
  });

  it("uses an empty-text root's placeholder in the quote", () => {
    const root = at("2026-05-18T10:00:00Z");
    const doc = one("2026-05-19", [
      { ts: root, text: "", user: "UOTHER0", files: [{ name: "a.png" }] },
      { ts: at("2026-05-19T10:00:00Z"), thread_ts: root, text: "Nice", user: "USELF00" },
    ]);
    sound([doc]);
    expect(doc.content).toContain("> _River Example: …_\n  ↳ ");
  });

  it("changes only offsets when a person is renamed, and only the fingerprint's item when words change", () => {
    const messages: Message[] = [
      { ts: at("2026-05-19T10:00:00Z"), text: "First <@UOTHER0>", user: "UOTHER0" },
      { ts: at("2026-05-19T10:01:00Z"), text: "Second", user: "USELF00" },
    ];
    const before = one("2026-05-19", messages);
    const renamed = one(
      "2026-05-19",
      messages,
      USERS.map((u) =>
        u.id === "UOTHER0" ? { ...u, profile: { display_name: "River 🛶 Example-Longname" } } : u,
      ),
    );
    sound([before, renamed]);
    const stable = (doc: DocumentInput) =>
      items(doc).map(({ id, at: time, fingerprint, flags, parent }) => ({
        id,
        time,
        fingerprint,
        flags,
        parent,
      }));
    expect(stable(renamed)).toEqual(stable(before));
    expect(renamed.content).not.toBe(before.content);
    expect(items(renamed)[1].start).toBeGreaterThan(items(before)[1].start);
    expect(words(renamed, items(renamed)[0])).toBe("First @River 🛶 Example-Longname");
    expect(words(renamed, items(renamed)[1])).toBe("Second");

    const edited = one("2026-05-19", [
      messages[0],
      { ...messages[1], text: "Second, revised", edited: { ts: at("2026-05-19T10:05:00Z") } },
    ]);
    sound([edited]);
    expect(items(edited)[0].fingerprint).toBe(items(before)[0].fingerprint);
    expect(items(edited)[1].fingerprint).not.toBe(items(before)[1].fingerprint);
    expect(items(edited)[1].flags).toEqual(["fromSelf", "edited"]);
    expect(items(edited)[1].id).toBe(items(before)[1].id);
  });

  it("drops a deleted message's item and leaves every other id alone", () => {
    const messages: Message[] = [0, 1, 2].map((n) => ({
      ts: at(`2026-05-19T10:0${n}:00Z`),
      text: `Message ${n}`,
      user: "UOTHER0",
    }));
    const before = one("2026-05-19", messages);
    const after = one("2026-05-19", [messages[0], messages[2]]);
    sound([before, after]);
    expect(items(after).map((item) => item.id)).toEqual([items(before)[0].id, items(before)[2].id]);
    expect(items(after)[1].fingerprint).toBe(items(before)[2].fingerprint);
  });

  it("renders the same day whatever order messages arrive in, and a repeated message once", () => {
    const root = at("2026-05-19T10:00:00Z");
    const messages: Message[] = [
      { ts: root, text: "Root", user: "UOTHER0" },
      { ts: at("2026-05-19T10:01:00Z"), text: "Other root", user: "USELF00" },
      { ts: at("2026-05-19T10:02:00Z"), thread_ts: root, text: "Reply", user: "USELF00" },
    ];
    const ordered = one("2026-05-19", messages);
    const shuffled = one("2026-05-19", [messages[2], messages[1], messages[0], messages[2]]);
    sound([ordered, shuffled]);
    expect(shuffled).toEqual(ordered);
    expect(ordered.content.indexOf("Reply")).toBeLessThan(ordered.content.indexOf("Other root"));
  });

  it("carries only the source identity, not the connection mode, as document fields", () => {
    const [doc] = normalizeDay(
      CHANNEL,
      "2026-05-19",
      [{ ts: "1779184800.000000", user: "UOTHER0", text: "Session example" }],
      [],
      IDENTITY,
      { ...ids, session: true },
    );
    expect(doc).not.toHaveProperty("session");
    expect(doc).toMatchObject({ providerId: ids.providerId, sourceId: ids.sourceId });
    expect(doc.metadata.extra).toMatchObject({ connectionMode: "session" });
  });

  it("returns no document for an empty confirmed day or a day nobody wrote on", () => {
    expect(render("2026-05-19", [])).toEqual([]);
    expect(
      render("2026-05-19", [{ ts: at("2026-05-18T23:59:59Z"), text: "Before", user: "UOTHER0" }]),
    ).toEqual([]);
    expect(messageDay(at("2026-05-18T23:59:59Z"))).toBe("2026-05-18");
    expect(messageDay(at("2026-05-19T00:00:00Z"))).toBe("2026-05-19");
  });

  it("exposes who spoke last and the exact thread and channel identifiers", () => {
    const root = at("2026-05-19T10:00:00Z");
    const other = at("2026-05-19T10:05:00Z");
    const mine = at("2026-05-19T10:10:00Z");
    const later = at("2026-05-19T11:00:00Z");
    const extra = one("2026-05-19", [
      { ts: root, text: "Question", user: "UOTHER0" },
      { ts: other, thread_ts: root, text: "More", user: "UOTHER0" },
      { ts: mine, thread_ts: root, text: "Answer", user: "USELF00" },
      { ts: later, text: "Unrelated", user: "UOTHER0" },
    ]).metadata.extra!;
    expect(extra).toMatchObject({
      direction: "sent",
      selfMessageCount: 1,
      lastMessageFromSelf: false,
      lastSelfMessageAt: "2026-05-19T10:10:00.000Z",
      workspaceId: "TEXAMPLE",
      channelId: "CEXAMPLE",
      threadTs: [root, later],
      unansweredThreadTs: [later],
      latestTs: later,
    });
  });

  it("is received with no self activity when the owner never spoke", () => {
    const ts = at("2026-05-19T10:00:00Z");
    const extra = one("2026-05-19", [{ ts, text: "Hi", user: "UOTHER0" }]).metadata.extra!;
    expect(extra).toMatchObject({
      direction: "received",
      selfMessageCount: 0,
      unansweredThreadTs: [ts],
    });
    expect(extra).not.toHaveProperty("lastSelfMessageAt");
  });

  it("judges a thread answered by its newest message, on whichever day that was written", () => {
    const root = at("2026-05-18T10:00:00Z");
    const ask = at("2026-05-19T10:00:00Z");
    const answer = at("2026-05-20T10:00:00Z");
    const open: Message[] = [
      { ts: root, text: "Question", user: "UOTHER0" },
      { ts: ask, thread_ts: root, text: "Anyone?", user: "UOTHER0" },
    ];
    const answered: Message[] = [
      ...open,
      { ts: answer, thread_ts: root, text: "Yes", user: "USELF00" },
    ];
    for (const day of ["2026-05-18", "2026-05-19"]) {
      expect(one(day, open).metadata.extra).toMatchObject({
        threadTs: [root],
        unansweredThreadTs: [root],
      });
      expect(one(day, answered).metadata.extra).toMatchObject({
        threadTs: [root],
        unansweredThreadTs: [],
        direction: "received",
        selfMessageCount: 0,
      });
    }
    expect(one("2026-05-20", answered).metadata.extra).toMatchObject({
      threadTs: [root],
      unansweredThreadTs: [],
      messageCount: 1,
      latestTs: answer,
      lastMessageFromSelf: true,
    });
  });

  it("names a DM after the other person, and by id only when they are unknown", () => {
    const dm = { id: "DEXAMPLE", is_im: true, user: "UOTHER0" };
    const messages = [{ ts: "1779184800.000000", user: "UOTHER0", text: "Hi" }];
    const [named] = normalizeDay(
      dm,
      "2026-05-19",
      messages,
      [{ id: "UOTHER0", name: "river", profile: { display_name: "River Example" } }],
      IDENTITY,
      ids,
    );
    expect(named.title).toBe("Example Workshop · River Example — 2026-05-19");
    expect(named.metadata.extra).toMatchObject({ conversationName: "River Example" });
    expect(named.items!.items[0].id).toBe("DEXAMPLE:1779184800.000000");
    const [unknown] = normalizeDay(dm, "2026-05-19", messages, [], IDENTITY, ids);
    expect(unknown.title).toBe("Example Workshop · UOTHER0 — 2026-05-19");
    expect(unknown.metadata.extra).toMatchObject({ conversationName: "UOTHER0" });
  });

  it("leaves the name out of an unknown person's mention", () => {
    const doc = one(
      "2026-05-19",
      [{ ts: "1779184800.000000", user: "UOTHER0", text: "Hi <@UNKNOWN>" }],
      [],
    );
    sound([doc]);
    expect(doc.metadata.people).toHaveLength(2);
    for (const person of doc.metadata.people!) expect(person).not.toHaveProperty("name");
    expect(doc.metadata.extra).toMatchObject({ participants: [] });
    expect(words(doc, items(doc)[0])).toBe("Hi @Slack participant");
  });
});

describe("a Slack day longer than one document", () => {
  const DAY_START = Date.parse("2026-05-19T00:00:00Z");
  /**
   * `count` messages a second apart, each about `size` characters. Every
   * `replyEvery`th answers the first; zero means no threads.
   */
  const busy = (count: number, size: number, replyEvery = 7): Message[] =>
    Array.from({ length: count }, (_, n) => ({
      ts: slackTs(DAY_START + n * 1000),
      user: n % 3 === 0 ? "USELF00" : n % 3 === 1 ? "UOTHER0" : "UEMOJI0",
      text: `Message ${n} 🌊 ${"x".repeat(size)}`,
      ...(replyEvery > 0 && n > 0 && n % replyEvery === 0 ? { thread_ts: slackTs(DAY_START) } : {}),
    }));
  const allItems = (docs: DocumentInput[]): DocumentItem[] => docs.flatMap(items);

  it("continues in further documents instead of cutting or leaving out a message", () => {
    const messages = busy(450, 1000);
    const docs = render("2026-05-19", messages);
    sound(docs);
    expect(docs).toHaveLength(3);
    expect(docs.map((d) => d.externalId)).toEqual([
      "CEXAMPLE:2026-05-19",
      "CEXAMPLE:2026-05-19#part-2",
      "CEXAMPLE:2026-05-19#part-3",
    ]);
    expect(docs.map((d) => d.continuation)).toEqual([
      { of: "CEXAMPLE:2026-05-19", part: 1, parts: 3 },
      { of: "CEXAMPLE:2026-05-19", part: 2, parts: 3 },
      { of: "CEXAMPLE:2026-05-19", part: 3, parts: 3 },
    ]);
    expect(docs.map((d) => d.title)).toEqual([
      "Example Workshop · workshop — 2026-05-19",
      "Example Workshop · workshop — 2026-05-19 (part 2 of 3)",
      "Example Workshop · workshop — 2026-05-19 (part 3 of 3)",
    ]);
    for (const doc of docs) {
      expect(
        doc.content.startsWith(`# ${doc.title}\n\n**2026-05-19T`) ||
          doc.content.startsWith(`# ${doc.title}\n\n  ↳ **`),
      ).toBe(true);
      expect(doc.content.length).toBeLessThanOrEqual(MAX_CONTENT_CHARS);
      expect(doc.content).not.toContain("truncated");
      expect(doc.contentHash).toMatch(/^[0-9a-f]+$/);
    }
    // Every message is an item of exactly one document, whole.
    const everywhere = allItems(docs);
    expect(everywhere.map((item) => item.id).sort()).toEqual(
      messages.map((m) => `CEXAMPLE:${m.ts}`).sort(),
    );
    expect(new Set(everywhere.map((item) => item.id)).size).toBe(messages.length);
    const byId = new Map(messages.map((m) => [`CEXAMPLE:${m.ts}`, m]));
    for (const doc of docs)
      for (const item of items(doc)) expect(words(doc, item)).toBe(byId.get(item.id)!.text);
    // Each document's metadata counts its own messages.
    expect(docs.reduce((sum, d) => sum + Number(d.metadata.extra?.messageCount), 0)).toBe(450);
    expect(docs.reduce((sum, d) => sum + Number(d.metadata.extra?.selfMessageCount), 0)).toBe(150);
    for (const doc of docs) {
      const mine = items(doc).map((item) => byId.get(item.id)!);
      expect(doc.metadata.extra?.latestTs).toBe(
        mine
          .map((m) => m.ts)
          .sort()
          .at(-1),
      );
      expect(doc.sourceCreatedAt).toBe(
        new Date(Number(mine.map((m) => m.ts).sort()[0]) * 1000).toISOString(),
      );
    }
  });

  it("points a reply at the document its root landed in, only when that is another one", () => {
    // Half the day answers the first message, so its thread alone outgrows a document.
    const docs = render("2026-05-19", busy(450, 1000, 2));
    sound(docs);
    expect(docs).toHaveLength(3);
    const rootId = `CEXAMPLE:${slackTs(DAY_START)}`;
    expect(items(docs[0])[0].id).toBe(rootId);
    const replies = (doc: DocumentInput) => items(doc).filter((item) => item.parent);
    expect(replies(docs[0]).length).toBe(items(docs[0]).length - 1);
    for (const item of replies(docs[0])) expect(item.parent).toEqual({ id: rootId });
    expect(replies(docs[1]).length).toBeGreaterThan(0);
    for (const item of docs.slice(1).flatMap(replies))
      expect(item.parent).toEqual({ id: rootId, externalId: "CEXAMPLE:2026-05-19" });
    // A thread's replies of the day follow its root; the other messages come after the thread.
    expect(shown(docs[0], items(docs[0])[1])).toContain("  ↳ **2026-05-19T00:00:02.000Z**");
    expect(replies(docs[2])).toEqual([]);
    expect(docs[1].content.startsWith(`# ${docs[1].title}\n\n  ↳ **2026-05-19T`)).toBe(true);
  });

  it("grows and shrinks the number of documents with the day, keeping every id", () => {
    const messages = busy(450, 1000, 0);
    const two = render("2026-05-19", messages.slice(0, 300));
    const three = render("2026-05-19", messages);
    const single = render("2026-05-19", messages.slice(0, 100));
    sound([...two, ...three, ...single]);
    expect([single.length, two.length, three.length]).toEqual([1, 2, 3]);
    expect(two.map((d) => d.continuation?.parts)).toEqual([2, 2]);
    expect(single[0].continuation).toEqual({ of: "CEXAMPLE:2026-05-19", part: 1, parts: 1 });
    expect(single[0].title).toBe("Example Workshop · workshop — 2026-05-19");
    // The first document of a growing day keeps its body: only later ones are added.
    expect(three[0].content).toBe(two[0].content);
    expect(allItems(two).map((item) => item.id)).toEqual(
      allItems(three)
        .slice(0, 300)
        .map((item) => item.id)
        .sort(),
    );
    expect(
      two[1].content.startsWith("# Example Workshop · workshop — 2026-05-19 (part 2 of 2)\n\n"),
    ).toBe(true);
    expect(
      three[1].content.startsWith("# Example Workshop · workshop — 2026-05-19 (part 2 of 3)\n\n"),
    ).toBe(true);
  });

  it("keeps a day that exactly fits in one document and splits one character later", () => {
    const header = "# Example Workshop · workshop — 2026-05-19\n\n";
    const line = (n: number, size: number) =>
      `**2026-05-19T00:00:0${n}.000Z** River Example: ${"y".repeat(size)}`;
    const room = MAX_CONTENT_CHARS - header.length - line(0, 0).length - 2 - line(1, 0).length;
    const fill = (extra: number): Message[] => [
      { ts: slackTs(DAY_START), user: "UOTHER0", text: "y".repeat(1000) },
      { ts: slackTs(DAY_START + 1000), user: "UOTHER0", text: "y".repeat(room - 1000 + extra) },
    ];
    const fits = render("2026-05-19", fill(0));
    sound(fits);
    expect(fits).toHaveLength(1);
    expect(fits[0].content.length).toBe(MAX_CONTENT_CHARS);
    const spills = render("2026-05-19", fill(1));
    sound(spills);
    expect(spills).toHaveLength(2);
    expect(spills.map((d) => items(d).length)).toEqual([1, 1]);
  });

  it("gives a message longer than a whole document a document to itself, uncut", () => {
    const huge = "z".repeat(MAX_CONTENT_CHARS + 100);
    const docs = render("2026-05-19", [
      { ts: slackTs(DAY_START), user: "UOTHER0", text: "Before" },
      { ts: slackTs(DAY_START + 1000), user: "UOTHER0", text: huge },
      { ts: slackTs(DAY_START + 2000), user: "USELF00", text: "After" },
    ]);
    sound(docs);
    expect(docs).toHaveLength(3);
    expect(words(docs[1], items(docs[1])[0])).toBe(huge);
    expect(docs.map((d) => d.metadata.extra?.messageCount)).toEqual([1, 1, 1]);
    expect(docs.map((d) => d.metadata.extra?.direction)).toEqual(["received", "received", "sent"]);
    expect(docs.map((d) => d.metadata.people!.map((p) => p.name))).toEqual([
      ["River Example"],
      ["River Example"],
      ["Alex Example"],
    ]);
    const lone = render("2026-05-19", [{ ts: slackTs(DAY_START), user: "UOTHER0", text: huge }]);
    sound(lone);
    expect(lone).toHaveLength(1);
    expect(lone[0].continuation).toEqual({ of: "CEXAMPLE:2026-05-19", part: 1, parts: 1 });
    expect(words(lone[0], items(lone[0])[0])).toBe(huge);
  });
});
