// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Synthetic Kondo twin.
 *
 * Spreads the REAL definition and gives it a client whose `fetch` is the
 * simulated Kondo MCP server, so a synthetic gateway runs the production MCP
 * client, inbox walk and normalizer end to end — the read-only tool guard
 * included. Only the sign-in and the clock are replaced: discovery reports the
 * universe's LinkedIn member, the OAuth step is the shared local fake, the
 * context presents a token the simulated server issued, and the source
 * measures its first history window from the universe's fixture clock. The
 * state declaration is not inherited; the real source decodes its cursor
 * itself. Like the real source, the twin is experimental.
 *
 * A universe without `sources/kondo/fake-corpus.json` has no Kondo account.
 */

import realKondo, { KondoClient } from "@omnesis/provider-kondo";
import { defineProvider } from "@omnesis/source-sdk";
import { fakeLocalFlow, preDiscoveredAccounts } from "@omnesis/providers-synth-common";
import { SyncError } from "@omnesis/types";
import {
  fixtureNow,
  kondoOwner,
  registerController,
  simulatedAccessToken,
  simulatedKondo,
  universeHasKondoCorpus,
  unregisterController,
} from "./wraps-real.js";
import type { KondoContext, TokenSource } from "@omnesis/provider-kondo";

export {
  getKondoWrapsRealController,
  type KondoFakeCorpusFixture,
  type KondoWrapsRealController,
} from "./wraps-real.js";

const MARKER_KEY = "kondo";

// The server is resolved per request, not on import: a universe without this
// source must still load the package and discover nothing.
const fetchImpl: typeof fetch = (input, init) => simulatedKondo().fetch(input, init);

/** The grant a completed sign-in would have stored; the simulated server never expires it. */
const tokens: TokenSource = {
  accessToken: () => Promise.resolve(simulatedAccessToken()),
  refresh: () => Promise.reject(new SyncError("auth", "The synthetic Kondo grant was refused.")),
};

const { type: _type, ...rest } = realKondo;

export default defineProvider<KondoContext>({
  ...rest,
  // The real one signs in through Kondo's OAuth server; the twin has its own grant.
  authType: "local",
  discover: () =>
    Promise.resolve(
      universeHasKondoCorpus() ? preDiscoveredAccounts(MARKER_KEY, [kondoOwner().profileUrn]) : [],
    ),
  // A synthetic double spreads the real definition, so every auth entry point
  // the real source declares is overridden here, or a demo run would reach
  // for Kondo's real sign-in.
  authFlow: async () => fakeLocalFlow(MARKER_KEY, kondoOwner().profileUrn),
  authenticate: undefined,
  cleanupCredentials: undefined,
  createContext: ({ accountId, host }) =>
    Promise.resolve({
      accountId: String(accountId),
      configDir: host?.configDir,
      // No pacing: the simulated server has no browser tab to stay gentle with.
      client: new KondoClient(tokens, { fetchImpl, callGapMs: 0 }),
    }),
  credentialState: () => Promise.resolve({ status: "connected" as const }),
  disposeContext: async () => {},
  sources: rest.sources.map((source) => ({
    ...source,
    // The real source decodes its own cursor at the top of sync(), so the double
    // drops the state declaration and inherits only the output revision.
    contract: { outputRevision: source.contract?.outputRevision },
    // The real source's settings fall back to their defaults without it.
    config: undefined,
    async create(options, provider) {
      const host = options.host && { ...options.host, now: fixtureNow };
      const instance = await source.create!({ ...options, host }, provider);
      const sourceId = String(options.sourceId);
      registerController(sourceId);
      return {
        ...instance,
        async dispose() {
          unregisterController(sourceId);
          await instance.dispose?.();
        },
      };
    },
  })),
});
