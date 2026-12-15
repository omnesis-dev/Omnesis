// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * Synthetic Beeper twin.
 *
 * Spreads the REAL definition and gives it a client whose `fetch` is the
 * simulated Beeper Client API, so a synthetic gateway runs the production
 * client, chat walk and normalizer end to end, the read-only path guard
 * included. Only the sign-in and the clock are replaced: discovery reports one
 * account per network the universe's Beeper has connected, each its own source, the OAuth step is the shared local fake, the
 * context presents a token the simulated server issued, and the source
 * measures its first history window from the universe's fixture clock. The
 * state declaration is not inherited; the real source decodes its cursor
 * itself. Like the real source, the twin is experimental.
 *
 * A universe without `sources/beeper/fake-corpus.json` has no Beeper account.
 */

import realBeeper, { BeeperClient } from "@omnesis/provider-beeper";
import { defineProvider } from "@omnesis/source-sdk";
import { fakeLocalFlow, preDiscoveredAccounts } from "@omnesis/providers-synth-common";
import {
  beeperSources,
  fixtureNow,
  registerController,
  simulatedAccessToken,
  simulatedBeeper,
  universeHasBeeperCorpus,
  unregisterController,
} from "./wraps-real.js";
import type { BeeperContext, TokenSource } from "@omnesis/provider-beeper";

export {
  getBeeperWrapsRealController,
  type BeeperFakeCorpusFixture,
  type BeeperWrapsRealController,
} from "./wraps-real.js";

const MARKER_KEY = "beeper";

// The server is resolved per request, not on import: a universe without this
// source must still load the package and discover nothing.
const fetchImpl: typeof fetch = (input, init) => simulatedBeeper().fetch(input, init);

/** The token a completed sign-in would have stored; the simulated server never expires it. */
const tokens: TokenSource = {
  accessToken: () => Promise.resolve(simulatedAccessToken()),
  rejected: () => Promise.resolve(),
};

const { type: _type, ...rest } = realBeeper;

export default defineProvider<BeeperContext>({
  ...rest,
  // The real one signs in through Beeper's OAuth server; the twin has its own token.
  authType: "local",
  discover: () =>
    Promise.resolve(
      universeHasBeeperCorpus()
        ? preDiscoveredAccounts(
            MARKER_KEY,
            beeperSources().map((source) => source.accountId),
          )
        : [],
    ),
  // A synthetic double spreads the real definition, so every auth entry point
  // the real source declares is overridden here, or a demo run would reach
  // for a real Beeper's sign-in.
  authFlow: async () => {
    // One approval connects every network; the flow names the first.
    const [first, ...rest] = beeperSources();
    for (const source of rest) await fakeLocalFlow(MARKER_KEY, source.accountId);
    return fakeLocalFlow(MARKER_KEY, first!.accountId);
  },
  authenticate: undefined,
  cleanupCredentials: undefined,
  createContext: ({ accountId, host }) =>
    Promise.resolve({
      accountId: String(accountId),
      configDir: host?.configDir,
      client: new BeeperClient(tokens, { fetchImpl }),
      // In the fixture a network's Beeper account id is its Omnesis account id.
      beeperAccount: String(accountId),
      label: beeperSources().find((source) => source.accountId === String(accountId))?.label,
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
