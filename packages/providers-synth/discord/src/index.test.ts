// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { collectFilterList, withVersionedState } from "@omnesis/source-sdk";
import realDiscord, { DISCORD_CHANNEL_FIELD } from "@omnesis/provider-discord";
import type { SourceInstance, SyncCursor } from "@omnesis/source-sdk";
import { discordFixtureFetch, discordFixtureSchema, DISCORD_FIXTURE_URL } from "./api.js";

const state = vi.hoisted(() => ({ fixture: {} as unknown }));
vi.mock("@omnesis/providers-synth-common", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@omnesis/providers-synth-common")>()),
  loadSourceFixtureJson: () => state.fixture,
  loadActiveUniverse: () => ({}),
  universeAccounts: () => ["synthetic"],
}));
import provider from "./index.js";

const GUILD = "700000000000000001";
const CATEGORY = "700000000000000002";
const CHANNEL = "700000000000000003";
function fixture() {
  return {
    bot: { id: "700000000000000009", username: "fictional-reader", bot: true },
    guilds: [
      {
        id: GUILD,
        name: "Orchard Workshop",
        channels: [
          { id: CATEGORY, name: "Projects", type: 4 },
          { id: CHANNEL, name: "Telescope", type: 0, parent_id: CATEGORY },
        ],
      },
    ],
    messages: [
      {
        id: ((BigInt(Date.parse("2026-12-09T12:00:00Z")) - 1420070400000n) << 22n).toString(),
        channel_id: CHANNEL,
        author: { id: "700000000000000010", username: "rowan", global_name: "Rowan Hart" },
        content: "The fictional telescope checklist is ready.",
        timestamp: "2026-12-09T12:00:00Z",
        type: 0,
      },
    ],
  };
}
const instances: SourceInstance[] = [];
beforeEach(() => {
  state.fixture = fixture();
});
afterEach(async () => {
  for (const instance of instances.splice(0)) await instance.dispose?.();
});

async function create(account = "synthetic") {
  const providerId = ProviderId(`discord:${account}`);
  const context = await provider.createContext!({ accountId: account, providerId } as never);
  const instance = await provider.sources[0]!.create!(
    {
      providerId,
      sourceId: SourceId(`discord:${account}`),
      accountId: account,
      sourceConfig: {},
    } as never,
    context,
  );
  instances.push(instance);
  return instance;
}
async function drain(instance: SourceInstance, cursor: SyncCursor | null = null) {
  const documents = [];
  let result;
  do {
    result = await instance.sync(cursor);
    documents.push(...result.documents);
    cursor = result.cursor;
  } while (result.hasMore);
  return { documents, cursor };
}

describe("Discord synthetic production-reader boundary", () => {
  test("retains the production contract, normalizes real rows and publishes the actual channel tree", async () => {
    const { state: syntheticState, ...syntheticContract } = provider.sources[0]!.contract!;
    const { state: realState, ...realContract } = realDiscord.sources[0]!.contract!;
    expect(syntheticContract).toEqual(realContract);
    expect(syntheticState).not.toBe(realState);
    const instance = await create();
    const first = await drain(instance);
    expect(first.documents).toHaveLength(1);
    expect(first.documents[0]).toMatchObject({
      content: expect.stringContaining("fictional telescope checklist"),
      metadata: { documentType: "conversation", extra: { channelId: CHANNEL } },
    });
    const tree = await collectFilterList(instance.filterLists![DISCORD_CHANNEL_FIELD]!, {
      signal: new AbortController().signal,
    });
    expect(tree).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: `guild:${GUILD}`, label: "Orchard Workshop" }),
        expect.objectContaining({ id: CHANNEL, label: "Telescope", parentId: `guild:${GUILD}` }),
      ]),
    );
    expect(tree.some((item) => item.id === CATEGORY)).toBe(false);
    expect((await drain(instance, first.cursor)).documents).toEqual([]);
  });

  test("round-trips its independently versioned state through the real reader", async () => {
    const spec = provider.sources[0]!.contract!.state!;
    expect(spec.version).toBe(1);
    expect(spec.onUnreadable).toBe("rebootstrap");
    const wrapped = withVersionedState(await create(), spec, { sourceId: "discord:synthetic" });
    const first = await drain(wrapped);
    expect(first.documents).toHaveLength(1);
    expect(first.cursor).toMatchObject({ e: 1, v: 1, s: "discord:synthetic" });
    const restored = JSON.parse(JSON.stringify(first.cursor)) as SyncCursor;
    expect((await drain(wrapped, restored)).documents).toEqual([]);
  });

  test.each([
    null,
    [],
    {},
    { v: 2, channels: {} },
    { v: 1, channels: { channel: { lastId: 42 } } },
  ])("refuses malformed synthetic cursor state: %j", (cursor) => {
    expect(provider.sources[0]!.contract!.state!.decode(cursor)).toBeNull();
  });

  test("two account factories keep independent sync state", async () => {
    const first = await create("first");
    const second = await create("second");
    const one = await drain(first);
    expect(one.documents).toHaveLength(1);
    expect((await drain(second)).documents).toHaveLength(1);
    expect((await drain(first, one.cursor)).documents).toHaveLength(0);
  });

  test("refuses malformed fixtures before the reader acquires a cursor", async () => {
    state.fixture = { ...fixture(), messages: [{ id: "malformed" }] };
    await expect(create()).rejects.toThrow();
  });

  test("the fixture transport honors cancellation and never falls through to a live endpoint", async () => {
    const fetch = discordFixtureFetch(discordFixtureSchema.parse(fixture()));
    await expect(fetch("https://unexpected.example/messages")).rejects.toThrow("fixture boundary");
    const controller = new AbortController();
    controller.abort();
    await expect(
      fetch(`${DISCORD_FIXTURE_URL}/users/@me`, { signal: controller.signal }),
    ).rejects.toThrow();
    expect((await fetch(`${DISCORD_FIXTURE_URL}/missing`)).status).toBe(404);
    expect((await fetch(`${DISCORD_FIXTURE_URL}/users/@me`, { method: "POST" })).status).toBe(405);
    expect(
      (await fetch(new Request(`${DISCORD_FIXTURE_URL}/users/@me`, { method: "POST" }))).status,
    ).toBe(405);
  });
});
