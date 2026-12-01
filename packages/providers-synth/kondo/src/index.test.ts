// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { loadUniverse, resetActiveUniverseCache } from "@omnesis/providers-synth-common";
import type { DocumentInput } from "@omnesis/types";

const OWNER = "900000101";
const SOURCE_ID = `kondo:${OWNER}`;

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
  expect(definition.sources[0]!.contract).toBeUndefined();
  expect(definition.sources[0]!.config).toBeUndefined();
});

test("runs the real source over the simulated server: chats, labels, archive, later posts", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const { instance, ctrl } = await createSource();

  const first = await cycle(instance, null);
  expect(first.documents.map((d) => d.externalId).sort()).toEqual([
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
