// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { join } from "node:path";
import { describe, test, expect, beforeAll, afterAll } from "vitest";
import Database from "better-sqlite3";
import realWeb from "@omnesis/provider-web";
import {
  MINIMUM_CLIENT_VERSIONS,
  compareProductVersions,
  GATEWAY_PREVIEW_STORE_FILE,
} from "@omnesis/core";
import { defaultScopesForDeviceKind } from "@omnesis/types";
import {
  CapturePolicyClient,
  PushClient,
  pair,
  buildWebPageDocument,
  buildPageVisit,
  PAGE_VISITS_SCHEMA,
  type FetchLike,
  type FetchLikeResponse,
  type DurableStore,
} from "@omnesis/extension";
import { provesGateway } from "@omnesis/extension/chrome/gateway-proof";
import { GatewayRoute } from "@omnesis/extension/chrome/gateway-route";
import { judgeCaptureUrl } from "@omnesis/provider-web/capture-policy";
import { FakeHostTailscale } from "./fake-host-tailscale.js";
import { gatewayLogTail } from "./gateway-request.js";
import { waitForCondition } from "./multi-collector-harness.js";
import { SyntheticE2EHarness } from "./synth-harness.js";

/**
 * Headline spawned-gateway E2E for the browser-capture push path.
 *
 * This is the true end-to-end for a push-based producer: it boots a REAL gateway
 * (SyntheticE2EHarness), mints a `browser` device + `write:web` token via the
 * REAL pairing handshake, and then drives the EXACT push module the MV3
 * extension bundles (`@omnesis/extension`) under Node — injecting Node's
 * `fetch` and an in-memory durable store — to POST `webpage` documents and
 * `page_visits` rows to the real `POST /documents` / `POST /analytics/ingest`.
 *
 * The extension pushes to the unified `web` source with
 * `documentType: "webpage"` and keys each doc on
 * `external_id = SHA256(normalizeUrl(url))`, so repeated captures of the same
 * URL collapse to one row.
 *
 * It asserts all six points the frozen Design "Testing & verification"
 * subsection spells out:
 *   (1) the `write:web` token is accepted for `web` docs and rejected
 *       for any other write;
 *   (2) a pushed page is indexed and returned by search;
 *   (3) both planes are queryable (content doc + `page_visits` row carrying
 *       `visited_at`);
 *   (4) re-pushing the same normalized URL upserts (no duplicate) and a changed
 *       text body updates the existing doc;
 *   (5) a host in the aggregated owned-domains set is refused by the capture
 *       policy the gateway serves;
 *   (6) the queue drains across simulated gateway downtime + 429/503 backoff
 *       with no loss;
 *   (7) the capture settings live on the gateway: an exclusion, a pause and a
 *       purge made through the policy client are what the gateway serves back,
 *       and a page deleted for good is named in the policy and refused on
 *       re-push, while a copy-only delete lets the page return.
 *   (8) a running browser keeps its device row's version current without a
 *       re-pair: the version it reports on its probe and its pushes replaces
 *       the one it paired with, a malformed report changes nothing, and a
 *       repeated identical report writes nothing;
 *   (9) a page screenshot is refused while the shared policy has screenshots
 *       off, is stored behind its page once they are on, is served back with
 *       its type and an ETag and named on the document, and is deleted with
 *       its page — deleted for good, or purged with an excluded domain;
 *   (10) the built-in mail, messaging and password-manager sites and
 *       credential paths are refused with no policy entry at all — by the
 *       browser's judge and again by the gateway on ingest;
 *   (11) a page pushed with credentials in its text — by a browser that did
 *       not redact them — is stored with them redacted, on both planes;
 *   (12) an address the gateway gets later reaches a paired browser in its
 *       policy when it asks, and in no public answer; the gateway proves itself
 *       there to the browser's own token; when the paired address stops
 *       answering, a page and its visit arrive through the other one, once
 *       even when the first address had taken them, and the paired address is
 *       used again when it is back.
 *
 * All fixtures are invented (example.com hosts, fictional titles/text) — never
 * real corpus.
 */

/** The spawned gateway's log, set once it boots. */
let gatewayLogPath: string | undefined;

/**
 * Adapt Node's global fetch to the push module's minimal `FetchLike`. A 5xx
 * body is sanitized to a request id, so the gateway's own account of it is
 * printed beside the failing test before teardown deletes the log.
 */
const nodeFetch: FetchLike = async (url, init) => {
  const res = await fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.method === "GET" ? undefined : init.body,
  });
  if (res.status >= 500) {
    process.stderr.write(
      `${init.method} ${url} → ${res.status}${gatewayLogTail(gatewayLogPath)}\n`,
    );
  }
  return {
    status: res.status,
    headers: { get: (name: string) => res.headers.get(name) },
    text: () => res.text(),
  };
};

/** In-memory durable store — survives "restart" by re-instantiating the client. */
class MemStore implements DurableStore {
  readonly data = new Map<string, string>();
  get(key: string): Promise<string | undefined> {
    return Promise.resolve(this.data.get(key));
  }
  set(key: string, value: string): Promise<void> {
    this.data.set(key, value);
    return Promise.resolve();
  }
}

/**
 * SHA-256 hex over the same bytes the extension hashes (`TextEncoder` UTF-8) —
 * the gateway's own `computeContentHash` is byte-for-byte equal, so an
 * unchanged-text re-push is a gateway no-op (criterion 4).
 */
async function hashText(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Invented credentials, assembled at run time so no scanner matches this file. */
const FAKE_GITHUB_TOKEN = ["gh", "p_", "Q7rT2mX9pL4vN8kB3cZ6wY1hJ5dF0sGaAbCd"].join("");
const FAKE_JWT = [
  "ey",
  "JhbGciOiJIUzI1NiJ9",
  ".ey",
  "JzdWIiOiJmaWN0aW9uYWwifQ",
  ".c2lnbmF0dXJl",
].join("");

describe("Browser-capture push path (spawned gateway)", () => {
  const tailscale = new FakeHostTailscale();
  let harness: SyntheticE2EHarness;
  let gatewayUrl: string;
  let webToken: string;
  let scopes: string[];
  let browserProfile: { deviceId: string; label: string };

  beforeAll(async () => {
    harness = new SyntheticE2EHarness({
      gatewayMode: "stable",
      extraGatewayEnv: tailscale.env,
    });
    await harness.start();
    gatewayUrl = harness.gatewayUrl;
    gatewayLogPath = harness.getGatewayLogPath();

    // 1. Mint a `browser` pairing code via the real admin endpoint WITHOUT
    //    naming scopes, so the gateway's own default grant for a browser device
    //    is what the extension receives — exactly what `omnesis devices pair
    //    --kind browser` and the portal do. Spelling the scopes out here would
    //    let the default drift without this suite noticing.
    const minted = (await harness.gatewayJson("/admin/devices/pair", {
      method: "POST",
      body: JSON.stringify({
        name: "Browser extension (E2E)",
        kind: "browser",
      }),
    })) as { pairingCode: string };
    expect(minted.pairingCode, "admin pair must mint a code").toBeTruthy();

    // 2. Redeem it through the EXTENSION's own pairing handshake (the same
    //    `pair()` the options page calls) against the real public
    //    POST /devices/pair.
    const result = await pair(gatewayUrl, minted.pairingCode, nodeFetch, "Personal");
    webToken = result.token;
    scopes = result.scopes;
    browserProfile = { deviceId: result.device.id, label: "Personal" };
  }, 180000);

  afterAll(async () => {
    await harness.destroy();
    tailscale.remove();
  }, 15000);

  /** A fresh PushClient over a fresh store (the common case). */
  function newClient(store: DurableStore, fetchImpl: FetchLike = nodeFetch, backoff = {}) {
    return new PushClient({
      gatewayUrl,
      token: webToken,
      fetch: fetchImpl,
      store,
      backoff,
    });
  }

  async function sql(query: string): Promise<{ columns: string[]; rows: unknown[][] }> {
    return (await harness.gatewayJson("/analytics/sql", {
      method: "POST",
      body: JSON.stringify({ sql: query }),
    })) as { columns: string[]; rows: unknown[][] };
  }

  async function searchDocs(q: string): Promise<Array<{ id: string; source_id: string }>> {
    const res = (await harness.gatewayJson(
      `/documents/search?q=${encodeURIComponent(q)}&limit=200`,
    )) as { results?: Array<{ id: string; source_id: string }> };
    return res.results ?? [];
  }

  /** Total content docs attributed to the unified `web` source (single-instance). */
  async function webDocCount(): Promise<number> {
    const res = (await harness.gatewayJson("/documents/count/web")) as { count: number };
    return res.count;
  }

  test("(1) the pairing handshake yields a write:web-only token", () => {
    expect(scopes).toEqual(["write:web"]);
    // The grant came from the gateway's default for the `browser` kind (the mint
    // above names no scopes), so this also pins that default to what the
    // extension's `pair()` insists on.
    expect(scopes).toEqual(defaultScopesForDeviceKind("browser"));
  });

  test("(1) the write:web token is rejected for a non-web write", async () => {
    // Attempt a gmail-scoped write with the web token: the gateway's
    // per-source-type scope check must forbid it (403).
    const res = await fetch(`${gatewayUrl}/documents`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${webToken}`,
      },
      body: JSON.stringify({
        documents: [
          {
            providerId: "gmail",
            sourceId: "gmail:someone@example.com",
            externalId: "gmail-msg-1",
            title: "Should be forbidden",
            content: "A token scoped to write:web must not write a gmail doc.",
            contentHash: await hashText("forbidden"),
            metadata: { documentType: "email" },
            sourceCreatedAt: new Date().toISOString(),
            sourceUpdatedAt: new Date().toISOString(),
          },
        ],
      }),
    });
    expect(res.status, "a non-web write must be forbidden").toBe(403);
  });

  test("(1b) probeAuth verifies a live token without writing, and flags a dead one", async () => {
    // The proactive liveness probe is what lets an IDLE extension (empty queue)
    // discover a revoked token — the passive model only ever learned that from
    // draining a real document. Prove it against the real gateway on both a live
    // and a dead token.

    // A valid token: the empty-batch probe is accepted, writes nothing, and
    // records reachability with a fresh liveness beacon. It deliberately does
    // not claim page-delivery health: an empty batch proves no page was written.
    const liveStore = new MemStore();
    const liveClient = newClient(liveStore);
    const beforeWebDocs = await webDocCount();
    const ok = await liveClient.probeAuth();
    expect(ok, "a live write:web token probes healthy").toEqual({ reachable: true, auth: "ok" });
    expect(await liveClient.getHealth()).toBeNull();
    expect(await liveClient.getConnectivity()).toMatchObject({ reachable: true });
    expect(await liveClient.getLastCheckedAt(), "the probe stamps the beacon").not.toBeNull();
    expect(await webDocCount(), "the probe writes no document").toBe(beforeWebDocs);

    // A garbage/revoked token: the gateway 401s, so the probe reports auth
    // failed and writes an unhealthy snapshot — the signal the badge/popup turn
    // into a "re-pair this browser" prompt, even with nothing queued.
    const deadClient = new PushClient({
      gatewayUrl,
      token: "omn_deadbeefdeadbeefdeadbeefdeadbeef",
      fetch: nodeFetch,
      store: new MemStore(),
    });
    const bad = await deadClient.probeAuth();
    expect(bad.reachable, "the gateway answered (401), so it's reachable").toBe(true);
    expect(bad.auth, "a revoked/unknown token probes failed").toBe("failed");
    expect(await deadClient.getHealth()).toMatchObject({ ok: false });
  });

  test("(2)+(3) a pushed page is indexed, searchable, and queryable on both planes", async () => {
    const store = new MemStore();
    const client = newClient(store);

    const url = "https://docs.example.com/guides/quasar-ledger";
    const text =
      "The Quasar Ledger reconciliation guide explains how to balance the monthly Stellar Sound ledger and resolve drift between the Northstar accounts.";
    const visitedAt = new Date().toISOString();
    const hash = await hashText(text);

    await client.enqueueDocument(
      await buildWebPageDocument({
        normalizedUrl: url,
        title: "Quasar Ledger reconciliation guide",
        text,
        contentHash: hash,
        visitedAt,
        browserProfile,
      }),
    );
    await client.enqueueVisit(
      buildPageVisit({
        normalizedUrl: url,
        title: "Quasar Ledger reconciliation guide",
        visitedAt,
        dwellMs: 8200,
        browserProfile,
      }),
    );

    const result = await client.drain();
    expect(result.delivered, "both items delivered, none retained/dropped").toBe(2);
    expect(await client.queueDepth()).toBe(0);

    // Content plane: the doc exists and is attributed to the `web` source.
    const contentDocs = await searchDocs("Quasar Ledger reconciliation");
    const webDoc = contentDocs.find((d) => d.source_id.split(":")[0] === "web");
    expect(webDoc, "the captured page must be returned by search as a web doc").toBeDefined();
    const stored = (await harness.gatewayJson(`/documents/${webDoc!.id}`)) as {
      metadata: string;
    };
    const metadata = JSON.parse(stored.metadata) as { extra?: Record<string, unknown> };
    expect(metadata.extra).toMatchObject({
      browserDeviceId: browserProfile.deviceId,
      browserProfileLabel: "Personal",
    });

    // It is genuinely searchable through the full pipeline too (BM25/LIKE), not
    // just present in the table.
    await harness.refreshSearchSnapshot();
    const reSearch = await searchDocs("Stellar Sound ledger");
    expect(reSearch.some((d) => d.source_id.split(":")[0] === "web")).toBe(true);

    // Analytics plane: the page_visits row carries visited_at.
    const visits = await sql(
      `SELECT url, domain, title, visited_at, dwell_ms, browser_device_id, browser_profile_label FROM page_visits WHERE url = '${url}'`,
    );
    expect(visits.rows.length, "exactly one visit row").toBe(1);
    const row = Object.fromEntries(visits.columns.map((c, i) => [c, visits.rows[0]![i]]));
    expect(row.domain).toBe("docs.example.com");
    expect(row.visited_at, "page_visits row must carry visited_at").toBeTruthy();
    expect(Number(row.dwell_ms)).toBe(8200);
    expect(row.browser_device_id).toBe(browserProfile.deviceId);
    expect(row.browser_profile_label).toBe("Personal");
  });

  test("(3) the extension's page_visits schema matches the real provider's verbatim", () => {
    // The push module carries a browser-bundle-safe mirror of the schema (it
    // can't import @omnesis/source-sdk). It must stay byte-equal to the schema
    // the gateway registers from @omnesis/provider-web (the source that now owns
    // the page_visits plane).
    const realVisits = realWeb.analyticsSchemas?.find((s) => s.tableName === "page_visits");
    expect(realVisits).toBeDefined();
    expect(PAGE_VISITS_SCHEMA).toEqual(realVisits);
  });

  test("(3b) the push source self-registers in the sources list on first ingest", async () => {
    // A push source must surface in the sources list automatically once it
    // ingests — no manual "Add", the way Apple Health appears after the iOS
    // app pushes. Pairing only created the `browser` device; it's the first
    // ingest (in (2)+(3) above) that must register the `web` source row.
    const page = (await harness.gatewayJson("/admin/sources")) as {
      items: Array<{ id: string; type?: string }>;
    };
    const web = page.items.find((s) => s.id.split(":")[0] === "web");
    expect(web, "the web source must auto-register after a push").toBeDefined();
  });

  test("(4) re-pushing the same URL upserts; unchanged text is a no-op, changed text updates", async () => {
    // The `web` source is single-instance, so its total doc count moves by
    // exactly one when a genuinely new URL lands and by zero on any re-push of
    // a URL already captured (upsert by externalId derived from the normalized URL).
    const url = "https://blog.example.org/posts/aurora-release-notes";
    const v1 = "Aurora 1.0 release notes: initial launch of the Aurora workspace sync engine.";

    const before = await webDocCount();

    // First push of a brand-new URL → +1 doc.
    let client = newClient(new MemStore());
    await client.enqueueDocument(
      await buildWebPageDocument({
        normalizedUrl: url,
        title: "Aurora release notes",
        text: v1,
        contentHash: await hashText(v1),
        visitedAt: new Date().toISOString(),
      }),
    );
    expect((await client.drain()).delivered).toBe(1);
    expect(await webDocCount(), "a new URL adds exactly one doc").toBe(before + 1);

    // Re-push identical text (a fresh client / restart over the same gateway)
    // → upsert, no new doc.
    client = newClient(new MemStore());
    await client.enqueueDocument(
      await buildWebPageDocument({
        normalizedUrl: url,
        title: "Aurora release notes",
        text: v1,
        contentHash: await hashText(v1),
        visitedAt: new Date().toISOString(),
      }),
    );
    expect((await client.drain()).delivered).toBe(1);
    expect(await webDocCount(), "identical re-push must not duplicate").toBe(before + 1);

    // Push changed text for the SAME normalized URL → still one doc, updated.
    const v2 =
      "Aurora 1.1 release notes: adds conflict-free merge and a faster Aurora workspace sync engine.";
    client = newClient(new MemStore());
    await client.enqueueDocument(
      await buildWebPageDocument({
        normalizedUrl: url,
        title: "Aurora release notes",
        text: v2,
        contentHash: await hashText(v2),
        visitedAt: new Date().toISOString(),
      }),
    );
    expect((await client.drain()).delivered).toBe(1);
    expect(await webDocCount(), "changed text upserts, still one doc").toBe(before + 1);

    await harness.refreshSearchSnapshot();
    const updated = await searchDocs("conflict-free merge");
    expect(
      updated.some((d) => d.source_id.split(":")[0] === "web"),
      "the updated text must be searchable on the same doc",
    ).toBe(true);
  });

  test("(5) an owned-domains host is refused by the policy the gateway serves", async () => {
    // The gateway aggregates each web-app source's `ownedWebDomains` and folds
    // the union into the capture policy a browser reads with its own token.
    const policy = await new CapturePolicyClient(gatewayUrl, webToken, nodeFetch).read();
    expect(
      policy.ownedDomains.length,
      "the gateway must serve a non-empty owned-domains set",
    ).toBeGreaterThan(0);

    const context = { gatewayHost: new URL(gatewayUrl).hostname, now: Date.now() };
    const ownedHost = policy.ownedDomains[0]!;
    expect(judgeCaptureUrl(policy, `https://${ownedHost}/some/private/page`, context)).toEqual({
      allowed: false,
      reason: "owned-domain",
    });
    expect(judgeCaptureUrl(policy, "https://longtail.example.net/post", context)).toEqual({
      allowed: true,
    });
    // The gateway's own host is refused by the browser, not by the gateway.
    expect(judgeCaptureUrl(policy, `${gatewayUrl}/portal/search`, context)).toEqual({
      allowed: false,
      reason: "gateway-host",
    });
  });

  test("(6) the queue drains across downtime + 429/503 backoff with no loss", async () => {
    const store = new MemStore();
    // Fast backoff so the test doesn't wait real seconds.
    const client = newClient(store, undefined, { baseMs: 1, maxMs: 5, factor: 2 });

    const url = "https://status.example.com/incident/aurora-degradation";
    const text =
      "Incident report: the Aurora sync engine experienced elevated latency for 12 minutes.";
    const visitedAt = new Date().toISOString();
    const docsBefore = await webDocCount();
    await client.enqueueDocument(
      await buildWebPageDocument({
        normalizedUrl: url,
        title: "Aurora incident report",
        text,
        contentHash: await hashText(text),
        visitedAt,
      }),
    );
    await client.enqueueVisit(
      buildPageVisit({
        normalizedUrl: url,
        title: "Aurora incident report",
        visitedAt,
        dwellMs: 6000,
      }),
    );
    expect(await client.queueDepth(), "two items queued").toBe(2);

    // Phase A — gateway "down": every push is a network error. Nothing delivered,
    // nothing lost (items retained in the durable store).
    const downFetch: FetchLike = () => Promise.reject(new Error("ECONNREFUSED"));
    const downClient = new PushClient({
      gatewayUrl,
      token: webToken,
      fetch: downFetch,
      store,
      backoff: { baseMs: 1, maxMs: 5, factor: 2 },
    });
    const downResult = await downClient.drain();
    expect(downResult.delivered).toBe(0);
    expect(await downClient.queueDepth(), "no item lost during downtime").toBe(2);

    // Phase B — gateway returns 429 then 503 before recovering. Wrap the real
    // fetch so the first two attempts per item are throttled/unavailable.
    let throttleBudget = 2;
    const flakyFetch: FetchLike = async (u, init) => {
      if (throttleBudget > 0) {
        throttleBudget -= 1;
        const status = throttleBudget === 1 ? 429 : 503;
        const headers: Record<string, string> = status === 429 ? { "retry-after": "0" } : {};
        const resp: FetchLikeResponse = {
          status,
          headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
          text: () => Promise.resolve('{"error":"slow down"}'),
        };
        return resp;
      }
      return nodeFetch(u, init);
    };
    const flakyClient = new PushClient({
      gatewayUrl,
      token: webToken,
      fetch: flakyFetch,
      store,
      backoff: { baseMs: 1, maxMs: 5, factor: 2 },
    });

    // Drain repeatedly until the queue empties; backoff intervals are ~1-5ms.
    let guard = 0;
    while ((await flakyClient.queueDepth()) > 0 && guard < 50) {
      await flakyClient.drain();
      await new Promise((r) => setTimeout(r, 8));
      guard += 1;
    }
    expect(await flakyClient.queueDepth(), "queue must fully drain after recovery").toBe(0);

    // No loss: the doc landed (one new web doc) and the visit landed.
    expect(await webDocCount(), "the doc survived the outage").toBe(docsBefore + 1);
    const visits = await sql(`SELECT COUNT(*) AS n FROM page_visits WHERE url = '${url}'`);
    expect(Number(visits.rows[0]![0]), "the visit survived the outage").toBe(1);
  });

  test("(7) capture settings live on the gateway and every edit is what it serves back", async () => {
    const client = new CapturePolicyClient(gatewayUrl, webToken, nodeFetch);
    const before = await client.read();
    expect(before.excludedDomains).toEqual([]);
    expect(before.pause).toBeNull();

    // A page captured from a domain about to be excluded.
    const store = new MemStore();
    const push = newClient(store);
    const excludedUrl = "https://ledger.example.net/statements/2026-02";
    const keptUrl = "https://notes.example.org/reading-list";
    for (const url of [excludedUrl, keptUrl]) {
      await push.enqueueDocument(
        await buildWebPageDocument({
          normalizedUrl: url,
          title: `Invented page at ${url}`,
          text: `Invented body for ${url}, long enough to be kept by the extractor and indexed.`,
          contentHash: await hashText(url),
          visitedAt: new Date().toISOString(),
          browserProfile,
        }),
      );
    }
    expect((await push.drain()).delivered).toBe(2);
    const docsBefore = await webDocCount();

    // Excluding with a purge removes the domain's captured pages for good.
    const excluded = await client.addExcludedDomain("https://Ledger.Example.net/x", true);
    expect(excluded.purged).toBe(1);
    expect(excluded.policy.excludedDomains).toEqual(["ledger.example.net"]);
    expect(await webDocCount()).toBe(docsBefore - 1);
    const excludedId = (
      await buildWebPageDocument({
        normalizedUrl: excludedUrl,
        title: "x",
        text: "x",
        contentHash: "x",
        visitedAt: new Date().toISOString(),
        browserProfile,
      })
    ).externalId;
    expect(excluded.policy.removedPages).toContain(excludedId);

    // The pause is shared state too, and reads back with its deadline.
    const until = Date.now() + 60 * 60 * 1000;
    expect((await client.setPause(until)).pause).toEqual({ until });
    expect((await client.read()).pause).toEqual({ until });
    expect((await client.clearPause()).pause).toBeNull();

    // A second reader (another browser) sees the same settings.
    const sibling = await new CapturePolicyClient(gatewayUrl, webToken, nodeFetch).read();
    expect(sibling.excludedDomains).toEqual(["ledger.example.net"]);
    expect((await client.removeExcludedDomain("ledger.example.net")).excludedDomains).toEqual([]);

    // Deleting a page for good names it in the policy and refuses its re-push;
    // deleting a copy only lets the source bring the page back.
    const keptDoc = (await searchDocs("reading-list")).find((d) => d.source_id === "web");
    expect(keptDoc, "the kept page is searchable").toBeDefined();
    await harness.gatewayJson(`/documents/${keptDoc!.id}`, { method: "DELETE" });
    const keptId = (
      await buildWebPageDocument({
        normalizedUrl: keptUrl,
        title: "x",
        text: "x",
        contentHash: "x",
        visitedAt: new Date().toISOString(),
        browserProfile,
      })
    ).externalId;
    expect((await client.read()).removedPages).toContain(keptId);

    const retry = newClient(new MemStore());
    await retry.enqueueDocument(
      await buildWebPageDocument({
        normalizedUrl: keptUrl,
        title: "Invented reading list, revisited",
        text: "The same invented reading list page, pushed again after it was deleted for good.",
        contentHash: await hashText("revisited"),
        visitedAt: new Date().toISOString(),
        browserProfile,
      }),
    );
    const result = await retry.drain();
    expect(result).toMatchObject({ delivered: 0, suppressed: 1, retained: 0, dropped: 0 });
    expect(await retry.getRecentDeliveries()).toEqual([]);
    expect(await webDocCount()).toBe(docsBefore - 2);

    // A copy-only delete of another page: it comes back on the next push.
    const returningUrl = "https://recipes.example.org/soup";
    const returning = newClient(new MemStore());
    const pushReturning = async (text: string) => {
      await returning.enqueueDocument(
        await buildWebPageDocument({
          normalizedUrl: returningUrl,
          title: "Invented soup recipe",
          text,
          contentHash: await hashText(text),
          visitedAt: new Date().toISOString(),
          browserProfile,
        }),
      );
      return returning.drain();
    };
    expect(
      (await pushReturning("An invented soup recipe with enough words to index.")).delivered,
    ).toBe(1);
    const returningDoc = (await searchDocs("soup recipe")).find((d) => d.source_id === "web");
    expect(returningDoc).toBeDefined();
    await harness.gatewayJson(`/documents/${returningDoc!.id}?tombstone=0`, { method: "DELETE" });
    expect((await client.read()).removedPages).not.toContain(returningDoc!.id);
    expect(
      (await pushReturning("The invented soup recipe, captured again after a copy-only delete."))
        .delivered,
    ).toBe(1);
    expect((await searchDocs("soup recipe")).some((d) => d.source_id === "web")).toBe(true);
  });
  test("(9) a page screenshot is stored behind its page, served back, and deleted with it", async () => {
    const policy = new CapturePolicyClient(gatewayUrl, webToken, nodeFetch);
    expect((await policy.read()).screenshots).toEqual({ enabled: false });

    /** An invented WebP: the RIFF/WEBP framing the gateway checks, then filler. */
    const image = Buffer.alloc(2_048, 7);
    image.write("RIFF", 0, "ascii");
    image.write("WEBP", 8, "ascii");

    const pageUrl = "https://gallery.example.org/invented-exhibit";
    const text = "An invented exhibition page with enough words to be worth a preview.";
    const page = await buildWebPageDocument({
      normalizedUrl: pageUrl,
      title: "Invented exhibition",
      text,
      contentHash: await hashText(text),
      visitedAt: new Date().toISOString(),
      browserProfile,
    });
    const screenshot = (contentHash: string) => ({
      providerId: "web",
      sourceId: "web",
      externalId: page.externalId,
      contentHash,
      contentType: "image/webp" as const,
      width: 1280,
      height: 800,
      capturedAt: new Date().toISOString(),
      image: image.toString("base64"),
    });

    /** The document id, and whether the preview store holds a row for it. */
    const documentIdOf = (externalId: string): string | undefined => {
      const db = new Database(harness.getDbPath(), { readonly: true });
      try {
        return db
          .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
          .get(externalId)?.id;
      } finally {
        db.close();
      }
    };
    const previewRows = (documentId: string): number => {
      const db = new Database(join(harness.getConfigDir(), GATEWAY_PREVIEW_STORE_FILE), {
        readonly: true,
      });
      try {
        return db
          .prepare<[string], { n: number }>(
            "SELECT COUNT(*) AS n FROM document_previews WHERE document_id = ?",
          )
          .get(documentId)!.n;
      } finally {
        db.close();
      }
    };

    // Off: the page lands, its screenshot is refused and leaves the queue quietly.
    const off = newClient(new MemStore());
    await off.enqueueDocument(page);
    await off.enqueuePreview(screenshot("first"));
    expect(await off.drain()).toMatchObject({ delivered: 1, suppressed: 1, retained: 0 });
    const documentId = documentIdOf(page.externalId);
    expect(documentId, "the page was stored").toBeDefined();
    expect((await harness.gatewayFetch(`/documents/${documentId}/preview`)).status).toBe(404);

    // On: the shot is uploaded after its page and served back.
    expect((await policy.setScreenshots(true)).screenshots).toEqual({ enabled: true });
    const on = newClient(new MemStore());
    await on.enqueueDocument(page);
    await on.enqueuePreview(screenshot("second"));
    expect(await on.drain()).toMatchObject({ delivered: 2, suppressed: 0, retained: 0 });
    expect(await on.previewWanted(page.externalId, "second")).toBe(false);

    const served = await harness.gatewayFetch(`/documents/${documentId}/preview`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/webp");
    expect(served.headers.get("cache-control")).toMatch(/^private/);
    const etag = served.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(Buffer.from(await served.arrayBuffer())).toEqual(image);
    const notModified = await harness.gatewayFetch(`/documents/${documentId}/preview`, {
      headers: { "If-None-Match": etag! },
    });
    expect(notModified.status).toBe(304);
    const doc = (await harness.gatewayJson(`/documents/${documentId}`)) as {
      preview?: { url: string; contentType: string; width: number; height: number };
    };
    expect(doc.preview).toMatchObject({
      url: `/documents/${documentId}/preview`,
      contentType: "image/webp",
      width: 1280,
      height: 800,
    });
    expect(previewRows(documentId!)).toBe(1);

    // Deleted for good: the preview goes with the page.
    await harness.gatewayJson(`/documents/${documentId}`, { method: "DELETE" });
    expect(previewRows(documentId!)).toBe(0);
    expect((await harness.gatewayFetch(`/documents/${documentId}/preview`)).status).toBe(404);

    // Purged with an excluded domain: the preview goes with the page.
    const purgedUrl = "https://archive.example.net/invented-catalogue";
    const purgedText = "An invented catalogue page on a domain about to be excluded.";
    const purgedPage = await buildWebPageDocument({
      normalizedUrl: purgedUrl,
      title: "Invented catalogue",
      text: purgedText,
      contentHash: await hashText(purgedText),
      visitedAt: new Date().toISOString(),
      browserProfile,
    });
    const purger = newClient(new MemStore());
    await purger.enqueueDocument(purgedPage);
    await purger.enqueuePreview({ ...screenshot("third"), externalId: purgedPage.externalId });
    expect((await purger.drain()).delivered).toBe(2);
    const purgedId = documentIdOf(purgedPage.externalId)!;
    expect(previewRows(purgedId)).toBe(1);
    expect((await policy.addExcludedDomain("archive.example.net", true)).purged).toBe(1);
    expect(previewRows(purgedId)).toBe(0);

    // A page on the excluded domain is refused a screenshot outright.
    const refused = newClient(new MemStore());
    await refused.enqueuePreview({ ...screenshot("fourth"), externalId: purgedPage.externalId });
    expect(await refused.drain()).toMatchObject({ delivered: 0, suppressed: 1 });

    await policy.removeExcludedDomain("archive.example.net");
    expect((await policy.setScreenshots(false)).screenshots).toEqual({ enabled: false });
  });

  test("(8) the browser's reported version follows an update without a re-pair", async () => {
    const gatewayVersion = ((await harness.gatewayJson("/health")) as { version: string }).version;
    // Paired on the oldest supported build, so the row reads `behind` until the
    // running build is reported — the operator's symptom this guards.
    const pairedVersion = MINIMUM_CLIENT_VERSIONS.browser;
    expect(compareProductVersions(pairedVersion, gatewayVersion)).toBeLessThan(0);
    const [major, minor, patch] = gatewayVersion.split(/[-+]/u)[0]!.split(".").map(Number);
    const nextVersion = `${major}.${minor}.${patch! + 1}`;

    const minted = (await harness.gatewayJson("/admin/devices/pair", {
      method: "POST",
      body: JSON.stringify({ name: "Browser version refresh (E2E)", kind: "browser" }),
    })) as { pairingCode: string };
    const paired = await pair(gatewayUrl, minted.pairingCode, nodeFetch, "Work", {
      installId: "e2e-version-refresh",
      version: pairedVersion,
    });
    const deviceId = paired.device.id;

    /** The row as SQLite holds it, with no status cache in the way. */
    const stored = (): { version: string | null; version_seen_at: number | null } => {
      const db = new Database(harness.getDbPath(), { readonly: true });
      try {
        return db
          .prepare<[string], { version: string | null; version_seen_at: number | null }>(
            "SELECT version, version_seen_at FROM devices WHERE id = ?",
          )
          .get(deviceId)!;
      } finally {
        db.close();
      }
    };
    /** The row as `GET /admin/devices` serves it (eventually: a cached snapshot). */
    const served = async () =>
      (
        (await harness.gatewayJson("/admin/devices")) as {
          items: Array<{
            id: string;
            version?: string | null;
            versionSeenAt?: number | null;
            versionState?: string;
          }>;
        }
      ).items.find((d) => d.id === deviceId);
    const clientAt = (clientVersion: string) =>
      new PushClient({
        gatewayUrl,
        token: paired.token,
        fetch: nodeFetch,
        store: new MemStore(),
        clientVersion,
      });
    /** Long enough for a background write the request queued to have landed. */
    const settle = () => new Promise((r) => setTimeout(r, 1_500));

    const atPairing = stored();
    expect(atPairing.version).toBe(pairedVersion);

    // A malformed report is ignored: the request is served, the row unchanged.
    for (const malformed of ["not-a-version", `${gatewayVersion}-${"x".repeat(80)}`]) {
      expect(await clientAt(malformed).probeAuth()).toEqual({ reachable: true, auth: "ok" });
    }
    await settle();
    expect(stored()).toEqual(atPairing);

    // The idle liveness probe carries the running build, and the row follows.
    const reportedAt = Date.now();
    expect(await clientAt(gatewayVersion).probeAuth()).toEqual({ reachable: true, auth: "ok" });
    await waitForCondition(
      () => stored().version === gatewayVersion,
      10_000,
      "the probe's version on the device row",
    );
    const afterReport = stored();
    expect(afterReport.version_seen_at).toBeGreaterThanOrEqual(reportedAt);
    await waitForCondition(
      async () => (await served())?.version === gatewayVersion,
      15_000,
      "the reported version in GET /admin/devices",
    );
    expect(await served()).toMatchObject({
      version: gatewayVersion,
      versionSeenAt: afterReport.version_seen_at,
      versionState: "current",
    });

    // The same report again, many times over, writes nothing more.
    const repeat = clientAt(gatewayVersion);
    for (let i = 0; i < 5; i += 1) {
      expect(await repeat.probeAuth()).toEqual({ reachable: true, auth: "ok" });
    }
    await settle();
    expect(stored()).toEqual(afterReport);

    // A page push carries the version as well.
    const pusher = clientAt(nextVersion);
    const text = "An invented changelog page, pushed by the updated extension build.";
    await pusher.enqueueDocument(
      await buildWebPageDocument({
        normalizedUrl: "https://changelog.example.org/releases/next",
        title: "Invented changelog",
        text,
        contentHash: await hashText(text),
        visitedAt: new Date().toISOString(),
        browserProfile: { deviceId, label: "Work" },
      }),
    );
    expect((await pusher.drain()).delivered).toBe(1);
    await waitForCondition(
      () => stored().version === nextVersion,
      10_000,
      "the push's version on the device row",
    );
    expect(stored().version_seen_at).toBeGreaterThanOrEqual(afterReport.version_seen_at!);

    // Another browser's row is untouched by this one's reports.
    const sibling = (
      (await harness.gatewayJson("/admin/devices")) as {
        items: Array<{ id: string; version?: string | null }>;
      }
    ).items.find((d) => d.id === browserProfile.deviceId);
    expect(sibling?.version ?? null).not.toBe(nextVersion);
  });

  test("(10) built-in sites and credential paths are refused with no policy entry", async () => {
    const policy = await new CapturePolicyClient(gatewayUrl, webToken, nodeFetch).read();
    const context = { gatewayHost: new URL(gatewayUrl).hostname, now: Date.now() };
    // No source owns a password manager and the policy names none.
    expect(policy.ownedDomains).not.toContain("bitwarden.com");
    expect(policy.excludedDomains).not.toContain("bitwarden.com");
    expect(judgeCaptureUrl(policy, "https://vault.bitwarden.com/#/vault", context)).toEqual({
      allowed: false,
      reason: "built-in-domain",
    });
    // The gateway applies the same verdicts on ingest: a browser that ignored
    // them gets its page turned away, like one deleted for good.
    const pusher = newClient(new MemStore());
    for (const url of [
      "https://www.linkedin.com/messaging/thread/1",
      "https://vault.bitwarden.com/vault",
    ]) {
      await pusher.enqueueDocument(
        await buildWebPageDocument({
          normalizedUrl: url,
          title: `Invented page at ${url}`,
          text: `Invented body for ${url}, long enough to be kept by the extractor.`,
          contentHash: await hashText(url),
          visitedAt: new Date().toISOString(),
          browserProfile,
        }),
      );
    }
    const before = await webDocCount();
    expect(await pusher.drain()).toMatchObject({ delivered: 0, suppressed: 2 });
    expect(await webDocCount()).toBe(before);
    for (const url of [
      "https://code.example.org/settings/tokens",
      "https://cloud.example.org/account/api-keys",
      "https://team.example.org/cdn-cgi/access/login/team.example.org",
      "https://app.example.org/reset/Zm9yZ290LXBhc3N3b3JkLXRva2Vu",
    ]) {
      expect(judgeCaptureUrl(policy, url, context), url).toEqual({
        allowed: false,
        reason: "skipped-path",
      });
    }
  });

  test("(11) credentials a browser did not redact are redacted on ingest, on both planes", async () => {
    const client = newClient(new MemStore());
    const url = "https://wiki.example.org/runbooks/fictional-deploy";
    const title = `Deploy runbook ${FAKE_GITHUB_TOKEN}`;
    const text = `The invented Northstar deploy reads DEPLOY_TOKEN=${FAKE_GITHUB_TOKEN} and sends Authorization: Bearer ${FAKE_JWT} with every request.`;
    const visitedAt = new Date().toISOString();
    await client.enqueueDocument(
      await buildWebPageDocument({
        normalizedUrl: url,
        title,
        text,
        contentHash: await hashText(text),
        visitedAt,
        browserProfile,
      }),
    );
    await client.enqueueVisit(
      buildPageVisit({ normalizedUrl: url, title, visitedAt, dwellMs: 6100, browserProfile }),
    );
    expect((await client.drain()).delivered).toBe(2);

    const hit = (await searchDocs("Northstar deploy")).find((d) => d.source_id === "web");
    expect(hit, "the redacted page is still searchable by its text").toBeDefined();
    const stored = (await harness.gatewayJson(`/documents/${hit!.id}`)) as {
      title: string;
      content: string;
      contentHash?: string;
      content_hash?: string;
    };
    expect(stored.title).toBe("Deploy runbook [redacted]");
    expect(stored.content).toBe(
      "The invented Northstar deploy reads DEPLOY_TOKEN=[redacted] and sends Authorization: [redacted] with every request.",
    );
    expect(stored.content).not.toContain(FAKE_GITHUB_TOKEN);
    expect(stored.content).not.toContain(FAKE_JWT);
    expect(stored.contentHash ?? stored.content_hash).toBe(await hashText(stored.content));

    const visits = await sql(`SELECT title FROM page_visits WHERE url = '${url}'`);
    expect(visits.rows.map((row) => String(row[0]))).toEqual(["Deploy runbook [redacted]"]);
  });

  test("(12) a browser moves to an address the gateway got later, and back", async () => {
    const policies = new CapturePolicyClient(gatewayUrl, webToken, nodeFetch);
    expect((await policies.readWithAddresses()).gatewayAddresses).toEqual([]);

    const other = tailscale.serve("study.tailnet.example.com", 8443, harness.gatewayPort);
    await waitForCondition(
      async () => (await policies.readWithAddresses()).gatewayAddresses?.[0]?.origin === other,
      20_000,
      "the policy to list the new address",
    );
    expect(await policies.read(), "a browser that does not ask").not.toHaveProperty(
      "gatewayAddresses",
    );
    const health = await (await fetch(`${gatewayUrl}/health`)).text();
    expect(health).not.toContain("tailnet.example.com");

    // Both names reach the one gateway. While `away`, the paired one takes a
    // request and its answer is lost, or no request gets through at all.
    const network = { away: false as false | "answer lost" | "unreachable" };
    const reached: string[] = [];
    let stored: string | undefined;
    const pairing = { gatewayUrl, deviceId: browserProfile.deviceId };
    const send = async (input: string | URL | Request, init?: RequestInit) => {
      const { origin, pathname, search } = new URL(String(input));
      const paired = origin === gatewayUrl;
      const lost = network.away === "answer lost" && pathname !== "/health";
      if (paired && network.away && !lost) throw new TypeError("fetch failed");
      const response = await fetch(`${gatewayUrl}${pathname}${search}`, init);
      if (paired && network.away) throw new TypeError("fetch failed");
      if (new Headers(init?.headers).has("authorization")) reached.push(origin);
      return response;
    };
    // The gateway proves itself to the token it gave this browser, and to no other.
    const holding = (token: string) =>
      provesGateway(send, other, { ...pairing, token }, AbortSignal.timeout(10_000));
    expect(await holding(webToken)).toBe(true);
    expect(await holding("omn_token_of_another_gateway")).toBe(false);
    const route = new GatewayRoute({
      pairing: () => Promise.resolve(pairing),
      proves: (origin, { deviceId }, signal) =>
        provesGateway(send, origin, { deviceId, token: webToken }, signal),
      read: () => Promise.resolve(stored),
      write: (record) => Promise.resolve(void (stored = record ?? undefined)),
      permitted: () => Promise.resolve(true),
      fetch: send,
    });
    const routed: FetchLike = (input, init) =>
      route.fetch(input, { ...init, body: init.method === "GET" ? undefined : init.body });
    await route.learn(pairing, await policies.readWithAddresses());

    const store = new MemStore();
    const client = newClient(store, routed);
    const read = async (url: string) => {
      const text = `An invented almanac entry kept at ${url}, long enough to read.`;
      const visitedAt = new Date().toISOString();
      await client.enqueueDocument(
        await buildWebPageDocument({
          normalizedUrl: url,
          title: "Almanac entry (fictional)",
          text,
          contentHash: await hashText(text),
          visitedAt,
          browserProfile,
        }),
      );
      await client.enqueueVisit(
        buildPageVisit({
          normalizedUrl: url,
          title: "Fictional almanac entry",
          visitedAt,
          dwellMs: 6_000,
          browserProfile,
        }),
      );
      reached.length = 0;
      expect(await client.drain()).toMatchObject({ delivered: 2, retained: 0, dropped: 0 });
    };

    const before = await webDocCount();
    network.away = "answer lost";
    const awayUrl = "https://almanac.example.net/away";
    await read(awayUrl);
    expect(new Set(reached)).toEqual(new Set([other]));
    expect(await webDocCount()).toBe(before + 1);
    const visits = await sql(`SELECT COUNT(*) FROM page_visits WHERE url = '${awayUrl}'`);
    expect(Number(visits.rows[0]?.[0])).toBe(1);

    network.away = "unreachable";
    await route.goBack({ now: true });
    await read("https://almanac.example.net/still-away");
    expect(new Set(reached)).toEqual(new Set([other]));

    network.away = false;
    await route.goBack({ now: true });
    await read("https://almanac.example.net/home");
    expect(new Set(reached)).toEqual(new Set([gatewayUrl]));

    expect(await webDocCount()).toBe(before + 3);
  }, 60_000);
});
