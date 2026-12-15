// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";

const snowflake = z.string().regex(/^\d{15,22}$/);
const user = z.object({
  id: snowflake,
  username: z.string(),
  global_name: z.string().optional(),
  bot: z.boolean().optional(),
});
const channel = z.object({
  id: snowflake,
  name: z.string(),
  type: z.number().int(),
  parent_id: snowflake.nullable().optional(),
});
const message = z
  .object({
    id: snowflake,
    channel_id: snowflake,
    author: user,
    content: z.string(),
    timestamp: z.string().datetime(),
    type: z.number().int().default(0),
    edited_timestamp: z.string().datetime().optional(),
    mentions: z.array(user).optional(),
    webhook_id: snowflake.optional(),
    attachments: z
      .array(
        z.object({
          id: snowflake,
          filename: z.string(),
          size: z.number().int(),
          url: z.string().url(),
        }),
      )
      .optional(),
    embeds: z
      .array(
        z.object({
          title: z.string().optional(),
          description: z.string().optional(),
          url: z.string().url().optional(),
        }),
      )
      .optional(),
    /**
     * The message this one answers. It is served the way Discord serves a
     * reply: with the answered message attached, or `null` in its place when
     * the fixture holds no message of that id, as after a deletion.
     */
    reply_to: snowflake.optional(),
  })
  .strict();
export const discordFixtureSchema = z
  .object({
    bot: user,
    /** The operator's own user, when the universe has one on Discord. */
    selfUserId: snowflake.optional(),
    guilds: z.array(
      z.object({
        id: snowflake,
        name: z.string(),
        channels: z.array(channel),
        /** Active threads, each naming the channel it was opened in. */
        threads: z.array(channel).optional(),
      }),
    ),
    messages: z.array(message),
    /** Days too long to spell out: each is expanded into `count` messages of about `chars` characters. */
    generated: z
      .array(
        z
          .object({
            channel_id: snowflake,
            day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            count: z.number().int().min(1).max(5000),
            chars: z.number().int().min(1).max(1900),
            authors: z.array(user).min(1),
            /** Every this-many-th message answers the day's first one. */
            replyEvery: z.number().int().min(2).optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
type DiscordFixture = z.infer<typeof discordFixtureSchema>;
type FixtureMessage = DiscordFixture["messages"][number];

const DISCORD_EPOCH_MS = 1_420_070_400_000n;

/** Invented harbour-log sentences a generated day cycles through. */
const SENTENCES = [
  "Tide gauge read steady through the last hour.",
  "The east slip was cleared and hosed down before noon.",
  "Two dinghies were moved to the upper rack for the week.",
  "Fuel dock pump three was primed and checked for leaks.",
  "Wind backed to the north-west and eased after the squall.",
  "Mooring lines on pontoon B were doubled ahead of the spring tide.",
  "The harbour launch was refuelled and its log signed.",
  "Navigation light four was replaced and tested at dusk.",
];

/** The messages of a generated day: the same input always expands to the same messages. */
function expand(spec: NonNullable<DiscordFixture["generated"]>[number]): FixtureMessage[] {
  const start = Date.parse(`${spec.day}T00:00:00Z`);
  const step = Math.max(1, Math.min(60, Math.floor(86_400 / spec.count))) * 1000;
  const id = (n: number): string =>
    (((BigInt(start + n * step) - DISCORD_EPOCH_MS) << 22n) + BigInt(n + 1)).toString();
  return Array.from({ length: spec.count }, (_, n) => {
    let content = `Log entry ${n + 1}.`;
    for (let k = 0; content.length < spec.chars; k++) {
      content += ` ${SENTENCES[(n + k) % SENTENCES.length]}`;
    }
    return {
      id: id(n),
      channel_id: spec.channel_id,
      author: spec.authors[n % spec.authors.length]!,
      content,
      timestamp: new Date(start + n * step).toISOString(),
      type: 0,
      ...(spec.replyEvery && n > 0 && n % spec.replyEvery === 0 ? { reply_to: id(0) } : {}),
    };
  });
}

/** A fixture message as the API serves it. */
function served(m: FixtureMessage, byId: ReadonlyMap<string, FixtureMessage>): unknown {
  const { reply_to: answered, ...row } = m;
  if (answered === undefined) return row;
  const parent = byId.get(answered);
  const { reply_to: _grandparent, ...parentRow } = parent ?? ({} as FixtureMessage);
  return { ...row, type: 19, referenced_message: parent ? parentRow : null };
}
export const DISCORD_FIXTURE_URL = "https://discord.example/api/v10";

/** An in-memory HTTP boundary; an unexpected request never reaches the network. */
export function discordFixtureFetch(fixture: DiscordFixture): typeof fetch {
  const all = [...fixture.messages, ...(fixture.generated ?? []).flatMap(expand)];
  const byId = new Map(all.map((m) => [m.id, m]));
  const channelIds = new Set(
    fixture.guilds.flatMap((guild) =>
      [...guild.channels, ...(guild.threads ?? [])].map(({ id }) => id),
    ),
  );
  return async (input, init) => {
    (init?.signal ?? (input instanceof Request ? input.signal : undefined))?.throwIfAborted();
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.href.startsWith(`${DISCORD_FIXTURE_URL}/`))
      throw new Error("Synthetic Discord request left its fixture boundary");
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (method !== "GET") return Response.json({ message: "Read-only fixture" }, { status: 405 });
    const path = url.pathname.slice(new URL(DISCORD_FIXTURE_URL).pathname.length);
    if (path === "/users/@me") return Response.json(fixture.bot);
    if (path === "/users/@me/guilds") {
      const after = BigInt(url.searchParams.get("after") ?? "0");
      return Response.json(
        fixture.guilds
          .filter((guild) => BigInt(guild.id) > after)
          .sort((left, right) => (BigInt(left.id) < BigInt(right.id) ? -1 : 1))
          .slice(0, 200)
          .map(({ id, name }) => ({ id, name })),
      );
    }
    const guild = /^\/guilds\/(\d+)\/(channels|threads\/active)$/.exec(path);
    if (guild) {
      const entry = fixture.guilds.find(({ id }) => id === guild[1]);
      if (!entry) return Response.json({ message: "Unknown guild" }, { status: 404 });
      return Response.json(
        guild[2] === "channels"
          ? entry.channels.map((item) => ({ ...item, guild_id: entry.id }))
          : { threads: (entry.threads ?? []).map((item) => ({ ...item, guild_id: entry.id })) },
      );
    }
    const archived = /^\/channels\/(\d+)\/threads\/archived\/public$/.exec(path);
    if (archived) return Response.json({ threads: [], has_more: false });
    const messages = /^\/channels\/(\d+)\/messages$/.exec(path);
    if (messages) {
      if (!channelIds.has(messages[1]!))
        return Response.json({ message: "Unknown channel" }, { status: 404 });
      const after = BigInt(url.searchParams.get("after") ?? "0");
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 100)));
      return Response.json(
        all
          .filter((row) => row.channel_id === messages[1] && BigInt(row.id) > after)
          .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
          .slice(0, limit)
          .map((row) => served(row, byId)),
      );
    }
    return Response.json({ message: "Unsupported fixture route" }, { status: 404 });
  };
}
