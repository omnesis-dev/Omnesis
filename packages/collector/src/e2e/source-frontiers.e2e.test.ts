// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A watch for something that did not happen, against sources in every
 * condition at once: one that vouches and goes quiet, one that recovers with
 * the reply it had missed, one that can only look, one read by a collector
 * from before any of this, and one that such a collector shares with an
 * updated one.
 *
 * All the watches share one deadline. The older collector's fires at it, as it
 * always has, which also proves that the gateway evaluated every other one and
 * chose to wait.
 */

import "./synth-env.js";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { MultiCollectorHarness, type PairedCollector } from "./multi-collector-harness.js";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 2 * gatewayBootBudgetMs() + 60_000 });

/** Long enough for every watch to be installed and armed before it passes. */
const DEADLINE_MS = 30_000;
const CHAT_REQUEST = "Tell me if nobody answers in the chat in time";
const POLL = { timeout: 90_000, interval: 1_000 };

let harness: MultiCollectorHarness;
let laptop: PairedCollector;
let older: PairedCollector;
let due: number;

const iso = (at: number) => new Date(at).toISOString();
const idOf = (type: string) => `${type}:local`;

interface Report {
  readStartedAt: string;
  sentAt: string;
  vouchedThrough?: string;
  gaps?: string[];
}

const looked = (at: number): Report => ({ readStartedAt: iso(at), sentAt: iso(Date.now()) });
const vouched = (at: number): Report => ({ ...looked(at), vouchedThrough: iso(at) });

/** One finished page, as a collector commits it. */
async function page(
  collector: PairedCollector,
  type: string,
  documents: Array<{ externalId: string; title: string; documentType: string; at: number }>,
  frontier?: Report,
): Promise<void> {
  const response = await fetch(`${harness.gatewayUrl}/documents/with-cursor`, {
    method: "POST",
    headers: { Authorization: `Bearer ${collector.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      providerId: idOf(type),
      sourceId: idOf(type),
      documents: documents.map(({ externalId, title, documentType, at }) => ({
        providerId: idOf(type),
        sourceId: idOf(type),
        externalId,
        title,
        content: `${documentType} ${externalId}`,
        contentHash: `sha256:${externalId}`,
        metadata: { documentType },
        sourceCreatedAt: iso(at),
        sourceUpdatedAt: iso(at),
      })),
      cursor: { at: Date.now() },
      hasMore: false,
      ...(frontier ? { frontier } : {}),
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const stored = (await response.json()) as { ingested?: number };
  expect(stored.ingested).toBe(documents.length);
}

/** Watch a request in the first type for a reply in any of them. */
async function noReply(
  name: string,
  types: string[],
  fingerprint: string,
  request?: string,
): Promise<string> {
  const { watch } = await harness.json<{ watch: { id: string } }>("/admin/watch/watches", {
    method: "POST",
    body: JSON.stringify({
      dsl: {
        watch: {
          name,
          ...(request ? { nl_query: request } : {}),
          nodes: [
            {
              id: "asked",
              type: "source.document_event",
              filter: { source: types[0], event: ["created"], documentType: "request" },
              output_map: { due_at: "$e.title" },
            },
            {
              id: "answered",
              type: "source.document_event",
              filter: { source: types, event: ["created"], documentType: "reply" },
            },
            {
              id: "quiet",
              type: "stateful.wait",
              inputs: { asked: { role: "arm" }, answered: { role: "cancel" } },
              until: { timestamp: ".due_at", if_past: "fire_now" },
              on_collision: "reset",
              output_map: { due_at: "$n.asked.due_at" },
            },
          ],
          ontology_fingerprint: fingerprint,
          firing_policy: "stays_active",
          sink: { input: "quiet", output_map: { due: "$n.quiet.due_at" } },
        },
      },
    }),
  });
  return watch.id;
}

const firings = async (watchId: string): Promise<number> =>
  (
    await harness.json<{ firings: unknown[] }>(
      `/admin/watch/watches/${encodeURIComponent(watchId)}/firings`,
    )
  ).firings.length;

interface Status {
  currency?: { standard: string; heldWatches?: Array<{ id: string; name: string }> };
}
const status = (type: string) =>
  harness.json<Status>(`/admin/sync/status/${encodeURIComponent(idOf(type))}`);
const held = async (type: string): Promise<string[]> =>
  ((await status(type)).currency?.heldWatches ?? []).map((watch) => watch.name).sort();

let watches: Record<"mail" | "chat" | "notes" | "legacy" | "both" | "shared", string>;

beforeAll(async () => {
  harness = new MultiCollectorHarness({ labFeatures: ["watches"] });
  await harness.start();
  await harness.json("/admin/source-document-profiles", {
    method: "POST",
    body: JSON.stringify({
      entries: ["mail-synth", "chat-synth", "notes-synth", "legacy-synth", "shared-synth"].map(
        (sourceType) => ({
          sourceType,
          outputRevision: 1,
          profile: { documentTypes: ["request", "reply"], personRoles: [], metadataFields: [] },
        }),
      ),
    }),
  });
  laptop = await harness.addCollector({
    name: "laptop",
    hostableSourceTypes: ["mail-synth", "chat-synth", "notes-synth", "shared-synth"],
    multiDeviceModes: { "shared-synth": "replicated" },
    syncLease: true,
    sourceFrontiers: {
      "mail-synth": { vouches: true },
      "chat-synth": { vouches: true },
      "notes-synth": { vouches: false },
      "shared-synth": { vouches: false },
    },
  });
  older = await harness.addCollector({
    name: "older-desktop",
    hostableSourceTypes: ["legacy-synth", "shared-synth"],
    multiDeviceModes: { "shared-synth": "replicated" },
    syncLease: true,
  });
  for (const collector of [laptop, older]) {
    for (const type of collector.hostableSourceTypes) {
      if (collector === older && type === "shared-synth") continue;
      await harness.json("/admin/sources/add", {
        method: "POST",
        body: JSON.stringify({
          deviceId: collector.deviceId,
          descriptorId: type,
          accountIds: ["local"],
        }),
      });
    }
  }
  await harness.json(`/admin/sources/${encodeURIComponent(idOf("shared-synth"))}/members`, {
    method: "POST",
    body: JSON.stringify({ deviceId: older.deviceId }),
  });
  const begin = Date.now();
  await page(laptop, "mail-synth", [], vouched(begin));
  await page(laptop, "chat-synth", [], vouched(begin));
  await page(laptop, "notes-synth", [], looked(begin));
  await page(older, "legacy-synth", []);
  await page(laptop, "shared-synth", [], looked(begin));
  const { fingerprint } = await harness.json<{ fingerprint: string }>("/admin/watch/ontology");
  watches = {
    mail: await noReply("no-reply-by-mail", ["mail-synth"], fingerprint),
    chat: await noReply("no-reply-in-chat", ["chat-synth"], fingerprint, CHAT_REQUEST),
    notes: await noReply("no-note", ["notes-synth"], fingerprint),
    legacy: await noReply("no-letter", ["legacy-synth"], fingerprint),
    shared: await noReply("no-shared-note", ["shared-synth"], fingerprint),
    both: await noReply("no-reply-anywhere", ["mail-synth", "notes-synth"], fingerprint),
  };
  due = Date.now() + DEADLINE_MS;
  const request = (type: string) => [
    { externalId: `${type}-ask`, title: iso(due), documentType: "request", at: Date.now() },
  ];
  const now = Date.now();
  await page(laptop, "mail-synth", request("mail"), vouched(now));
  await page(laptop, "chat-synth", request("chat"), vouched(now));
  await page(laptop, "notes-synth", request("notes"), looked(now));
  await page(older, "legacy-synth", request("legacy"));
  await page(older, "shared-synth", request("shared"));
});

afterAll(() => harness?.destroy());

test("only the source nobody can vouch for is taken at the clock's word", async () => {
  await vi.waitFor(async () => expect(await firings(watches.legacy)).toBe(1), POLL);
  expect(Date.now()).toBeGreaterThanOrEqual(due);
  await vi.waitFor(async () => {
    expect(await held("mail-synth")).toEqual(["no-reply-anywhere", "no-reply-by-mail"]);
    expect(await held("chat-synth")).toEqual([CHAT_REQUEST]);
    expect(await held("notes-synth")).toEqual(["no-note", "no-reply-anywhere"]);
  }, POLL);
  for (const name of ["mail", "chat", "notes", "both"] as const) {
    expect(await firings(watches[name]), name).toBe(0);
  }
  const { currency } = await status("legacy-synth");
  expect(currency).toEqual({ standard: "clock" });
});

test("an updated collector that goes away does not hold back the older one it shares with", async () => {
  await vi.waitFor(async () => expect(await firings(watches.shared)).toBe(1), POLL);
  expect(Date.now()).toBeGreaterThanOrEqual(due);
  expect((await status("shared-synth")).currency).toEqual({ standard: "clock" });
});

test("a restart does not turn waiting into an answer", async () => {
  await harness.restartGateway();
  await vi.waitFor(async () => expect(await held("chat-synth")).toEqual([CHAT_REQUEST]), POLL);
  expect(await firings(watches.chat)).toBe(0);
  expect(await firings(watches.mail)).toBe(0);
});

test("a read that could not reach everything settles nothing", async () => {
  await page(laptop, "mail-synth", [], { ...looked(Date.now()), gaps: ["Archive folder"] });
  // A source that can only look is believed for a read that began after the deadline.
  await page(laptop, "notes-synth", [], looked(Date.now()));
  await vi.waitFor(async () => expect(await firings(watches.notes)).toBe(1), POLL);
  expect(await firings(watches.mail)).toBe(0);
  expect(await firings(watches.both)).toBe(0);
  expect(await held("notes-synth")).toEqual([]);
});

test("recovery settles each deadline by what had really happened", async () => {
  await page(
    laptop,
    "chat-synth",
    [{ externalId: "chat-answer", title: "Yes", documentType: "reply", at: due - 5_000 }],
    vouched(Date.now()),
  );
  await page(laptop, "mail-synth", [], vouched(Date.now()));
  await vi.waitFor(async () => {
    expect(await firings(watches.mail)).toBe(1);
    expect(await firings(watches.both)).toBe(1);
    expect(await held("chat-synth")).toEqual([]);
  }, POLL);
  // The reply had been sent in time, however late it was read.
  expect(await firings(watches.chat)).toBe(0);
  expect(await firings(watches.legacy)).toBe(1);
  expect(await firings(watches.notes)).toBe(1);
});
