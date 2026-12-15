// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import realDiscord, {
  DiscordClient,
  discordStateSpec,
  type DiscordContext,
  type DiscordCursor,
} from "@omnesis/provider-discord";
import { defineProvider } from "@omnesis/source-sdk";
import {
  fakeLocalFlow,
  loadActiveUniverse,
  loadSourceFixtureJson,
  preDiscoveredAccounts,
  universeAccounts,
} from "@omnesis/providers-synth-common";
import { discordFixtureFetch, discordFixtureSchema, DISCORD_FIXTURE_URL } from "./api.js";
import type { SourceStateSpec } from "@omnesis/source-sdk";

const { type: _type, ...rest } = realDiscord;

// This double runs the real reader, so its raw cursor uses the same pure
// decoder. Its persisted synthetic state has an independently pinned version.
const syntheticDiscordState: SourceStateSpec<DiscordCursor> = {
  version: 1,
  onUnreadable: "rebootstrap",
  decode: (value) => discordStateSpec.decode(value),
};

const loadFixture = () =>
  discordFixtureSchema.parse(
    loadSourceFixtureJson<unknown>(loadActiveUniverse(), "discord", "api.json"),
  );

/** The production reader, cursor, normalizer and channel publisher over invented HTTP rows. */
export default defineProvider<DiscordContext>({
  ...rest,
  sources: realDiscord.sources.map((source) => ({
    ...source,
    contract: { ...source.contract, state: syntheticDiscordState },
    // The universe names its own owner; a configured id still wins.
    create: (options, ctx) => {
      const selfUserId = loadFixture().selfUserId;
      const params = { ...(selfUserId ? { selfUserId } : {}), ...options.sourceConfig?.params };
      return source.create(
        { ...options, sourceConfig: { enabled: true, ...options.sourceConfig, params } },
        ctx,
      );
    },
  })),
  credentials: undefined,
  authenticate: undefined,
  cleanupCredentials: undefined,
  discover: async () => preDiscoveredAccounts("discord", universeAccounts("discord")),
  authFlow: async () => fakeLocalFlow("discord", universeAccounts("discord")[0] ?? "synthetic"),
  credentialState: async () => ({ status: "connected" }),
  async createContext({ accountId, dataCutoff }) {
    const fixture = loadFixture();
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
