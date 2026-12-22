// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { loadUniverse, resetActiveUniverseCache } from "@omnesis/providers-synth-common";
import { documentContinuationProblem, documentItemsProblem } from "@omnesis/types";
import type { DocumentInput, DocumentItem } from "@omnesis/types";

/** One source per network the fixture's Beeper has connected. */
const ACCOUNTS = ["linkedin", "instagramgo", "whatsapp"];
const ACCOUNT = "linkedin";
const SOURCE_ID = `beeper:${ACCOUNT}`;
const JANE_CHAT = "!linkedin-example-jane:beeper.example";
const HIKE = "!whatsapp-example-hike:beeper.example";
/** Every document the WhatsApp network's first sync emits, newest chat first. */
const WHATSAPP_FIRST_SYNC = [
  `${HIKE}:2026-11-12`,
  `${HIKE}:2026-11-13`,
  `${HIKE}:2026-11-14`,
  "!whatsapp-example-climbing:beeper.example:2026-11-10",
];

let configDir: string;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "omnesis-beeper-synth-"));
  vi.stubEnv("OMNESIS_CONFIG_DIR", configDir);
  vi.stubEnv("OMNESIS_SYNTH_PRE_DISCOVERED", "1");
  vi.resetModules();
  resetActiveUniverseCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetActiveUniverseCache();
  rmSync(configDir, { recursive: true, force: true });
});

async function load() {
  const mod = await import("./index.js");
  return { definition: mod.default, controller: mod.getBeeperWrapsRealController };
}

async function createSource(account = ACCOUNT) {
  const { definition, controller } = await load();
  const host = fakeSourceHost({
    configDir,
    // Years after the fixture: only the twin's fixture clock keeps its dated
    // chats inside the history window.
    now: new Date("2031-06-01T00:00:00Z"),
  });
  const ctx = await definition.createContext!({ accountId: account, host } as never);
  const entry = definition.sources[0]!;
  const instance = await entry.create!(
    {
      sourceId: `beeper:${account}`,
      providerId: `beeper:${account}`,
      accountId: account,
      config: { historyDays: 365 },
      host,
    } as never,
    ctx,
  );
  return { definition, entry, instance, ctrl: controller(`beeper:${account}`)! };
}

/** Run one whole cycle, page by page, as the engine does. */
async function cycle(
  instance: Awaited<ReturnType<typeof createSource>>["instance"],
  cursor: Parameters<typeof instance.sync>[0],
) {
  const documents: DocumentInput[] = [];
  for (let i = 0; i < 50; i++) {
    const page = await instance.sync(cursor);
    documents.push(...page.documents);
    cursor = page.cursor;
    if (!page.hasMore) return { documents, cursor };
  }
  throw new Error("the cycle did not finish");
}

test("discovers one account per connected network, and nothing in a universe without Beeper", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  expect(await (await load()).definition.discover?.({ configDir })).toEqual(ACCOUNTS);

  vi.resetModules();
  resetActiveUniverseCache();
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "telegram-sync");
  expect(await (await load()).definition.discover?.({ configDir })).toEqual([]);
});

test("every universe seeding Beeper seeds the networks its fixture connects", async () => {
  const { accountKey } = await import("@omnesis/provider-beeper");
  for (const name of ["default", "e2e-minimal"]) {
    const seeded = loadUniverse(name).manifest.sources.filter((s) => s.descriptorId === "beeper");
    expect(
      seeded.flatMap((s) => [...s.accountIds]),
      name,
    ).toEqual(ACCOUNTS);
  }
  // A seeded id is the one a real sign-in would give that Beeper account.
  for (const account of ACCOUNTS) expect(accountKey(account)).toBe(account);
});

test("is offered without experimental mode and inherits no live path from the real source", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const { definition } = await load();
  expect(definition.experimental).toBeUndefined();
  expect(definition.authType).toBe("local");
  expect(definition.authenticate).toBeUndefined();
  expect(definition.cleanupCredentials).toBeUndefined();
  // Only the output revision is inherited; the state declaration is not.
  expect(Object.keys(definition.sources[0]!.contract ?? {})).toEqual(["outputRevision"]);
  expect(definition.sources[0]!.config).toBeUndefined();
});

test("each network is its own source over the simulated server: its chats only, labelled, later posts", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const { instance, ctrl } = await createSource("linkedin");
  expect(instance.label).toBe("LinkedIn via Beeper");

  const first = await cycle(instance, null);
  expect(first.documents.map((d) => d.externalId).sort()).toEqual([
    "!linkedin-example-carol:beeper.example:2026-10-02",
    `${JANE_CHAT}:2026-11-18`,
    `${JANE_CHAT}:2026-11-19`,
  ]);
  const byId = new Map(first.documents.map((d) => [d.externalId, d]));
  const jane = byId.get(`${JANE_CHAT}:2026-11-18`)!;
  expect(jane.title).toMatch(/^LinkedIn chat with \S.* — 2026-11-18$/);
  expect(jane.metadata.tags).toEqual(["linkedin", "Follow up"]);
  expect(jane.metadata.extra).toMatchObject({
    network: "LinkedIn",
    bridgeType: "linkedin",
    direction: "sent",
  });
  // A cast member carries the cast's email, so the person joins their other sources.
  expect(jane.metadata.people?.[1]?.emails?.[0]).toMatch(/@[a-z.]+\.example(\.org)?$/);
  expect(jane.metadata.people?.[0]).toMatchObject({ isSelf: true });
  expect(
    byId.get("!linkedin-example-carol:beeper.example:2026-10-02")!.metadata.extra,
  ).toMatchObject({ archived: true, network: "LinkedIn" });

  // The WhatsApp network is another source, with its own chats and label.
  const whatsapp = await createSource("whatsapp");
  expect(whatsapp.instance.label).toBe("WhatsApp via Beeper");
  const group = (await cycle(whatsapp.instance, null)).documents.filter((d) =>
    d.externalId.startsWith("!whatsapp-example-climbing:"),
  );
  expect(group.map((d) => d.title)).toEqual([
    "WhatsApp group chat Climbing wall regulars — 2026-11-10",
  ]);
  expect(group[0]!.metadata.extra).toMatchObject({ isGroup: true, messageCount: 3 });
  expect(group[0]!.metadata.tags).toEqual(["whatsapp"]);
  // Nothing but reads ever reached the server.
  expect(ctrl.server.writes()).toEqual([]);

  // Nothing new upstream: the next cycle reads no chat.
  const idle = await cycle(instance, first.cursor);
  expect(idle.documents).toEqual([]);

  // Two later messages in one chat: its changed day again, and its new day.
  expect(ctrl.postLater().map((m) => m.time)).toEqual([
    "2026-11-19T15:10:00.000Z",
    "2026-11-20T16:40:00.000Z",
  ]);
  expect(ctrl.postLater()).toEqual([]);
  const later = await cycle(instance, idle.cursor);
  // The day before rides along unchanged: a changed chat is re-rendered from
  // the start of the late-arrival window, and an identical hash is a no-op.
  expect(later.documents.map((d) => d.externalId)).toEqual([
    `${JANE_CHAT}:2026-11-18`,
    `${JANE_CHAT}:2026-11-19`,
    `${JANE_CHAT}:2026-11-20`,
  ]);
  expect(later.documents[0]!.contentHash).toBe(jane.contentHash);
  expect(later.documents[1]!.content).toContain("Accepted, see you then.");
  // The later posts are LinkedIn's alone.
  expect((await cycle(whatsapp.instance, null)).documents.map((d) => d.externalId)).toEqual(
    WHATSAPP_FIRST_SYNC,
  );

  await instance.dispose?.();
  expect((await load()).controller(SOURCE_ID)).toBeUndefined();
});

test("every document of every network declares its items, each id once", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const ids = new Set<string>();
  for (const account of ACCOUNTS) {
    const { instance } = await createSource(account);
    for (const doc of (await cycle(instance, null)).documents) {
      expect(documentItemsProblem(doc.content, doc.items), doc.externalId).toBeNull();
      expect(doc.items!.items).toHaveLength(Number(doc.metadata.extra?.messageCount));
      for (const item of doc.items!.items) {
        expect(ids.has(item.id), item.id).toBe(false);
        ids.add(item.id);
      }
    }
    await instance.dispose?.();
  }
  expect(ids.size).toBeGreaterThan(20);
});

test("a group over three days: repeated senders, a bot, an edit, a deletion, media, a voice note, replies", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const { instance } = await createSource("whatsapp");
  const docs = new Map((await cycle(instance, null)).documents.map((d) => [d.externalId, d]));
  const day = (date: string): DocumentInput => docs.get(`${HIKE}:${date}`)!;
  const view = (doc: DocumentInput, item: DocumentItem) => ({
    ...item,
    shown: doc.content.slice(item.start, item.end),
    words:
      item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd),
  });
  const items = (date: string) => day(date).items!.items.map((item) => view(day(date), item));

  const first = items("2026-11-12");
  // The deleted message is listed by Beeper and rendered nowhere.
  expect(day("2026-11-12").content).not.toContain("wrong group");
  expect(first).toHaveLength(6);
  const names = first.map((item) => item.author?.name);
  expect(names[0]).toBe(names[1]);
  expect(names[3]).toBe(names[4]);
  expect(first[0]!.words).toBe("Forecast for Sunday looks clear ☀️ Shall we do the ridge loop?");
  expect(first[2]).toMatchObject({ author: { isSelf: true }, flags: ["fromSelf"] });
  expect(first[3]!.words).toBe("我可以带热茶和饼干。");
  expect(first[4]!.words).toBe("נפגשים בשמונה ליד השער");
  expect(first[5]).toMatchObject({
    author: { name: "Trail Conditions", kind: "agent" },
    flags: ["automated"],
    words: "Ridge loop: open. North col: icy above 900 m.",
  });
  // A person carries the identifiers of their people entry; a bot is not among the people.
  expect(first[0]!.author!.identifiers!.length).toBeGreaterThan(0);
  expect(day("2026-11-12").metadata.people!.map((p) => p.name)).not.toContain("Trail Conditions");

  const second = items("2026-11-13");
  expect(second).toHaveLength(5);
  // A reply written the next day names the owner's question in the first day's document.
  expect(second[0]).toMatchObject({
    parent: { id: first[2]!.id, externalId: `${HIKE}:2026-11-12` },
    flags: ["repliesToSelf"],
    words: "The upper car park, by the gate.",
  });
  expect(second[1]).toMatchObject({ flags: ["edited"], words: "Bring microspikes just in case." });
  expect(second[1]!.shown.endsWith("Bring microspikes just in case. _(edited)_")).toBe(true);
  expect(second[2]!.words).toBe("The map with the route marked");
  expect(
    second[2]!.shown.endsWith(
      "The map with the route marked [image: ridge-loop.png] _(reactions: 👍×2 ❤️)_",
    ),
  ).toBe(true);
  expect(second[3]).toMatchObject({
    flags: ["fromSelf"],
    words: "Running ten minutes late, start without me if you must.",
  });
  expect(second[3]!.shown).toContain("[voice note 0:06] Running ten minutes late");
  // A same-day reply to the owner's voice note.
  expect(second[4]).toMatchObject({ parent: { id: second[3]!.id }, flags: ["repliesToSelf"] });
  expect(second[4]!.parent!.externalId).toBeUndefined();
  expect(day("2026-11-13").metadata.extra).toMatchObject({ messageCount: 5, attachmentCount: 2 });

  const third = items("2026-11-14");
  expect(third.map((item) => item.words)).toEqual([
    "Great day out. Photos are in the shared album.",
    "My legs disagree 😅",
    "Same again next month?",
    "Count me in.",
  ]);
  expect(third[3]).toMatchObject({ parent: { id: third[0]!.id }, flags: ["repliesToSelf"] });
  await instance.dispose?.();
});

test("a day too long for one document arrives as three, every message once and whole", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "oversized-days");
  const { instance } = await createSource("whatsapp");
  const first = await cycle(instance, null);
  // The universe's one WhatsApp chat holds a single day of 1,600 messages.
  const base = "!whatsapp-example-inventory:beeper.example:2026-11-08";
  expect(first.documents.map((d) => d.externalId)).toEqual([
    base,
    `${base}#part-2`,
    `${base}#part-3`,
  ]);
  const parts = first.documents;
  expect(parts.map((d) => d.continuation)).toEqual([
    { of: base, part: 1, parts: 3 },
    { of: base, part: 2, parts: 3 },
    { of: base, part: 3, parts: 3 },
  ]);
  expect(parts[0]!.title).toMatch(/^WhatsApp chat with \S.* — 2026-11-08$/);
  expect(parts[1]!.title).toBe(`${parts[0]!.title} (part 2)`);
  expect(parts[2]!.title).toBe(`${parts[0]!.title} (part 3)`);
  const numbers: number[] = [];
  for (const doc of parts) {
    expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
    expect(documentItemsProblem(doc.content, doc.items), doc.externalId).toBeNull();
    expect(doc.content.length).toBeLessThanOrEqual(200_000);
    expect(doc.content.startsWith(`# ${doc.title}\n\n**`)).toBe(true);
    for (const item of doc.items!.items) {
      const words = doc.content.slice(item.textStart, item.textEnd);
      const shelf = /^Gear store count, shelf (\d+): .* shelf \1 matches .* this count\.$/u.exec(
        words,
      );
      expect(shelf, words.slice(0, 60)).not.toBeNull();
      numbers.push(Number(shelf![1]));
    }
  }
  // Nothing is left out and nothing is repeated, across the three documents.
  expect(numbers).toEqual(Array.from({ length: 1600 }, (_, i) => i + 1));
  expect(parts.reduce((sum, d) => sum + Number(d.metadata.extra?.messageCount), 0)).toBe(1600);
  expect(first.documents.some((d) => d.content.includes("more messages"))).toBe(false);

  // A second first-sync of the same inbox renders the same documents, byte for byte.
  const again = await cycle(instance, null);
  expect(again.documents.map((d) => [d.externalId, d.contentHash])).toEqual(
    first.documents.map((d) => [d.externalId, d.contentHash]),
  );
  expect(again.documents.map((d) => d.items)).toEqual(first.documents.map((d) => d.items));
  await instance.dispose?.();
});
