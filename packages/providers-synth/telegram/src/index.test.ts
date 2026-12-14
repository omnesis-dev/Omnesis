// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { documentItemsProblem } from "@omnesis/types";
import { resetActiveUniverseCache } from "@omnesis/providers-synth-common";
import type { DocumentInput } from "@omnesis/types";

const SELF = "5550100201";

let configDir: string;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "omnesis-telegram-synth-"));
  // Discovery reads the pair markers under OMNESIS_CONFIG_DIR, so a marker
  // from any other run can never answer for this one.
  vi.stubEnv("OMNESIS_CONFIG_DIR", configDir);
  vi.stubEnv("OMNESIS_SYNTH_PRE_DISCOVERED", "0");
  vi.resetModules();
  resetActiveUniverseCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetActiveUniverseCache();
  rmSync(configDir, { recursive: true, force: true });
});

async function load() {
  const { default: definition } = await import("./index.js");
  const { simulatedServer } = await import("./wraps-real.js");
  return { definition, simulatedServer };
}

test("discovers nothing on a host that was never paired and holds no session", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "telegram-sync");
  const { definition } = await load();
  expect(await definition.discover?.({ configDir })).toEqual([]);
});

test("discovers the account whose session a context already seeded on this host", async () => {
  // What a collector restarted over a source the gateway already holds sees:
  // the source was added without a sign-in, so there is no pair marker, but
  // its first context left the session on disk.
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "telegram-sync");
  const { definition, simulatedServer } = await load();
  await simulatedServer().seedAccount(configDir, Number(SELF));
  expect(await definition.discover?.({ configDir })).toEqual([SELF]);
});

test("a stored session does not conjure an account in a universe without a corpus", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "telegram-sync");
  const { simulatedServer } = await load();
  await simulatedServer().seedAccount(configDir, Number(SELF));

  vi.resetModules();
  resetActiveUniverseCache();
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const { definition } = await load();
  expect(await definition.discover?.({ configDir })).toEqual([]);
});

test("the real source over the simulated server declares every message of the universe as an item", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "telegram-sync");
  vi.stubEnv("TZ", "UTC");
  const { definition } = await load();
  // The message archive lives in the host's state directory: one of this run's own.
  const host = fakeSourceHost({ configDir, stateDir: join(configDir, "state") });
  const provider = await definition.createContext!({ accountId: SELF, host } as never);
  const sourceId = `telegram-messages:${SELF}`;
  const instance = await definition.sources[0]!.create!(
    { sourceId, providerId: `telegram:${SELF}`, accountId: SELF, config: {}, host } as never,
    provider,
  );
  try {
    const latest = new Map<string, DocumentInput>();
    let cursor: Parameters<typeof instance.sync>[0] = null;
    for (let page = 0; page < 40; page++) {
      const result = await instance.sync(cursor);
      for (const doc of result.documents) latest.set(doc.externalId, doc);
      for (const id of result.deletedExternalIds ?? []) latest.delete(id);
      cursor = result.cursor;
      if (!result.hasMore) break;
    }
    const days = [...latest.values()].filter((d) => d.metadata.documentType === "conversation");
    expect(days.length).toBeGreaterThanOrEqual(9);
    const ids = new Set<string>();
    for (const doc of days) {
      expect(documentItemsProblem(doc.content, doc.items), doc.externalId).toBeNull();
      // One item per line of the day, each id used once in the whole source.
      for (const item of doc.items!.items) {
        expect(ids.has(item.id), item.id).toBe(false);
        ids.add(item.id);
      }
    }

    const CREW = -4001500002;
    const crew = (date: string): DocumentInput => latest.get(`${CREW}:${date}`)!;
    const item = (date: string, msgId: number) => {
      const doc = crew(date);
      const found = doc.items!.items.find((i) => i.id === `${CREW}:${msgId}`)!;
      return {
        ...found,
        shown: doc.content.slice(found.start, found.end),
        words:
          found.textStart === undefined
            ? undefined
            : doc.content.slice(found.textStart, found.textEnd),
      };
    };
    // Three days, each with the same people writing more than once.
    expect(crew("2026-03-14").items!.items).toHaveLength(6);
    expect(crew("2026-03-15").items!.items).toHaveLength(5);
    expect(crew("2026-03-16").items!.items).toHaveLength(3);
    expect(crew("2026-03-14").items!.items.map((i) => i.author?.name)).toEqual([
      "Jamie Lopez",
      "Jamie Lopez",
      "You",
      "David Lin",
      "David Lin",
      "Tide Table Bot",
    ]);
    expect(item("2026-03-14", 202).words).toBe("Bring gloves 🧤 and the long grabbers 🦀");
    expect(item("2026-03-14", 204).words).toBe("鍵は私が持っています。九時に門を開けます。");
    expect(item("2026-03-14", 205).words).toBe("המפתח אצלי — אפתח את השער בתשע");
    expect(item("2026-03-14", 203)).toMatchObject({
      author: { name: "You", isSelf: true },
      flags: ["fromSelf"],
    });
    expect(item("2026-03-14", 206)).toMatchObject({
      author: { name: "Tide Table Bot", kind: "agent" },
      flags: ["automated"],
    });
    // A reply written the next day names the owner's message in the first day's document.
    expect(item("2026-03-15", 207)).toMatchObject({
      parent: { id: `${CREW}:203`, externalId: `${CREW}:2026-03-14` },
      flags: ["repliesToSelf"],
      words: "David has it, he opens the gate at nine.",
    });
    expect(item("2026-03-15", 207).shown).toBe(
      "> _You: I can take the pier end. Who has the skip key?_\n**08:05** Jamie Lopez: David has it, he opens the gate at nine.",
    );
    expect(item("2026-03-15", 208)).toMatchObject({
      flags: ["edited"],
      shown:
        "**08:06** Jamie Lopez: Meeting point is the south slipway, not the north one. (edited)",
      words: "Meeting point is the south slipway, not the north one.",
    });
    expect(item("2026-03-15", 209)).toMatchObject({
      shown:
        "**08:30** David Lin: (forwarded from Riverside Estate news) Car park B is closed on Sunday morning.",
      words: "Car park B is closed on Sunday morning.",
    });
    expect(item("2026-03-15", 210)).toMatchObject({
      shown: "**08:45** You: [Photo] The skip, already half full",
      words: "The skip, already half full",
    });
    expect(item("2026-03-15", 211).shown).toMatch(/^\*\*09:00\*\* David Lin: \[Voice note, 0:07/u);
    // A same-day reply to the owner.
    expect(item("2026-03-16", 213)).toMatchObject({
      parent: { id: `${CREW}:212` },
      flags: ["repliesToSelf"],
    });

    // A deletion and an edit arriving live change exactly their own items.
    const before = crew("2026-03-16").items!.items;
    const ctrl = (await import("./index.js")).getTelegramWrapsRealController(sourceId)!;
    ctrl.server.pushDelete(CREW, [214]);
    ctrl.server.pushEdit(CREW, 213, "Best turnout yet, thank you 🎉");
    for (let page = 0; page < 40; page++) {
      const result = await instance.sync(cursor);
      for (const doc of result.documents) latest.set(doc.externalId, doc);
      cursor = result.cursor;
      if (!result.hasMore && crew("2026-03-16").items!.items.length === 2) break;
    }
    const after = crew("2026-03-16").items!.items;
    expect(documentItemsProblem(crew("2026-03-16").content, crew("2026-03-16").items)).toBeNull();
    expect(after.map((i) => i.id)).toEqual([`${CREW}:212`, `${CREW}:213`]);
    expect(after[0]!.fingerprint).toBe(before[0]!.fingerprint);
    expect(after[1]!.fingerprint).not.toBe(before[1]!.fingerprint);
    expect(after[1]!.flags).toEqual(["repliesToSelf", "edited"]);
  } finally {
    await instance.dispose?.();
    await definition.disposeContext?.(provider);
  }
  // The real history walk paces its requests; a whole first sync takes seconds.
}, 60_000);
