// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a Telegram day record carries for a filter to match on, and the list
 * the source publishes of the chats that exist.
 *
 * Every test drives the real source over the simulated server. All names and
 * ids are invented.
 */

import { afterEach, describe, expect, it } from "vitest";
import { collectFilterList, validateDocumentEventProfile } from "@omnesis/source-sdk";
import { ProviderId, SourceId } from "@omnesis/types";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import {
  DAVID,
  JAMIE,
  T0,
  chatOf,
  latestDocs,
  messageRun,
  privateChatWith,
  syncAll,
  syncRig,
  type SyncRig,
} from "./testing/fixtures.js";
import { TELEGRAM_CHAT_FIELD } from "./chat-list.js";
import {
  TELEGRAM_OUTPUT_REVISION,
  telegramDocumentEventProfile,
} from "./document-event-profile.js";
import telegram from "./index.js";
import type { DocumentInput } from "@omnesis/types";

const signal = new AbortController().signal;

const JAMIE_CHAT = privateChatWith(JAMIE);
const CLUB = chatOf(-1001234567, "supergroup", "running club");
const SKIPPED = privateChatWith(DAVID);

let rig: SyncRig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

async function threeChatRig(): Promise<SyncRig> {
  rig = await syncRig(
    {
      users: [JAMIE, DAVID],
      chats: [
        { chat: JAMIE_CHAT, messages: messageRun(JAMIE_CHAT, JAMIE, 1, 2, T0) },
        { chat: CLUB, messages: messageRun(CLUB, JAMIE, 10, 2, T0 + 86_400) },
        { chat: SKIPPED, messages: messageRun(SKIPPED, DAVID, 20, 2, T0) },
      ],
    },
    { policy: { includeChannels: false, excludedChats: [String(SKIPPED.id)] } },
  );
  return rig;
}

function chatOfDoc(doc: DocumentInput | undefined): unknown {
  return (doc?.metadata.extra as Record<string, unknown> | undefined)?.chatId;
}

describe("telegram: the chat of every day record", () => {
  it("every day carries its chat's id, and every id is in the list", async () => {
    const r = await threeChatRig();
    const { pages } = await syncAll(r.source, null);
    const days = [...latestDocs(pages).values()].filter(
      (doc) => doc.metadata.documentType === "conversation",
    );
    const listed = new Set(r.source.listChats().map((item) => item.id));

    expect(days.map(chatOfDoc).sort()).toEqual([String(CLUB.id), String(JAMIE_CHAT.id)].sort());
    expect(days.map(chatOfDoc).filter((id) => !listed.has(id as string))).toEqual([]);
  });

  it("a new message re-emits its day under the same chat", async () => {
    const r = await threeChatRig();
    const boot = await syncAll(r.source, null);
    r.sim.pushNew(CLUB.id, { text: "route for Saturday", date: T0 + 86_400 + 3600 });
    const next = await r.source.sync(boot.cursor);

    const day = next.documents.find((doc) => doc.content.includes("route for Saturday"));
    expect(chatOfDoc(day)).toBe(String(CLUB.id));
  });
});

describe("telegram: the list of chats", () => {
  it("lists every chat by its name, leaving out the ones the source skips", async () => {
    const r = await threeChatRig();
    await syncAll(r.source, null);
    const requests = r.sim.calls.length;
    const items = await collectFilterList(() => r.source.listChats(), { signal });

    expect(items).toEqual(
      [
        { id: String(CLUB.id), label: "running club" },
        { id: String(JAMIE_CHAT.id), label: JAMIE_CHAT.title },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
    // Read from the archive: listing costs no request.
    expect(r.sim.calls.length).toBe(requests);
  });

  it("the source attaches the producer under the field its profile declares", async () => {
    const r = await threeChatRig();
    const instance = await telegram.sources[0]!.create!(
      {
        accountId: String(r.provider.selfId),
        sourceId: SourceId(`telegram-messages:${r.provider.selfId}`),
        providerId: ProviderId(`telegram:${r.provider.selfId}`),
        host: fakeSourceHost({ configDir: r.configDir, stateDir: r.stateDir }),
        config: { includeChannels: false, excludedChats: [] },
      } as never,
      r.provider,
    );
    try {
      expect(Object.keys(instance.filterLists ?? {})).toEqual([TELEGRAM_CHAT_FIELD]);
    } finally {
      await instance.dispose?.();
    }
  });
});

describe("telegram: what the source declares", () => {
  it("the chat is a membership field every stored day already carries", () => {
    const entry = telegram.sources[0]!;
    expect(entry.contract?.outputRevision).toBe(TELEGRAM_OUTPUT_REVISION);
    expect(() =>
      validateDocumentEventProfile(telegramDocumentEventProfile, "telegram-messages", {
        outputRevision: TELEGRAM_OUTPUT_REVISION,
        partitioned: false,
      }),
    ).not.toThrow();
    expect(telegramDocumentEventProfile.metadataFields?.filter((f) => f.filter)).toEqual([
      expect.objectContaining({
        path: TELEGRAM_CHAT_FIELD,
        type: "string",
        filter: {
          capability: "membership",
          minVersion: 0,
          scope: "global",
          noun: { one: "chat", many: "chats" },
          picker: "search",
        },
      }),
    ]);
    expect(telegramDocumentEventProfile.personFilter).toBeUndefined();
  });
});
