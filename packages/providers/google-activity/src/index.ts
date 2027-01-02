// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { defineProvider, emptySync, readConnectionState } from "@omnesis/source-sdk";
import { authenticate } from "./auth.js";
import { googleActivityCredentialsSpec } from "./credentials-spec.js";
import { googleActivityIcon } from "./icons.js";
import { PortabilityClient } from "./portability-api.js";
import { googleActivityDocumentProfile } from "./profile.js";
import { resourceScope } from "./resources.js";
import { allSchemas } from "./schemas.js";
import { EXPORT_DELAY_MS, GoogleActivitySource } from "./source.js";
import { googleActivityStateSpec } from "./state.js";
import {
  AccessTokenSource,
  discoverAccounts,
  earliestEnd,
  endedResources,
  loadClientCredentials,
  readGrant,
  removeGrant,
} from "./tokens.js";
import type { Resource } from "./resources.js";
import type { FetchLike } from "./tokens.js";

export { allSchemas } from "./schemas.js";

export const GOOGLE_ACTIVITY_SOURCE_ID = "google-activity";

/** What every source under one connected account shares. */
export interface GoogleActivityContext {
  accountId: string;
  configDir: string;
  stateDir: string;
  clientId: string;
  now: () => Date;
  fetch: FetchLike;
  tokens: AccessTokenSource;
  apiFor: (resource: Resource) => PortabilityClient;
}

const liveFetch: FetchLike = (input, init) => fetch(input, init);

export default defineProvider<GoogleActivityContext>({
  provider: { id: "google-activity", name: "Google Activity" },
  permissionRequirements: [],
  authType: "oauth",
  credentials: googleActivityCredentialsSpec,

  discover(ctx) {
    return Promise.resolve(ctx?.configDir ? discoverAccounts(ctx.configDir) : []);
  },

  authenticate(session) {
    return authenticate(session);
  },

  // Local files only. The consent at Google is left to end by itself or to be
  // removed by the owner in their Google account: ending it from here would
  // need the network at a moment that must also work offline.
  async cleanupCredentials(accountId, ctx) {
    if (ctx?.configDir) await removeGrant(ctx.configDir, accountId);
  },

  async createContext({ accountId, host }) {
    if (!host) throw new Error("Google Activity needs a host to read its credentials from.");
    const { configDir, stateDir } = host;
    const now = (): Date => host.now();
    const creds = await loadClientCredentials(configDir);
    const tokens = new AccessTokenSource({ configDir, accountId, fetch: liveFetch, now });
    const apiFor = (resource: Resource): PortabilityClient =>
      new PortabilityClient({
        fetch: liveFetch,
        accessToken: (signal) => tokens.accessToken(resource, signal),
        now,
      });
    return {
      accountId,
      configDir,
      stateDir,
      clientId: creds.clientId,
      now,
      fetch: liveFetch,
      tokens,
      apiFor,
    };
  },

  // Offline: what is stored, and the end date while it is still ahead, so the
  // host can warn before it. A date that has passed does not mean the access
  // ended: the owner may have extended it at Google. The next sync's token
  // refresh finds out, and records it when Google refuses.
  credentialState(ctx) {
    return readConnectionState(async () => {
      const grant = await readGrant(ctx.configDir, ctx.accountId);
      if (!grant?.consents.length) return { status: "never-connected" };
      const live = grant.consents.filter((consent) => !consent.endedAt);
      if (live.length === 0) return { status: "expired", at: grant.consents[0]?.endedAt };
      const missing = endedResources(grant.consents);
      if (missing.length > 0) {
        return { status: "scope-insufficient", missing: missing.map(resourceScope) };
      }
      const until = earliestEnd(live);
      const ahead = until !== undefined && Date.parse(until) > ctx.now().getTime();
      return {
        status: "connected",
        since: grant.connectedAt,
        ...(ahead ? { expiresAt: until } : {}),
      };
    });
  },

  async disposeContext() {
    // Nothing held open between syncs.
  },

  sources: [
    {
      id: GOOGLE_ACTIVITY_SOURCE_ID,
      name: "Google Activity",
      description:
        "Your Google activity (Search, YouTube, Maps, Play, Shopping, Chrome history) and what " +
        "you kept there (bookmarks, starred and labeled places, saved lists, My Maps, reviews, subscriptions, " +
        "playlists, Play purchases), exported through Google's Data Portability API. " +
        "Only for Google accounts in the EU, Switzerland and the UK.",
      unitName: "records",
      frontier: { vouches: false, normalDelayMs: EXPORT_DELAY_MS },
      primaryCount: "analytics",
      // Regional, on a consent that ends, and unproven against the range of
      // real accounts.
      experimental: true,
      contract: {
        outputRevision: 2,
        state: googleActivityStateSpec,
        requires: ["state-envelope"],
      },
      icon: googleActivityIcon,
      analyticsSchemas: allSchemas,
      documentEventProfile: googleActivityDocumentProfile,
      // A day of activity or a list of bookmarks is a long run of things
      // looked at or kept, low in signal next to a message or a note that
      // matches the same query.
      defaultSourcePrior: -0.04,
      // A day or a list links to every page and video in it without being
      // about any of them.
      urlHub: true,
      // Google builds at most one export per kind of data per day; most
      // syncs only ask whether one is ready.
      defaultSyncInterval: "1h",
      resyncCost:
        "Google builds a new full export of each kind of data, which can take hours and is " +
        "limited to one per kind per day.",
      create({ sourceId, providerId, dataCutoff, host }, ctx) {
        const source = new GoogleActivitySource({
          accountId: ctx.accountId,
          sourceId,
          providerId,
          stateDir: ctx.stateDir,
          configDir: ctx.configDir,
          dataCutoff,
          clientId: ctx.clientId,
          now: ctx.now,
          fetch: ctx.fetch,
          apiFor: ctx.apiFor,
          tokens: ctx.tokens,
          analytics: host?.analytics,
        });
        return Promise.resolve({
          sync: () => Promise.resolve(emptySync()),
          syncStructured: (cursor, opts) =>
            source.syncStructured(googleActivityStateSpec.decode(cursor), opts?.signal),
          analyticsSchemas: allSchemas,
        });
      },
    },
  ],
});
