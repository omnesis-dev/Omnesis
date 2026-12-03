// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { describe, it, expect } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { normalizeDay, MAX_CONTENT_CHARS } from "./normalizer.js";
import { CHANNEL, IDENTITY } from "./fake-slack.js";
import { slackTs } from "./types.js";
const ids = {
  providerId: ProviderId("slack:TEXAMPLE-USELF00"),
  sourceId: SourceId("slack:TEXAMPLE-USELF00"),
};
describe("daily Slack normalizer", () => {
  it("attaches replies, people, self, emails, file links and exact permalinks", () => {
    const root = slackTs(Date.parse("2026-05-19T10:00:00Z"));
    const doc = normalizeDay(
      CHANNEL,
      "2026-05-19",
      [
        { ts: root, text: "Hello <@USELF00>", user: "UOTHER0" },
        {
          ts: slackTs(Date.parse("2026-05-20T10:00:00Z")),
          thread_ts: root,
          text: "Reply",
          user: "USELF00",
          files: [{ name: "example.txt", permalink: "https://example.com/file" }],
        },
      ],
      [
        { id: "USELF00", name: "alex", profile: { email: "alex@example.com" } },
        { id: "UOTHER0", name: "river" },
      ],
      IDENTITY,
      ids,
    )!;
    expect(doc.externalId).toBe("CEXAMPLE:2026-05-19");
    expect(doc.content).toContain("↳");
    expect(doc.content).toContain("example.txt");
    expect(doc.metadata.people).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          isSelf: true,
          lids: ["slack:TEXAMPLE-USELF00"],
          emails: ["alex@example.com"],
        }),
      ]),
    );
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
    const at = (time: string) => slackTs(Date.parse(`2026-05-19T${time}Z`));
    const doc = normalizeDay(
      CHANNEL,
      "2026-05-19",
      [
        { ts: at("09:00:00"), text: "Morning", user: "USELF00" },
        { ts: at("09:05:00"), text: "Could <@USELF00> and <@UOTHER0> look?", user: "UOTHER0" },
        { ts: at("09:10:00"), text: "Again <@USELF00>, <!channel>", user: "UOTHER0" },
      ],
      [
        { id: "USELF00", name: "alex" },
        { id: "UOTHER0", name: "river" },
      ],
      IDENTITY,
      ids,
    )!;
    expect(doc.metadata.people?.map((p) => [p.lids?.[0], p.role, p.isSelf ?? false])).toEqual([
      ["slack:TEXAMPLE-USELF00", "participant", true],
      ["slack:TEXAMPLE-UOTHER0", "participant", false],
      ["slack:TEXAMPLE-USELF00", "mentioned", true],
      ["slack:TEXAMPLE-UOTHER0", "mentioned", false],
    ]);
    expect(doc.metadata.extra).toMatchObject({ participants: ["alex", "river"] });
    expect(doc.content).toBe(
      [
        "# Example Workshop · workshop — 2026-05-19",
        "**2026-05-19T09:00:00.000Z** alex: Morning",
        "**2026-05-19T09:05:00.000Z** river: Could @alex and @river look?",
        "**2026-05-19T09:10:00.000Z** river: Again @alex, <!channel>",
      ].join("\n\n"),
    );
  });
  it("bounds large previews while preserving the full message count", () => {
    const doc = normalizeDay(
      CHANNEL,
      "2026-05-19",
      [
        {
          ts: "1779184800.000000",
          user: "UOTHER0",
          text: "x".repeat(MAX_CONTENT_CHARS + 100),
        },
      ],
      [],
      IDENTITY,
      ids,
    )!;
    expect(doc.content.length).toBe(MAX_CONTENT_CHARS);
    expect(doc.content).toContain("preview truncated");
    expect(doc.metadata.extra).toMatchObject({ messageCount: 1 });
  });
  it("carries only the source identity, not the connection mode, as document fields", () => {
    const doc = normalizeDay(
      CHANNEL,
      "2026-05-19",
      [{ ts: "1779184800.000000", user: "UOTHER0", text: "Session example" }],
      [],
      IDENTITY,
      { ...ids, session: true },
    )!;
    expect(doc).not.toHaveProperty("session");
    expect(doc).toMatchObject({ providerId: ids.providerId, sourceId: ids.sourceId });
    expect(doc.metadata.extra).toMatchObject({ connectionMode: "session" });
  });
  it("returns no document for an empty confirmed day", () => {
    expect(normalizeDay(CHANNEL, "2026-05-19", [], [], IDENTITY, ids)).toBeNull();
  });
  it("exposes who spoke last and the exact thread and channel identifiers", () => {
    const root = slackTs(Date.parse("2026-05-19T10:00:00Z"));
    const other = slackTs(Date.parse("2026-05-19T10:05:00Z"));
    const mine = slackTs(Date.parse("2026-05-19T10:10:00Z"));
    const later = slackTs(Date.parse("2026-05-19T11:00:00Z"));
    const extra = normalizeDay(
      CHANNEL,
      "2026-05-19",
      [
        { ts: root, text: "Question", user: "UOTHER0" },
        { ts: other, thread_ts: root, text: "More", user: "UOTHER0" },
        { ts: mine, thread_ts: root, text: "Answer", user: "USELF00" },
        { ts: later, text: "Unrelated", user: "UOTHER0" },
      ],
      [
        { id: "USELF00", name: "alex" },
        { id: "UOTHER0", name: "river" },
      ],
      IDENTITY,
      ids,
    )!.metadata.extra!;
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
    const ts = slackTs(Date.parse("2026-05-19T10:00:00Z"));
    const extra = normalizeDay(
      CHANNEL,
      "2026-05-19",
      [{ ts, text: "Hi", user: "UOTHER0" }],
      [{ id: "UOTHER0", name: "river" }],
      IDENTITY,
      ids,
    )!.metadata.extra!;
    expect(extra).toMatchObject({
      direction: "received",
      selfMessageCount: 0,
      unansweredThreadTs: [ts],
    });
    expect(extra).not.toHaveProperty("lastSelfMessageAt");
  });

  it("names a reply's parent thread even when the root is on another day", () => {
    const parent = slackTs(Date.parse("2026-05-18T10:00:00Z"));
    const reply = slackTs(Date.parse("2026-05-19T10:00:00Z"));
    const extra = normalizeDay(
      CHANNEL,
      "2026-05-19",
      [{ ts: reply, thread_ts: parent, text: "Reply", user: "USELF00" }],
      [{ id: "USELF00", name: "alex" }],
      IDENTITY,
      ids,
    )!.metadata.extra!;
    expect(extra).toMatchObject({ threadTs: [parent], unansweredThreadTs: [] });
  });

  it("names a DM after the other person, and by id only when they are unknown", () => {
    const dm = { id: "DEXAMPLE", is_im: true, user: "UOTHER0" };
    const messages = [{ ts: "1779184800.000000", user: "UOTHER0", text: "Hi" }];
    const named = normalizeDay(
      dm,
      "2026-05-19",
      messages,
      [{ id: "UOTHER0", name: "river", profile: { display_name: "River Example" } }],
      IDENTITY,
      ids,
    )!;
    expect(named.title).toBe("Example Workshop · River Example — 2026-05-19");
    expect(named.metadata.extra).toMatchObject({ conversationName: "River Example" });
    const unknown = normalizeDay(dm, "2026-05-19", messages, [], IDENTITY, ids)!;
    expect(unknown.title).toBe("Example Workshop · UOTHER0 — 2026-05-19");
    expect(unknown.metadata.extra).toMatchObject({ conversationName: "UOTHER0" });
  });

  it("leaves the name out of an unknown person's mention", () => {
    const doc = normalizeDay(
      CHANNEL,
      "2026-05-19",
      [{ ts: "1779184800.000000", user: "UOTHER0", text: "Hi <@UNKNOWN>" }],
      [],
      IDENTITY,
      ids,
    )!;
    expect(doc.metadata.people).toHaveLength(2);
    for (const person of doc.metadata.people!) expect(person).not.toHaveProperty("name");
    expect(doc.metadata.extra).toMatchObject({ participants: [] });
  });
});
