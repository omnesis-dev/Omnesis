// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Synthetic Quo twin.
 *
 * Spreads the REAL definition and gives it a client whose `fetch` is the
 * simulated API, so a synthetic gateway runs the production client, sync
 * walk, contact lookup and normalizer end to end. Only the sign-in and the
 * clock are replaced: discovery reports the universe's organization, the
 * API-key step is the shared local fake, the context presents a key the
 * simulated API knows, and the source measures its first history window from
 * the universe's fixture clock. The state declaration is not inherited; the
 * real source decodes its cursor itself.
 *
 * A universe without `sources/quo-messages/fake-corpus.json` has no Quo
 * account.
 */

import realQuo, { QuoClient } from "@omnesis/provider-quo";
import { defineProvider } from "@omnesis/source-sdk";
import { fakeLocalFlow, preDiscoveredAccounts } from "@omnesis/providers-synth-common";
import {
  fixtureNow,
  quoOrganization,
  registerController,
  SIMULATED_API_KEY,
  simulatedQuo,
  universeHasQuoCorpus,
  unregisterController,
} from "./wraps-real.js";
import type { QuoContext } from "@omnesis/provider-quo";
import type { FakeQuo } from "@omnesis/provider-quo/testing";

export {
  getQuoWrapsRealController,
  type QuoFakeCorpusFixture,
  type QuoWrapsRealController,
} from "./wraps-real.js";

const MARKER_KEY = "quo";

// The API is resolved per request, not on import: a universe without this
// source must still load the package and discover nothing.
const fetchImpl: typeof fetch = (input, init) => simulatedQuo().fetch(input, init);

const mediaFetch: FakeQuo["mediaFetch"] = (url, init) => simulatedQuo().mediaFetch(url, init);

const { type: _type, ...rest } = realQuo;

export default defineProvider<QuoContext>({
  ...rest,
  // The real one asks the operator for a workspace API key; the twin has its own.
  authType: "local",
  credentials: undefined,
  discover: () =>
    Promise.resolve(
      universeHasQuoCorpus() ? preDiscoveredAccounts(MARKER_KEY, [quoOrganization().id]) : [],
    ),
  // A synthetic double spreads the real definition, so every auth entry point
  // the real source declares is overridden here, or a demo run would reach
  // for the real API.
  authFlow: async () => fakeLocalFlow(MARKER_KEY, quoOrganization().id),
  authenticate: undefined,
  cleanupCredentials: undefined,
  createContext: ({ accountId }) =>
    Promise.resolve({
      // No request spacing: the simulated API has no rate limit to stay under.
      client: new QuoClient(SIMULATED_API_KEY, { fetchImpl, mediaFetch, minSpacingMs: 0 }),
      accountId: String(accountId),
      organizationName: quoOrganization().name,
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
