// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import realDiscord, { DiscordClient, type DiscordContext } from "@omnesis/provider-discord";
import { defineProvider } from "@omnesis/source-sdk";
import {
  fakeLocalFlow,
  loadActiveUniverse,
  loadSourceFixtureJson,
  preDiscoveredAccounts,
  universeAccounts,
} from "@omnesis/providers-synth-common";
import { discordFixtureFetch, discordFixtureSchema, DISCORD_FIXTURE_URL } from "./api.js";

const { type: _type, ...rest } = realDiscord;

/** The production reader, cursor, normalizer and channel publisher over invented HTTP rows. */
export default defineProvider<DiscordContext>({
  ...rest,
  credentials: undefined,
  authenticate: undefined,
  cleanupCredentials: undefined,
  discover: async () => preDiscoveredAccounts("discord", universeAccounts("discord")),
  authFlow: async () => fakeLocalFlow("discord", universeAccounts("discord")[0] ?? "synthetic"),
  credentialState: async () => ({ status: "connected" }),
  async createContext({ accountId, dataCutoff }) {
    const fixture = discordFixtureSchema.parse(
      loadSourceFixtureJson<unknown>(loadActiveUniverse(), "discord", "api.json"),
    );
    return {
      accountId,
      dataCutoff,
      client: new DiscordClient("synthetic-discord-token", {
        baseUrl: DISCORD_FIXTURE_URL,
        fetchImpl: discordFixtureFetch(fixture),
      }),
    };
  },
});
