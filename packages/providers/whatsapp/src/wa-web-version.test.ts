// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, test, expect, vi } from "vitest";
import {
  CLIENT_VERSION_REJECTED_STATUS,
  WaWebVersionResolver,
  clientVersionRejectedMessage,
  formatWaWebVersion,
  type WaVersionLookupResult,
  type WaWebVersionLookups,
} from "./wa-web-version.js";
import type { WAVersion } from "@whiskeysockets/baileys";

const LIVE: WAVersion = [2, 3000, 1056000000];
const PUBLISHED: WAVersion = [2, 3000, 1043000000];
const BUNDLED: WAVersion = [2, 3000, 1035000000];

function lookups(overrides: Partial<WaWebVersionLookups> = {}) {
  const live = vi.fn(async (_signal: AbortSignal): Promise<WaVersionLookupResult> => ({
    version: [...LIVE],
    isLatest: true,
  }));
  const published = vi.fn(async (): Promise<WaVersionLookupResult> => ({
    version: [...PUBLISHED],
    isLatest: true,
  }));
  return { live, published, bundled: BUNDLED, ...overrides };
}

/** A clock the test moves by hand. */
function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("WaWebVersionResolver", () => {
  test("prefers the revision web.whatsapp.com serves", async () => {
    const resolver = new WaWebVersionResolver({ lookups: lookups() });
    await expect(resolver.resolve()).resolves.toEqual({ version: LIVE, source: "whatsapp-web" });
  });

  test("falls back to Baileys' published version when the live lookup throws", async () => {
    const sources = lookups({
      live: vi.fn(async () => {
        throw new Error("network unreachable");
      }),
    });
    const resolver = new WaWebVersionResolver({ lookups: sources });
    await expect(resolver.resolve()).resolves.toEqual({
      version: PUBLISHED,
      source: "baileys-published",
    });
  });

  test("falls back when the live lookup could not find a revision", async () => {
    // Baileys reports a failed lookup by returning its bundled version with
    // isLatest: false rather than throwing.
    const sources = lookups({
      live: vi.fn(async () => ({ version: [...BUNDLED], isLatest: false, error: "no match" })),
    });
    const resolver = new WaWebVersionResolver({ lookups: sources });
    await expect(resolver.resolve()).resolves.toMatchObject({ source: "baileys-published" });
  });

  test("ignores a malformed live version", async () => {
    const sources = lookups({
      live: vi.fn(async () => ({ version: [2, 3000, Number.NaN], isLatest: true })),
    });
    const resolver = new WaWebVersionResolver({ lookups: sources });
    await expect(resolver.resolve()).resolves.toMatchObject({ source: "baileys-published" });
  });

  test("uses the bundled version when both lookups fail", async () => {
    const sources = lookups({
      live: vi.fn(async () => {
        throw new Error("offline");
      }),
      published: vi.fn(async () => ({ version: [...BUNDLED], isLatest: false, error: "offline" })),
    });
    const resolver = new WaWebVersionResolver({ lookups: sources });
    await expect(resolver.resolve()).resolves.toEqual({ version: BUNDLED, source: "bundled" });
  });

  test("a lookup that never answers cannot stall the connect", async () => {
    let aborted = false;
    const sources = lookups({
      live: vi.fn(
        (signal: AbortSignal) =>
          new Promise<WaVersionLookupResult>(() => {
            signal.addEventListener("abort", () => {
              aborted = true;
            });
          }),
      ),
      published: vi.fn(() => new Promise<WaVersionLookupResult>(() => {})),
    });
    const resolver = new WaWebVersionResolver({ lookups: sources, lookupTimeoutMs: 5 });
    await expect(resolver.resolve()).resolves.toEqual({ version: BUNDLED, source: "bundled" });
    expect(aborted).toBe(true);
  });

  test("reuses the resolved version until it expires", async () => {
    const sources = lookups();
    const time = clock();
    const resolver = new WaWebVersionResolver({ lookups: sources, ttlMs: 60_000, now: time.now });
    await resolver.resolve();
    time.advance(59_000);
    await resolver.resolve();
    expect(sources.live).toHaveBeenCalledTimes(1);
    time.advance(1_000);
    await resolver.resolve();
    expect(sources.live).toHaveBeenCalledTimes(2);
  });

  test("concurrent connects share one lookup", async () => {
    const sources = lookups();
    const resolver = new WaWebVersionResolver({ lookups: sources });
    const [a, b] = await Promise.all([resolver.resolve(), resolver.resolve()]);
    expect(a).toEqual(b);
    expect(sources.live).toHaveBeenCalledTimes(1);
  });

  test("a rejected version is looked up again, no sooner than the minimum interval", async () => {
    const newer: WAVersion = [2, 3000, 1057000000];
    const live = vi.fn(async (_signal: AbortSignal): Promise<WaVersionLookupResult> => ({
      version: [...LIVE],
      isLatest: true,
    }));
    const sources = lookups({ live });
    const time = clock();
    const resolver = new WaWebVersionResolver({
      lookups: sources,
      minLookupIntervalMs: 60_000,
      now: time.now,
    });
    const first = await resolver.resolve();
    resolver.markRejected(formatWaWebVersion(first.version));

    // A reconnect burst right after the rejection does not hammer the lookup.
    time.advance(10_000);
    await expect(resolver.resolve()).resolves.toEqual(first);
    expect(live).toHaveBeenCalledTimes(1);

    live.mockImplementationOnce(async () => ({ version: [...newer], isLatest: true }));
    time.advance(50_000);
    await expect(resolver.resolve()).resolves.toEqual({ version: newer, source: "whatsapp-web" });
    expect(live).toHaveBeenCalledTimes(2);

    // The new answer is cached again until it too is rejected or expires.
    time.advance(120_000);
    await resolver.resolve();
    expect(live).toHaveBeenCalledTimes(2);
  });

  test("a rejection of some other version leaves the cached one in place", async () => {
    const sources = lookups();
    const time = clock();
    const resolver = new WaWebVersionResolver({ lookups: sources, now: time.now });
    await resolver.resolve();
    resolver.markRejected("2.3000.1");
    time.advance(120_000);
    await resolver.resolve();
    expect(sources.live).toHaveBeenCalledTimes(1);
  });
});

describe("clientVersionRejectedMessage", () => {
  test("names the status, the advertised version and what to do", () => {
    const message = clientVersionRejectedMessage(10, "2.3000.1043000000");
    expect(message).toContain(`statusCode=${CLIENT_VERSION_REJECTED_STATUS}`);
    expect(message).toContain("after 10 attempts");
    expect(message).toContain("WhatsApp Web 2.3000.1043000000");
    expect(message).toContain("web.whatsapp.com");
    expect(message).toContain("update Omnesis");
  });

  test("reads naturally without a known version", () => {
    expect(clientVersionRejectedMessage(10, undefined)).toContain(
      "after 10 attempts with its WhatsApp Web version.",
    );
  });
});
