// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { loadUniverse, resetActiveUniverseCache } from "@omnesis/providers-synth-common";

const ORG = "ORexample01";
const SOURCE_ID = `quo-messages:${ORG}`;

let configDir: string;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "omnesis-quo-synth-"));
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
  return { definition: mod.default, controller: mod.getQuoWrapsRealController };
}

async function createSource() {
  const { definition, controller } = await load();
  const ctx = await definition.createContext!({ accountId: ORG } as never);
  const entry = definition.sources[0]!;
  const instance = await entry.create!(
    {
      sourceId: SOURCE_ID,
      providerId: `quo:${ORG}`,
      accountId: ORG,
      config: { historyDays: 180 },
      // Years after the fixture: only the twin's fixture clock keeps its
      // dated texts inside the history window.
      host: fakeSourceHost({ now: new Date("2031-06-01T00:00:00Z") }),
    } as never,
    ctx,
  );
  return { definition, entry, instance, ctrl: controller(SOURCE_ID)! };
}

test("discovers the universe's organization, and nothing in a universe without a workspace", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  expect(await (await load()).definition.discover?.({ configDir })).toEqual([ORG]);

  vi.resetModules();
  resetActiveUniverseCache();
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "telegram-sync");
  expect(await (await load()).definition.discover?.({ configDir })).toEqual([]);
});

test("every universe seeding Quo names the organization its workspace fixture serves", () => {
  for (const name of ["default", "e2e-minimal"]) {
    const seeded = loadUniverse(name).manifest.sources.filter(
      (s) => s.descriptorId === "quo-messages",
    );
    expect(
      seeded.flatMap((s) => [...s.accountIds]),
      name,
    ).toEqual([ORG]);
  }
});

test("runs the real source over the simulated API: names, self side, groups and threads", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const { definition, entry, instance, ctrl } = await createSource();
  expect(definition.authenticate).toBeUndefined();
  expect(definition.credentials).toBeUndefined();
  // Only the output revision is inherited; the state declaration is not.
  expect(Object.keys(entry.contract ?? {})).toEqual(["outputRevision"]);
  expect(instance.label).toBe("Harbor Lane Studio");

  const page = await instance.sync(null);
  expect(page.hasMore).toBe(false);
  expect(page.documents.map((d) => d.externalId).sort()).toEqual([
    "ACexample0001",
    "ACexample0002",
    "ACexample0003",
    "ACexample0004",
    "ACexample0005",
    "ACexample0006",
    "ACexample0007",
  ]);
  const byId = new Map(page.documents.map((d) => [d.externalId, d]));

  const reply = byId.get("ACexample0002")!;
  expect(reply.title).toBe("Text to +15550100431 (Maya Reeves)");
  expect(reply.metadata.people).toEqual([
    {
      role: "sender",
      identifiers: [
        { kind: "lid", value: `quo:${ORG}` },
        { kind: "phone", value: "+15550100410" },
      ],
    },
    {
      role: "recipient",
      name: "Maya Reeves",
      identifiers: [{ kind: "phone", value: "+15550100431" }],
    },
  ]);
  expect(reply.metadata.extra).toMatchObject({
    fromSelf: true,
    threadId: "CNexamplemaya",
    quoNumberName: "Main line",
  });

  const group = byId.get("ACexample0005")!;
  expect(group.title).toBe("Group text from +15550100433 (David Lin)");
  expect(group.metadata.extra).toMatchObject({ isGroup: true, threadId: "CNexamplesite" });
  expect(byId.get("ACexample0006")!.title).toBe("Text from +15550100434");
  expect(byId.get("ACexample0007")!.content).toContain("_1 attachment (image/jpeg)_");

  // Nothing new upstream: the next walk emits nothing.
  const idle = await instance.sync(page.cursor);
  expect(idle.documents).toEqual([]);

  // A new text, and one listed late below the watermark: exactly those two.
  expect(ctrl.releaseListedLater().map((m) => m.id)).toEqual(["ACexample0008", "ACexample0009"]);
  expect(ctrl.releaseListedLater()).toEqual([]);
  const later = await instance.sync(idle.cursor);
  expect(later.documents.map((d) => d.externalId).sort()).toEqual([
    "ACexample0008",
    "ACexample0009",
  ]);
  expect((await instance.sync(later.cursor)).documents).toEqual([]);

  await instance.dispose?.();
  expect((await load()).controller(SOURCE_ID)).toBeUndefined();
});

test("serves the universe's calls to the real quo-calls source: summary, transcript and voicemail", async () => {
  vi.stubEnv("OMNESIS_SYNTH_UNIVERSE", "default");
  const { definition } = await load();
  const ctx = await definition.createContext!({ accountId: ORG } as never);
  const entry = definition.sources.find((s) => s.id === "quo-calls")!;
  // Only the output revision is inherited; the state declaration is not.
  expect(Object.keys(entry.contract ?? {})).toEqual(["outputRevision"]);
  const instance = await entry.create!(
    {
      sourceId: `quo-calls:${ORG}`,
      providerId: `quo:${ORG}`,
      accountId: ORG,
      config: { historyDays: 180, lookbackHours: 24 },
      host: fakeSourceHost({ now: new Date("2031-06-01T00:00:00Z") }),
    } as never,
    ctx,
  );
  const page = await instance.sync!(null);
  expect(page.hasMore).toBe(false);
  const byId = new Map(page.documents.map((d) => [d.externalId, d]));
  expect([...byId.keys()].sort()).toEqual([
    "ACexamplecall01",
    "ACexamplecall02",
    "ACexamplecall03",
  ]);
  const answered = byId.get("ACexamplecall01")!;
  expect(answered.title).toBe("Call from +15550100431 (Maya Reeves)");
  expect(answered.content).toContain("## Summary");
  expect(answered.content).toContain("**+15550100431 (Maya Reeves)** [0:00]:");
  expect(answered.content).toContain("**Main line (+15550100410)** [0:10]:");
  expect(byId.get("ACexamplecall03")!.title).toBe("Voicemail from +15550100433 (David Lin)");
  await instance.dispose?.();
});

test("every universe seeding Quo calls names the same organization as its texts", () => {
  for (const name of ["default", "e2e-minimal"]) {
    const seeded = loadUniverse(name).manifest.sources.filter(
      (s) => s.descriptorId === "quo-calls",
    );
    expect(
      seeded.flatMap((s) => [...s.accountIds]),
      name,
    ).toEqual([ORG]);
  }
});
