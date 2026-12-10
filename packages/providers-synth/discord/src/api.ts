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
export const discordFixtureSchema = z
  .object({
    bot: user,
    guilds: z.array(z.object({ id: snowflake, name: z.string(), channels: z.array(channel) })),
    messages: z.array(
      z.object({
        id: snowflake,
        channel_id: snowflake,
        author: user,
        content: z.string(),
        timestamp: z.string().datetime(),
        type: z.number().int().default(0),
      }),
    ),
  })
  .strict();
type DiscordFixture = z.infer<typeof discordFixtureSchema>;
export const DISCORD_FIXTURE_URL = "https://discord.example/api/v10";

/** An in-memory HTTP boundary; an unexpected request never reaches the network. */
export function discordFixtureFetch(fixture: DiscordFixture): typeof fetch {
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
          : { threads: [] },
      );
    }
    const archived = /^\/channels\/(\d+)\/threads\/archived\/public$/.exec(path);
    if (archived) return Response.json({ threads: [], has_more: false });
    const messages = /^\/channels\/(\d+)\/messages$/.exec(path);
    if (messages) {
      if (!fixture.guilds.some((entry) => entry.channels.some(({ id }) => id === messages[1])))
        return Response.json({ message: "Unknown channel" }, { status: 404 });
      const after = BigInt(url.searchParams.get("after") ?? "0");
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 100)));
      return Response.json(
        fixture.messages
          .filter((message) => message.channel_id === messages[1] && BigInt(message.id) > after)
          .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
          .slice(0, limit),
      );
    }
    return Response.json({ message: "Unsupported fixture route" }, { status: 404 });
  };
}
