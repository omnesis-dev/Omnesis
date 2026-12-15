// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a Discord day record carries for a filter to match on, and the tree
 * the source publishes of the servers and channels that exist.
 *
 * Every test drives the real source over the in-memory Discord. All names and
 * ids are invented.
 */

import { describe, expect, it } from "vitest";
import {
  FilterListNotReadyError,
  collectFilterList,
  validateDocumentEventProfile,
} from "@omnesis/source-sdk";
import { ProviderId, SourceId } from "@omnesis/types";
import { DiscordClient } from "./client.js";
import { DAVID, FakeDiscord, JAMIE, MAYA, msg } from "./fake-discord.js";
import { DiscordSource, guildItemId } from "./source.js";
import discordProvider, {
  DISCORD_CHANNEL_FIELD,
  DISCORD_OUTPUT_REVISION,
  discordDocumentProfile,
} from "./index.js";
import type { DiscordCursor } from "./types.js";
import type { DocumentInput } from "@omnesis/types";

const signal = new AbortController().signal;

/**
 * Two servers. The first has a text channel with a thread, a forum with an
 * archived post, a category and a voice channel; the second's first channel
 * shares the server's own id, as Discord's oldest servers do.
 */
function world(): FakeDiscord {
  const fake = new FakeDiscord();
  fake.addGuild("1", "northstar");
  fake.addChannel("1", { id: "10", type: 0, name: "general" });
  fake.addChannel("1", { id: "11", type: 4, name: "Category" });
  fake.addChannel("1", { id: "12", type: 2, name: "voice" });
  fake.addChannel("1", { id: "20", type: 15, name: "planning" });
  fake.addThread(
    "1",
    { id: "30", type: 11, name: "Q4 budget review", parent_id: "20" },
    { archived: true },
  );
  fake.addThread("1", { id: "31", type: 11, name: "standup notes", parent_id: "10" });
  fake.addGuild("2", "riverside");
  fake.addChannel("2", { id: "2", type: 0, name: "lobby" });
  fake.addChannel("2", { id: "40", type: 5, name: "news" });
  fake.post(msg("10", MAYA, "2026-03-08T09:00:00.000Z", "morning"));
  fake.post(msg("30", DAVID, "2026-03-08T12:00:00.000Z", "budget draft attached"));
  fake.post(msg("31", JAMIE, "2026-03-09T10:00:00.000Z", "standup: shipped it"));
  fake.post(msg("2", JAMIE, "2026-03-08T10:00:00.000Z", "hello"));
  fake.post(msg("40", DAVID, "2026-03-08T11:00:00.000Z", "release day"));
  return fake;
}

function source(fake: FakeDiscord): DiscordSource {
  return new DiscordSource({
    client: new DiscordClient("valid-token", {
      fetchImpl: fake.fetch,
      sleep: () => Promise.resolve(),
    }),
    providerId: ProviderId("discord:900000000000000001"),
    sourceId: SourceId("discord:900000000000000001"),
  });
}

async function drain(
  src: DiscordSource,
  cursor: DiscordCursor | null = null,
): Promise<{ docs: DocumentInput[]; cursor: DiscordCursor }> {
  const docs: DocumentInput[] = [];
  for (let i = 0; i < 200; i++) {
    const page = await src.sync(cursor);
    docs.push(...page.documents);
    cursor = page.cursor;
    if (!page.hasMore) return { docs, cursor };
  }
  throw new Error("cycle did not finish");
}

function channelOf(doc: DocumentInput | undefined): unknown {
  return (doc?.metadata.extra as Record<string, unknown> | undefined)?.channelId;
}

describe("discord: the channel of every day record", () => {
  it("every day carries a channel the tree lists, a thread's day its channel's", async () => {
    const src = source(world());
    const { docs } = await drain(src);
    const byId = new Map(docs.map((d) => [d.externalId, channelOf(d)]));

    expect(Object.fromEntries(byId)).toEqual({
      "10:2026-03-08": "10",
      "31:2026-03-09": "10",
      "30:2026-03-08": "20",
      "2:2026-03-08": "2",
      "40:2026-03-08": "40",
    });
    const listed = new Map(src.listChannels().map((item) => [item.id, item]));
    for (const id of byId.values()) {
      expect(listed.get(id as string)?.parentId, String(id)).toMatch(/^guild:/);
    }
  });

  it("a new message in a thread re-emits its day, still filed under the channel", async () => {
    const fake = world();
    const src = source(fake);
    const first = await drain(src);
    fake.post(msg("31", MAYA, "2026-03-09T11:00:00.000Z", "follow-up"));
    const { docs } = await drain(src, first.cursor);

    const day = docs.find((d) => d.externalId === "31:2026-03-09");
    expect(day?.content).toContain("follow-up");
    expect(channelOf(day)).toBe("10");
  });
});

describe("discord: the tree of servers and channels", () => {
  it("before a cycle has listed the channels, there is nothing whole to publish", () => {
    expect(() => source(world()).listChannels()).toThrow(FilterListNotReadyError);
  });

  it("servers at the top, the channels a day can be filed under beneath, no threads", async () => {
    const src = source(world());
    await drain(src);
    const items = await collectFilterList(() => src.listChannels(), { signal });

    expect(items).toEqual([
      { id: "10", label: "general", parentId: guildItemId("1") },
      // A channel sharing its server's id stays apart from the server.
      { id: "2", label: "lobby", parentId: guildItemId("2") },
      { id: "20", label: "planning", parentId: guildItemId("1") },
      { id: "40", label: "news", parentId: guildItemId("2") },
      { id: guildItemId("1"), label: "northstar" },
      { id: guildItemId("2"), label: "riverside" },
    ]);
  });

  it("costs no request of its own", async () => {
    const fake = world();
    const src = source(fake);
    await drain(src);
    const before = fake.requests.length;
    src.listChannels();
    expect(fake.requests.length).toBe(before);
  });

  it("a server whose channels Discord refuses is listed without them", async () => {
    const fake = world();
    fake.forbiddenGuilds.add("2");
    const src = source(fake);
    await drain(src);

    const items = src.listChannels();
    expect(items).toContainEqual({ id: guildItemId("2"), label: "riverside" });
    expect(items.filter((item) => item.parentId === guildItemId("2"))).toEqual([]);
  });

  it("the source attaches the producer under the field its profile declares", async () => {
    const entry = discordProvider.sources.find((s) => s.id === "discord")!;
    const instance = await entry.create(
      {
        sourceId: SourceId("discord:900000000000000001"),
        providerId: ProviderId("discord:900000000000000001"),
      } as never,
      { client: {} } as never,
    );
    expect(Object.keys(instance.filterLists ?? {})).toEqual([DISCORD_CHANNEL_FIELD]);
  });
});

describe("discord: what the source declares", () => {
  it("the channel is a server > channel tree that needs revision 2, whatever the current one", () => {
    const entry = discordProvider.sources.find((s) => s.id === "discord");
    expect(entry?.contract?.outputRevision).toBe(DISCORD_OUTPUT_REVISION);
    expect(DISCORD_OUTPUT_REVISION).toBe(3);
    expect(entry?.resyncCost).toBeTruthy();
    expect(() =>
      validateDocumentEventProfile(discordDocumentProfile, "discord", {
        outputRevision: DISCORD_OUTPUT_REVISION,
        partitioned: false,
      }),
    ).not.toThrow();
    expect(discordDocumentProfile.metadataFields?.filter((f) => f.filter)).toEqual([
      expect.objectContaining({
        path: DISCORD_CHANNEL_FIELD,
        type: "string",
        filter: {
          capability: "tree",
          minVersion: 2,
          scope: "global",
          noun: { one: "channel", many: "channels" },
          levels: [
            { one: "server", many: "servers" },
            { one: "channel", many: "channels" },
          ],
          picker: "tree",
          inside: { one: "channel", many: "channels" },
        },
      }),
    ]);
  });
});
