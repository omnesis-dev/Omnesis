// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { loadUniverse, resetActiveUniverseCache } from "@omnesis/providers-synth-common";
import type { DocumentInput } from "@omnesis/types";

/** One source per network the fixture's Beeper has connected. */
const ACCOUNTS = ["linkedin", "instagramgo", "whatsapp"];
const ACCOUNT = "linkedin";
const SOURCE_ID = `beeper:${ACCOUNT}`;
const JANE_CHAT = "!linkedin-example-jane:beeper.example";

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

test("stays experimental and inherits no live path from the real source", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const { definition } = await load();
  expect(definition.experimental).toBe(true);
  expect(definition.authType).toBe("local");
  expect(definition.authenticate).toBeUndefined();
  expect(definition.cleanupCredentials).toBeUndefined();
  expect(definition.sources[0]!.contract).toBeUndefined();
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
  const group = (await cycle(whatsapp.instance, null)).documents;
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
  expect((await cycle(whatsapp.instance, null)).documents).toHaveLength(1);

  await instance.dispose?.();
  expect((await load()).controller(SOURCE_ID)).toBeUndefined();
});
