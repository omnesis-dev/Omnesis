// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { loadUniverse, resetActiveUniverseCache } from "@omnesis/providers-synth-common";
import { documentContinuationProblem, documentItemsProblem } from "@omnesis/types";
import type { DocumentInput, DocumentItem } from "@omnesis/types";

const OWNER = "900000101";
const SOURCE_ID = `kondo:${OWNER}`;

const LEO = "thread-example-leo";
const LEO_DAYS = [`${LEO}:2026-11-12`, `${LEO}:2026-11-13`, `${LEO}:2026-11-14`];
/** The `oversized-days` universe's one chat holds a single day of 1,600 messages. */
const AUDIT_DAY = "thread-example-audit:2026-11-07";
const AUDIT_PARTS = [AUDIT_DAY, `${AUDIT_DAY}#part-2`, `${AUDIT_DAY}#part-3`];

let configDir: string;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "omnesis-kondo-synth-"));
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
  return { definition: mod.default, controller: mod.getKondoWrapsRealController };
}

async function createSource() {
  const { definition, controller } = await load();
  const host = fakeSourceHost({
    configDir,
    // Years after the fixture: only the twin's fixture clock keeps its dated
    // chats inside the history window.
    now: new Date("2031-06-01T00:00:00Z"),
  });
  const ctx = await definition.createContext!({ accountId: OWNER, host } as never);
  const entry = definition.sources[0]!;
  const instance = await entry.create!(
    {
      sourceId: SOURCE_ID,
      providerId: `kondo:${OWNER}`,
      accountId: OWNER,
      config: { historyDays: 365 },
      host,
    } as never,
    ctx,
  );
  return { definition, entry, instance, ctrl: controller(SOURCE_ID)! };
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

test("discovers the universe's member, and nothing in a universe without an inbox", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  expect(await (await load()).definition.discover?.({ configDir })).toEqual([OWNER]);

  vi.resetModules();
  resetActiveUniverseCache();
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "telegram-sync");
  expect(await (await load()).definition.discover?.({ configDir })).toEqual([]);
});

test("every universe seeding Kondo names the member its inbox fixture serves", () => {
  for (const name of ["default", "e2e-minimal"]) {
    const seeded = loadUniverse(name).manifest.sources.filter((s) => s.descriptorId === "kondo");
    expect(
      seeded.flatMap((s) => [...s.accountIds]),
      name,
    ).toEqual([OWNER]);
  }
});

test("stays experimental and inherits no live path from the real source", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const { definition } = await load();
  expect(definition.experimental).toBe(true);
  expect(definition.authType).toBe("local");
  expect(definition.authenticate).toBeUndefined();
  expect(definition.cleanupCredentials).toBeUndefined();
  // Only the output revision is inherited; the state declaration is not.
  expect(Object.keys(definition.sources[0]!.contract ?? {})).toEqual(["outputRevision"]);
  expect(definition.sources[0]!.config).toBeUndefined();
});

test("runs the real source over the simulated server: chats, labels, archive, later posts", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const { instance, ctrl } = await createSource();

  const first = await cycle(instance, null);
  expect(first.documents.map((d) => d.externalId).sort()).toEqual([
    ...LEO_DAYS,
    "thread-example-nora:2026-10-02",
    "thread-example-offsite:2026-11-15",
    "thread-example-sarah:2026-11-18",
    "thread-example-sarah:2026-11-19",
    "thread-example-unnamed:2026-11-10",
  ]);
  const byId = new Map(first.documents.map((d) => [d.externalId, d]));
  const nora = byId.get("thread-example-nora:2026-10-02")!;
  expect(nora.title).toBe("LinkedIn chat with Nora Patel — 2026-10-02");
  expect(nora.metadata.tags).toEqual(["Advisors"]);
  expect(nora.metadata.extra).toMatchObject({ archived: true, direction: "sent" });
  expect(byId.get("thread-example-offsite:2026-11-15")!.metadata.extra).toMatchObject({
    isGroup: true,
    participants: ["Sarah Mendez", "Nora Patel", "Leo Martins"],
  });
  expect(byId.get("thread-example-unnamed:2026-11-10")!.title).toBe("LinkedIn chat — 2026-11-10");
  // Only read-only tools ever reached the server.
  expect(ctrl.server.forbidden).toEqual([]);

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
  expect(later.documents.map((d) => d.externalId)).toEqual([
    "thread-example-sarah:2026-11-19",
    "thread-example-sarah:2026-11-20",
  ]);
  expect(later.documents[0]!.content).toContain("Accepted, see you Thursday.");

  await instance.dispose?.();
  expect((await load()).controller(SOURCE_ID)).toBeUndefined();
});

function itemsOf(doc: DocumentInput): DocumentItem[] {
  return doc.items?.items ?? [];
}

/** The words an item's text range covers. */
function words(doc: DocumentInput, item: DocumentItem): string {
  return item.textStart === undefined ? "" : doc.content.slice(item.textStart, item.textEnd);
}

test("every chat day declares its messages, with authors a one-to-one chat can name", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const { instance } = await createSource();
  const first = await cycle(instance, null);
  for (const doc of first.documents) {
    expect(documentItemsProblem(doc.content, doc.items), doc.externalId).toBeNull();
    expect(itemsOf(doc).length, doc.externalId).toBe(doc.metadata.extra?.["messageCount"]);
  }

  const byId = new Map(first.documents.map((d) => [d.externalId, d]));
  const day = byId.get(LEO_DAYS[0]!)!;
  expect(itemsOf(day).map((item) => words(day, item))).toEqual([
    "Morning John. The workshop room at Studio Northstar is free on the 24th, shall I hold it? 🗓️",
    "Yes please, hold it.\nHalf a day is enough.",
    "Held.",
    "The confirmation code is NS-2411.",
  ]);
  expect(itemsOf(day).map((item) => [item.author?.name, item.author?.isSelf, item.flags])).toEqual([
    ["Leo Martins", undefined, undefined],
    ["John Smith", true, ["fromSelf"]],
    ["Leo Martins", undefined, undefined],
    ["Leo Martins", undefined, undefined],
  ]);
  // The two messages of one minute share everything an id is made of but their order.
  expect(itemsOf(day)[3]!.id).toBe(`${itemsOf(day)[2]!.id}:2`);
  expect(itemsOf(day)[0]!.author?.identifiers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ value: expect.stringContaining("leo-martins") }),
    ]),
  );

  const scripts = byId.get(LEO_DAYS[1]!)!;
  expect(itemsOf(scripts).map((item) => words(scripts, item))).toEqual([
    "Agenda draft: 自己紹介, then the roadmap review, then open questions.",
    "Looks good 👍🏽 add a slot for the pricing discussion.",
    "Added. The caterer replied: תודה רבה, מאושר ל-24.",
  ]);

  // In a group nothing ties a sender's name to one member: the name alone.
  const group = byId.get("thread-example-offsite:2026-11-15")!;
  expect(itemsOf(group).map((item) => [item.author?.name, item.author?.identifiers])).toEqual([
    ["Leo Martins", undefined],
    ["Nora Patel", undefined],
    ["John Smith", expect.any(Array)],
  ]);
  await instance.dispose?.();
});

test("a day too long for one document continues in parts that lose no message", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "oversized-days");
  const { instance } = await createSource();
  const first = await cycle(instance, null);
  expect(first.documents.map((d) => d.externalId)).toEqual(AUDIT_PARTS);
  const parts = first.documents;

  expect(parts.map((p) => p.continuation)).toEqual([
    { of: AUDIT_DAY, part: 1, parts: 3 },
    { of: AUDIT_DAY, part: 2, parts: 3 },
    { of: AUDIT_DAY, part: 3, parts: 3 },
  ]);
  for (const part of parts) {
    expect(documentContinuationProblem(part.externalId, part.continuation)).toBeNull();
    expect(documentItemsProblem(part.content, part.items)).toBeNull();
    expect(part.content.length).toBeLessThanOrEqual(200_000);
    expect(part.metadata.extra?.["messageCount"]).toBe(itemsOf(part).length);
  }
  expect(parts.map((p) => p.title)).toEqual([
    "LinkedIn chat with Sarah Mendez, Leo Martins — 2026-11-07",
    "LinkedIn chat with Sarah Mendez, Leo Martins — 2026-11-07 (part 2)",
    "LinkedIn chat with Sarah Mendez, Leo Martins — 2026-11-07 (part 3)",
  ]);

  const items = parts.flatMap((part) => itemsOf(part).map((item) => ({ part, item })));
  expect(items).toHaveLength(1600);
  expect(new Set(items.map(({ item }) => item.id)).size).toBe(1600);
  items.forEach(({ part, item }, index) => {
    expect(words(part, item)).toContain(`candidate file ${index + 1}:`);
  });
  await instance.dispose?.();
});

test("a re-read chat keeps its messages' ids; an edit changes one fingerprint, a removal one item", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const { instance, ctrl } = await createSource();
  const first = await cycle(instance, null);
  const before = first.documents.find((d) => d.externalId === "thread-example-sarah:2026-11-19")!;
  expect(itemsOf(before)).toHaveLength(1);

  ctrl.postLater();
  ctrl.server.edit(
    "thread-example-sarah",
    { self: false, time: "2026-11-19T14:30:00.000Z" },
    "Great, I sent an invite for Thursday at 3:30pm.",
  );
  const second = await cycle(instance, first.cursor);
  const edited = second.documents.find((d) => d.externalId === before.externalId)!;
  expect(itemsOf(edited).map((item) => item.id)).toEqual([
    itemsOf(before)[0]!.id,
    expect.any(String),
  ]);
  expect(itemsOf(edited)[0]!.fingerprint).not.toBe(itemsOf(before)[0]!.fingerprint);
  expect(words(edited, itemsOf(edited)[0]!)).toBe(
    "Great, I sent an invite for Thursday at 3:30pm.",
  );

  // LinkedIn says nothing of a removal: the item is gone the next time its
  // day is rendered, which is only a day the chat's new activity reaches.
  const friday = second.documents.find((d) => d.externalId === "thread-example-sarah:2026-11-20")!;
  ctrl.server.remove("thread-example-sarah", { self: false, time: "2026-11-20T16:40:00.000Z" });
  ctrl.server.remove("thread-example-sarah", { self: true, time: "2026-11-19T15:10:00.000Z" });
  ctrl.server.post("thread-example-sarah", {
    sender: "John Smith",
    self: true,
    time: "2026-11-20T17:05:00.000Z",
    text: "Friday at 10 works.",
  });
  const third = await cycle(instance, second.cursor);
  expect(third.documents.map((d) => d.externalId)).toEqual([friday.externalId]);
  const shrunk = third.documents[0]!;
  expect(itemsOf(shrunk).map((item) => words(shrunk, item))).toEqual(["Friday at 10 works."]);
  expect(itemsOf(shrunk)[0]!.id).not.toBe(itemsOf(friday)[0]!.id);
  expect(documentItemsProblem(shrunk.content, shrunk.items)).toBeNull();
  await instance.dispose?.();
});
