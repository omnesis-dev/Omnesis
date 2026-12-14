// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import realWhatsapp, { WHATSAPP_CHAT_FIELD } from "@omnesis/provider-whatsapp";
import { defineSource, withFilterLists } from "@omnesis/source-sdk";
import {
  ChatRoster,
  loadChatRosterFixtures,
  registerChatRoster,
  unregisterChatRoster,
  fakeQrSession,
  preDiscoveredAccounts,
  syncFromFixture,
  selfAccountId,
  type SynthCursor,
} from "@omnesis/providers-synth-common";
import { loadChats, mapChat } from "./fixtures.js";
import { universeHasFakeCorpus, createWrapsRealWhatsApp } from "./wraps-real.js";

export {
  getWhatsAppWrapsRealController,
  type WhatsAppWrapsRealController,
  type WhatsAppFakeCorpusFixture,
} from "./wraps-real.js";

const { type: _type, ...rest } = realWhatsapp;
// Resolved when a source asks, not on import: a universe that does not carry
// this source must still load the package, and its discover() then reports no
// account instead of failing the provider load.
const selfAccount = (): string => selfAccountId("phone");

export default defineSource<SynthCursor>({
  ...rest,
  authType: "qr",
  credentials: undefined,
  discover: async () => preDiscoveredAccounts("whatsapp", [selfAccount()]),
  authenticate: (session) =>
    fakeQrSession("whatsapp", selfAccount(), session, {
      title: "Scan this code from your phone",
      instructions: "This is a synthetic pairing; nothing leaves this machine.",
    }),
  cleanupCredentials: undefined,
  // A double drives its own cursor, which the real source's decoder does not
  // know. Inheriting the declaration would refuse that cursor on the tick
  // after the first one and park the source.
  contract: undefined,
  async create(opts) {
    // Two synth modes, selected by what the active universe ships:
    //
    // 1. WRAPS-REAL — universes that carry a `fake-corpus.json` drive
    //    the REAL WhatsAppProvider (durable store, history seal, backfill)
    //    via an injected FakeWhatsAppServer. Exercises the full provider
    //    end-to-end through the gateway pipeline.
    //
    // 2. FIXTURE — every other universe renders pre-baked day-doc fixtures and
    //    BYPASSES the real provider (no Baileys, store, seal, or backfill).
    //    Fast and sufficient for cross-source / search / people coverage.
    if (universeHasFakeCorpus()) {
      return createWrapsRealWhatsApp(opts);
    }
    const { sourceId, providerId } = opts;
    const entries = loadChats();
    const roster = new ChatRoster(loadChatRosterFixtures("whatsapp-messages", entries), ["phone"]);
    registerChatRoster(String(sourceId), roster);
    return withFilterLists(
      {
        async sync(cursor) {
          return syncFromFixture(
            entries,
            cursor,
            (e) => mapChat(e, { sourceId, providerId }, entries),
            {
              sourceId,
            },
          );
        },
        dispose: async () => unregisterChatRoster(String(sourceId)),
      },
      { [WHATSAPP_CHAT_FIELD]: () => roster.list() },
    );
  },
});
