// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  ProviderId,
  SourceId,
  documentContinuationProblem,
  documentItemsProblem,
} from "@omnesis/types";
import { collectFilterList, withVersionedState } from "@omnesis/source-sdk";
import realDiscord, { DISCORD_CHANNEL_FIELD } from "@omnesis/provider-discord";
import { discordFixtureFetch, discordFixtureSchema, DISCORD_FIXTURE_URL } from "./api.js";
import type { SourceInstance, SyncCursor } from "@omnesis/source-sdk";
import type { DocumentInput, DocumentItem } from "@omnesis/types";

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

describe("the Discord fixture of the source-containers universe", () => {
  const RILEY = "700000000000000018";
  const DOCK = "700000000000000022";
  const LOG = "700000000000000024";
  const universeFixture = () =>
    JSON.parse(
      readFileSync(
        new URL(
          "../../../../evals/universes/source-containers/sources/discord/api.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { messages: Array<{ id: string; content: string; channel_id: string }> };
  const items = (doc: DocumentInput): DocumentItem[] => doc.items!.items;
  const words = (doc: DocumentInput, item: DocumentItem): string | undefined =>
    item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd);
  const saying = (docs: DocumentInput[], text: string) => {
    for (const doc of docs)
      for (const item of items(doc)) if (words(doc, item)?.includes(text)) return { doc, item };
    throw new Error(`No item says ${text}`);
  };
  let docs: DocumentInput[];
  beforeEach(async () => {
    state.fixture = universeFixture();
    docs = (await drain(await create("discord-observatory"))).documents;
  });

  test("renders through the real reader into documents whose items are all sound", () => {
    const ids = new Set<string>();
    for (const doc of docs) {
      expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
      if (doc.continuation)
        expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
      expect(items(doc)).toHaveLength(Number(doc.metadata.extra?.messageCount));
      expect(doc.content).not.toContain("not shown");
      for (const item of items(doc)) {
        expect(ids.has(item.id)).toBe(false);
        ids.add(item.id);
      }
    }
    const fixture = universeFixture();
    for (const m of fixture.messages) expect(ids.has(m.id)).toBe(true);
    expect(ids.size).toBe(fixture.messages.length + 420);
    expect(new Set(docs.map((d) => d.externalId)).size).toBe(docs.length);
  });

  test("keeps the documents the universe already had as they have always read", () => {
    const byId = new Map(docs.map((d) => [d.externalId, d]));
    expect(byId.get("700000000000000004:2026-12-01")!.content).toBe(
      "# Observatory #planning — 2026-12-01\n\n**11:00** Riley Chen: CONTAINER_DISCORD_PUBLIC_A",
    );
    expect(byId.get("700000000000000005:2026-12-01")!.content).toBe(
      "# Observatory #guides — 2026-12-01\n\n**12:00** Riley Chen: CONTAINER_DISCORD_PUBLIC_B",
    );
    expect(byId.get("700000000000000006:2026-12-01")!.content).toBe(
      "# Closed lab #private — 2026-12-01\n\n**13:00** Riley Chen: CONTAINER_DISCORD_PRIVATE",
    );
    // The universe's owner wrote them.
    expect(items(byId.get("700000000000000004:2026-12-01")!)[0]).toMatchObject({
      author: { name: "Riley Chen", isSelf: true },
      flags: ["fromSelf"],
    });
  });

  test("covers a channel over three days with answers, mentions, a bot, a webhook, edits and a deleted parent", () => {
    expect(
      docs
        .filter((d) => d.metadata.extra?.channelId === DOCK)
        .map((d) => d.externalId)
        .sort(),
    ).toEqual([
      `${DOCK}:2026-12-01`,
      `${DOCK}:2026-12-02`,
      `${DOCK}:2026-12-03`,
      "700000000000000025:2026-12-03",
    ]);
    const ask = saying(docs, "Is the east slip free");
    expect(ask.item.flags).toEqual(["mentionsSelf"]);
    expect(words(ask.doc, ask.item)).toBe("Is the east slip free on Thursday? @Riley Chen");
    const sameDay = saying(docs, "Yes, it is free after ten.");
    expect(sameDay.item).toMatchObject({ parent: { id: ask.item.id }, flags: ["fromSelf"] });
    expect(sameDay.item.parent).not.toHaveProperty("externalId");
    const nextDay = saying(docs, "I can help move the dinghy then.");
    expect(nextDay.item).toMatchObject({
      parent: { id: ask.item.id, externalId: `${DOCK}:2026-12-01` },
      flags: ["edited"],
      author: { name: "Tomás 🚤 Vidal" },
    });
    expect(nextDay.doc.content).toContain(
      "> _Imani Okafor: Is the east slip free on Thursday? @Riley Chen_\n**09:00** Tomás 🚤 Vidal: I can help move the dinghy then. _(edited)_",
    );
    expect(saying(docs, "High tide").item).toMatchObject({
      author: { name: "tide-bot", kind: "agent" },
      flags: ["automated"],
    });
    expect(saying(docs, "Fuel dock closed").item).toMatchObject({
      author: { name: "Harbor Notices", kind: "agent" },
      flags: ["automated"],
    });
    expect(saying(docs, "תודה רבה").item.flags).toEqual(["mentionsSelf"]);
    expect(saying(docs, "潮見表を更新しました 🌊").item.author?.name).toBe("佐藤 ひかり");
    // The message it answered is gone: nothing is left to point at.
    expect(saying(docs, "Never mind, found it.").item).not.toHaveProperty("parent");
    const day3 = docs.find((d) => d.externalId === `${DOCK}:2026-12-03`)!;
    expect(day3.content).toContain("**08:10** Riley Chen: [Attachment: slip-chart.png]");
    expect(items(day3)[1]).not.toHaveProperty("textStart");
    const thread = docs.find((d) => d.externalId === "700000000000000025:2026-12-03")!;
    expect(thread.title).toBe("Harbor Collective #dock-talk › boat repair — 2026-12-03");
    expect(items(thread)[1]).toMatchObject({ parent: { id: items(thread)[0].id } });
    expect(docs.some((d) => d.metadata.extra?.channelKind === "announcement")).toBe(true);
    expect(
      docs.some((d) =>
        d.metadata.people?.some((p) => p.isSelf && p.lids?.[0] === `discord:${RILEY}`),
      ),
    ).toBe(true);
  });

  test("continues the generated day across three documents", () => {
    const long = docs.filter((d) => d.metadata.extra?.channelId === LOG);
    expect(long.map((d) => [d.externalId, d.continuation])).toEqual([
      [`${LOG}:2026-12-02`, { of: `${LOG}:2026-12-02`, part: 1, parts: 3 }],
      [`${LOG}:2026-12-02#part-2`, { of: `${LOG}:2026-12-02`, part: 2, parts: 3 }],
      [`${LOG}:2026-12-02#part-3`, { of: `${LOG}:2026-12-02`, part: 3, parts: 3 }],
    ]);
    expect(long[2].title).toBe("Harbor Collective #tide-log — 2026-12-02 (part 3 of 3)");
    expect(long.reduce((sum, d) => sum + items(d).length, 0)).toBe(420);
    const first = items(long[0])[0].id;
    for (const item of items(long[0]).filter((i) => i.parent))
      expect(item.parent).toEqual({ id: first });
    const later = long.slice(1).flatMap((d) => items(d).filter((i) => i.parent));
    expect(later.length).toBeGreaterThan(0);
    for (const item of later)
      expect(item.parent).toEqual({ id: first, externalId: `${LOG}:2026-12-02` });
  });

  test("a second pass over the unchanged fixture emits nothing", async () => {
    const instance = await create("discord-observatory");
    const first = await drain(instance);
    const second = await drain(instance, first.cursor);
    expect(second.documents).toEqual([]);
  });
});
