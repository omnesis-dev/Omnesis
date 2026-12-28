// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Endpoint tests for the browser capture policy.
 *
 * Auth posture under test: every route is reachable with the browser's own
 * `write:web` token and by an operator identity; a read-only token and an
 * unauthenticated request are refused. The settings live on the web source's
 * own row, the removed-pages list mirrors the source's privacy tombstones, and
 * a purge deletes the excluded domain's pages for good.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import {
  DEFAULT_WEB_CAPTURE_RULES,
  REMOVED_PAGES_RESPONSE_CAP,
  type WebCapturePolicy,
} from "@omnesis/provider-web/capture-policy";
import { SCOPE_ADMIN, SCOPE_READ, SCOPE_WRITE_ALL, SourceType, writeScope } from "@omnesis/types";
import { SourceId, type Scope } from "@omnesis/types";
import { MAX_CAPTURED_TEXT_CHARS } from "@omnesis/provider-web/redact-secrets";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { fixedPublicAddress } from "../../public-address.js";
import { BrowserAddresses } from "../../remote-access/browser-addresses.js";
import { createServer } from "../../server.js";
import { DocumentPreviewStore } from "../../previews/store.js";
import { AnalyticsDb } from "../../analytics-db.js";
import { resetOwnedWebDomains, setOwnedWebDomains } from "../../owned-web-domains.js";
import { createDevice } from "../../data/repositories/DeviceRepository.js";
import { getSource } from "../../data/repositories/SourceRepository.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import { redactWebVisitRecords } from "../../sources/web/ingest.js";
import type { AnalyticsTableSchema } from "@omnesis/source-sdk";
import type Database from "better-sqlite3";

// The visit redaction runs as it does in production; the spy only records
// whether a request reached it.
vi.mock("../../sources/web/ingest.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sources/web/ingest.js")>();
  return { ...actual, redactWebVisitRecords: vi.fn(actual.redactWebVisitRecords) };
});

type Db = Database.Database;

let db: Db;
let app: ReturnType<typeof createServer> | undefined;
let directory: string;
let stores: { analyticsDb?: AnalyticsDb; previewStore: DocumentPreviewStore };
let browserToken: string;
let adminToken: string;

function mintToken(kind: "browser" | "cli", scopes: readonly Scope[]): string {
  const dev = createDevice(db, { name: `test-${randomUUID()}`, kind });
  return createToken(db, dev.id, scopes).token;
}

function call(path: string, token: string | null, init: RequestInit = {}) {
  app ??= createServer(db, undefined, stores);
  return app.request(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
}

async function policyFor(token: string): Promise<WebCapturePolicy> {
  const res = await call("/web-capture-policy", token);
  expect(res.status).toBe(200);
  return (await res.json()) as WebCapturePolicy;
}

function webPage(url: string) {
  return {
    providerId: "web",
    sourceId: "web",
    externalId: `id-${url}`,
    documentType: "webpage",
    title: `Page at ${url}`,
    content: "Invented readable text of a fictional page, long enough to keep.",
    contentHash: `hash-${url}`,
    metadata: { sourceUrl: url },
    sourceCreatedAt: "2026-01-15T10:00:00Z",
    sourceUpdatedAt: "2026-01-15T10:00:00Z",
  };
}

async function pushPages(...urls: string[]) {
  const res = await call("/documents", browserToken, {
    method: "POST",
    body: JSON.stringify({ documents: urls.map(webPage) }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { ingested: number; suppressed?: string[] };
}

function webDocUrls(): string[] {
  return db
    .prepare<[], { source_url: string }>(
      "SELECT source_url FROM documents WHERE source_id = 'web' ORDER BY source_url",
    )
    .all()
    .map((row) => row.source_url);
}

beforeEach(() => {
  app = undefined;
  const dir = mkdtempSync(join(tmpdir(), "omnesis-capture-policy-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const corpus = createFreshTestDatabase(join(dir, "gateway.db"));
  onTestFinished(() => {
    corpus.close();
  });
  const previews = DocumentPreviewStore.open(join(dir, "previews.db"), null);
  onTestFinished(() => previews.close());
  directory = dir;
  db = corpus;
  stores = { previewStore: previews };
  resetOwnedWebDomains();
  browserToken = mintToken("browser", [writeScope(SourceType("web"))]);
  adminToken = mintToken("cli", [SCOPE_ADMIN, SCOPE_READ, SCOPE_WRITE_ALL]);
});

afterEach(resetOwnedWebDomains);

// Only visit and deletion routes touch DuckDB. Open it before the first request
// in those cases, keeping policy reads independent of analytics startup.
async function openVisits() {
  if (app || stores.analyticsDb) throw new Error("Open visits once before the first request");
  const visits = new AnalyticsDb(join(directory, "analytics.duckdb"));
  stores.analyticsDb = visits;
  const opening = visits.open();
  onTestFinished(async () => {
    // Even after a test timeout, close only after the native open settles.
    await Promise.allSettled([opening]);
    await visits.close();
  });
  await opening;
  return visits;
}

describe("GET /web-capture-policy", () => {
  test("a fresh install reads the defaults, with the collector's owned domains folded in", async () => {
    setOwnedWebDomains(["mail.example.com", "notes.example"]);
    const policy = await policyFor(browserToken);
    expect(policy).toEqual({
      updatedAt: "",
      pause: null,
      excludedDomains: [],
      screenshots: { enabled: false },
      ownedDomains: ["mail.example.com", "notes.example"],
      rules: DEFAULT_WEB_CAPTURE_RULES,
      removedPages: [],
      removedPagesTruncated: false,
    });
  });

  test("refuses a read-only token, a write token for another source, and no token", async () => {
    const readOnly = mintToken("cli", [SCOPE_READ]);
    const otherWriter = mintToken("cli", [writeScope(SourceType("gmail"))]);
    expect((await call("/web-capture-policy", readOnly)).status).toBe(403);
    expect((await call("/web-capture-policy", otherWriter)).status).toBe(403);
    expect((await call("/web-capture-policy", null)).status).toBe(401);
  });

  test("an operator identity reads and edits the same policy the browser sees", async () => {
    await call("/web-capture-policy/excluded-domains", browserToken, {
      method: "POST",
      body: JSON.stringify({ domain: "bank.example" }),
    });
    const res = await call("/web-capture-policy/excluded-domains", adminToken, {
      method: "POST",
      body: JSON.stringify({ domain: "https://Shop.Example/checkout" }),
    });
    expect(res.status).toBe(200);
    expect((await policyFor(browserToken)).excludedDomains).toEqual([
      "bank.example",
      "shop.example",
    ]);
  });
});

describe("the gateway's other addresses", () => {
  const address = "https://omnesis.example.org";

  beforeEach(() => {
    const server = createServer(db, undefined, {
      ...stores,
      configDir: directory,
      publicAddress: fixedPublicAddress(address),
    });
    // The server keeps files open in its config directory until it is closed.
    onTestFinished(() => server.close());
    app = server;
  });

  test("are told to a paired browser that asks for them", async () => {
    const res = await call("/web-capture-policy?addresses=1", browserToken);
    expect(await res.json()).toEqual({
      ...(await policyFor(browserToken)),
      gatewayAddresses: [{ origin: address, via: "direct" }],
    });
  });

  test("change nothing for a browser that does not ask", async () => {
    const lookUp = vi.spyOn(BrowserAddresses.prototype, "list");
    onTestFinished(() => lookUp.mockRestore());
    expect(await policyFor(browserToken)).not.toHaveProperty("gatewayAddresses");
    const edit = await call("/web-capture-policy/pause", browserToken, { method: "DELETE" });
    expect(await edit.json()).not.toHaveProperty("gatewayAddresses");
    // Another service on the same name is a page like any other to such a browser.
    await pushPages(`${address}:8443/recipes`, "https://journal.example.net/post");
    expect(webDocUrls()).toEqual(["https://journal.example.net/post", `${address}:8443/recipes`]);
    expect(lookUp).not.toHaveBeenCalled();
  });

  test("are never told to someone who is not paired", async () => {
    await call("/web-capture-policy?addresses=1", browserToken);
    for (const path of ["/health", "/web-capture-policy?addresses=1"]) {
      expect(await (await call(path, null)).text()).not.toContain("omnesis.example.org");
    }
  });
});

describe("page screenshots", () => {
  test("are off by default and switched on and off for every browser by one edit", async () => {
    expect((await policyFor(browserToken)).screenshots).toEqual({ enabled: false });
    const on = await call("/web-capture-policy/screenshots", browserToken, {
      method: "PUT",
      body: JSON.stringify({ enabled: true }),
    });
    expect(on.status).toBe(200);
    expect(((await on.json()) as WebCapturePolicy).screenshots).toEqual({ enabled: true });
    const other = mintToken("browser", [writeScope(SourceType("web"))]);
    expect((await policyFor(other)).screenshots).toEqual({ enabled: true });
    expect(getSource(db, SourceId("web"))?.config).toMatchObject({
      capture: { screenshots: { enabled: true } },
    });

    const off = await call("/web-capture-policy/screenshots", adminToken, {
      method: "PUT",
      body: JSON.stringify({ enabled: false }),
    });
    expect(off.status).toBe(200);
    expect((await policyFor(browserToken)).screenshots).toEqual({ enabled: false });
  });

  test("an edit keeps the other settings and a malformed body is refused", async () => {
    await call("/web-capture-policy/excluded-domains", browserToken, {
      method: "POST",
      body: JSON.stringify({ domain: "bank.example" }),
    });
    await call("/web-capture-policy/screenshots", browserToken, {
      method: "PUT",
      body: JSON.stringify({ enabled: true }),
    });
    expect((await policyFor(browserToken)).excludedDomains).toEqual(["bank.example"]);
    const bad = await call("/web-capture-policy/screenshots", browserToken, {
      method: "PUT",
      body: JSON.stringify({ enabled: "yes" }),
    });
    expect(bad.status).toBe(400);
  });

  test("refuses a read-only token and a write token for another source", async () => {
    const readOnly = mintToken("cli", [SCOPE_READ]);
    const otherWriter = mintToken("cli", [writeScope(SourceType("gmail"))]);
    for (const token of [readOnly, otherWriter]) {
      const res = await call("/web-capture-policy/screenshots", token, {
        method: "PUT",
        body: JSON.stringify({ enabled: true }),
      });
      expect(res.status).toBe(403);
    }
  });
});

describe("excluded domains", () => {
  test("a browser's first edit registers the source row and stores the setting on it", async () => {
    expect(getSource(db, SourceId("web"))).toBeNull();
    const res = await call("/web-capture-policy/excluded-domains", browserToken, {
      method: "POST",
      body: JSON.stringify({ domain: "https://www.Bank.Example/login?x=1" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { policy: WebCapturePolicy; purged: number };
    expect(body.purged).toBe(0);
    expect(body.policy.excludedDomains).toEqual(["www.bank.example"]);
    expect(body.policy.updatedAt).not.toBe("");

    const row = getSource(db, SourceId("web"));
    expect(row?.config).toMatchObject({
      capture: { excludedDomains: ["www.bank.example"], pause: null },
    });
  });

  test("adding twice is idempotent and removing takes the entry out again", async () => {
    for (let i = 0; i < 2; i += 1) {
      await call("/web-capture-policy/excluded-domains", browserToken, {
        method: "POST",
        body: JSON.stringify({ domain: "bank.example" }),
      });
    }
    expect((await policyFor(browserToken)).excludedDomains).toEqual(["bank.example"]);

    const removed = await call("/web-capture-policy/excluded-domains/bank.example", browserToken, {
      method: "DELETE",
    });
    expect(removed.status).toBe(200);
    expect(((await removed.json()) as WebCapturePolicy).excludedDomains).toEqual([]);
  });

  test("an operator identity cannot edit before any browser has paired", async () => {
    const res = await call("/web-capture-policy/excluded-domains", adminToken, {
      method: "POST",
      body: JSON.stringify({ domain: "bank.example" }),
    });
    expect(res.status).toBe(409);
    expect(getSource(db, SourceId("web"))).toBeNull();
  });

  test("two browsers adding different domains at the same instant both land", async () => {
    const [a, b] = await Promise.all([
      call("/web-capture-policy/excluded-domains", browserToken, {
        method: "POST",
        body: JSON.stringify({ domain: "one.example" }),
      }),
      call("/web-capture-policy/excluded-domains", browserToken, {
        method: "POST",
        body: JSON.stringify({ domain: "two.example" }),
      }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await policyFor(browserToken)).excludedDomains).toEqual(["one.example", "two.example"]);
  });

  test("the remove route normalizes its domain the way the add route does", async () => {
    await call("/web-capture-policy/excluded-domains", browserToken, {
      method: "POST",
      body: JSON.stringify({ domain: "bank.example" }),
    });
    const removed = await call(
      `/web-capture-policy/excluded-domains/${encodeURIComponent("Bank.Example.")}`,
      browserToken,
      { method: "DELETE" },
    );
    expect(removed.status).toBe(200);
    expect(((await removed.json()) as WebCapturePolicy).excludedDomains).toEqual([]);
  });

  test("rejects input that is not a domain", async () => {
    const res = await call("/web-capture-policy/excluded-domains", browserToken, {
      method: "POST",
      body: JSON.stringify({ domain: "not a host" }),
    });
    expect(res.status).toBe(400);
    expect(
      (
        await call("/web-capture-policy/excluded-domains/localhost", browserToken, {
          method: "DELETE",
        })
      ).status,
    ).toBe(400);
  });

  test("purge deletes the domain's captured pages for good, subdomains included, nothing else", async () => {
    await openVisits();
    await pushPages(
      "https://bank.example/statement",
      "https://online.bank.example/accounts",
      "https://notbank.example/article",
      "https://blog.example.org/post",
      // Names the domain in its path only: the host check must keep it.
      "https://blog.example.org/reviews/bank.example",
    );
    expect(webDocUrls()).toHaveLength(5);

    const res = await call("/web-capture-policy/excluded-domains", browserToken, {
      method: "POST",
      body: JSON.stringify({ domain: "bank.example", purge: true }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { policy: WebCapturePolicy; purged: number };
    expect(body.purged).toBe(2);
    expect(webDocUrls()).toEqual([
      "https://blog.example.org/post",
      "https://blog.example.org/reviews/bank.example",
      "https://notbank.example/article",
    ]);
    expect(body.policy.removedPages.sort()).toEqual(
      ["id-https://bank.example/statement", "id-https://online.bank.example/accounts"].sort(),
    );

    // The purged pages stay gone if a browser pushes them again, and the
    // browser is told so.
    const again = await pushPages(
      "https://bank.example/statement",
      "https://blog.example.org/post",
    );
    expect(again).toEqual({ ingested: 1, suppressed: ["id-https://bank.example/statement"] });
  });
});

describe("pause", () => {
  test("a disabled source overrides capture resume without changing its exclusions or stored pause", async () => {
    await pushPages("https://initial.example.org/article");
    await call("/web-capture-policy/excluded-domains", browserToken, {
      method: "POST",
      body: JSON.stringify({ domain: "excluded.example.org" }),
    });
    db.prepare("UPDATE sources SET enabled = 0 WHERE id = 'web'").run();
    expect((await policyFor(browserToken)).pause).toEqual({ until: null });
    const resume = await call("/web-capture-policy/pause", browserToken, { method: "DELETE" });
    expect(resume.status).toBe(200);
    expect(((await resume.json()) as WebCapturePolicy).pause).toEqual({ until: null });
    const pushed = await call("/documents", browserToken, {
      method: "POST",
      body: JSON.stringify({ documents: [webPage("https://later.example.org/article")] }),
    });
    expect(pushed.status).toBe(200);
    expect(await pushed.json()).toMatchObject({
      ingested: 0,
      rejected: [{ sourceId: "web", reason: "paused" }],
    });
    expect(webDocUrls()).toEqual(["https://initial.example.org/article"]);
    expect((await policyFor(browserToken)).excludedDomains).toEqual(["excluded.example.org"]);
    db.prepare("UPDATE sources SET enabled = 1 WHERE id = 'web'").run();
    expect((await policyFor(browserToken)).pause).toBeNull();
  });

  test("a timed pause is shared, reads as resumed once lapsed, and can be cleared", async () => {
    const until = Date.now() + 60 * 60 * 1000;
    const set = await call("/web-capture-policy/pause", browserToken, {
      method: "PUT",
      body: JSON.stringify({ until }),
    });
    expect(set.status).toBe(200);
    expect(((await set.json()) as WebCapturePolicy).pause).toEqual({ until });
    expect((await policyFor(adminToken)).pause).toEqual({ until });

    const cleared = await call("/web-capture-policy/pause", adminToken, { method: "DELETE" });
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as WebCapturePolicy).pause).toBeNull();
  });

  test("an indefinite pause is `until: null`; a deadline in the past is refused", async () => {
    const set = await call("/web-capture-policy/pause", browserToken, {
      method: "PUT",
      body: JSON.stringify({ until: null }),
    });
    expect(((await set.json()) as WebCapturePolicy).pause).toEqual({ until: null });
    const past = await call("/web-capture-policy/pause", browserToken, {
      method: "PUT",
      body: JSON.stringify({ until: Date.now() - 1000 }),
    });
    expect(past.status).toBe(400);
  });

  test("a lapsed stored deadline is served as no pause", async () => {
    await call("/web-capture-policy/excluded-domains", browserToken, {
      method: "POST",
      body: JSON.stringify({ domain: "seed.example" }),
    });
    const row = getSource(db, SourceId("web"));
    const capture = (row?.config.capture ?? {}) as Record<string, unknown>;
    db.prepare("UPDATE sources SET config = ? WHERE id = 'web'").run(
      JSON.stringify({ ...row?.config, capture: { ...capture, pause: { until: 1 } } }),
    );
    expect((await policyFor(browserToken)).pause).toBeNull();
  });
});

describe("removed pages", () => {
  test("the list is cut at the response cap and says so", async () => {
    const insert = db.prepare(
      "INSERT INTO removed_documents (provider_id, source_id, external_id, stream_id, removed_at) VALUES ('web', 'web', ?, '', ?)",
    );
    db.transaction(() => {
      for (let i = 0; i <= REMOVED_PAGES_RESPONSE_CAP; i += 1) insert.run(`page-${i}`, i);
    })();
    const policy = await policyFor(browserToken);
    expect(policy.removedPages).toHaveLength(REMOVED_PAGES_RESPONSE_CAP);
    expect(policy.removedPagesTruncated).toBe(true);
    // Newest tombstones first, so the oldest one is the one left out.
    expect(policy.removedPages).not.toContain("page-0");
  });

  test("a page deleted for good is listed; one deleted as a copy only is not, and comes back", async () => {
    await openVisits();
    await pushPages("https://a.example/one", "https://a.example/two");
    const ids = db
      .prepare<[], { id: string; external_id: string }>(
        "SELECT id, external_id FROM documents WHERE source_id = 'web' ORDER BY external_id",
      )
      .all();
    const [one, two] = ids;

    expect((await call(`/documents/${one.id}`, browserToken, { method: "DELETE" })).status).toBe(
      200,
    );
    expect(
      (await call(`/documents/${two.id}?tombstone=0`, browserToken, { method: "DELETE" })).status,
    ).toBe(200);
    expect(webDocUrls()).toEqual([]);

    const policy = await policyFor(browserToken);
    expect(policy.removedPages).toEqual([one.external_id]);
    expect(policy.removedPagesTruncated).toBe(false);

    // Re-pushing both: the tombstoned page is refused and named, the other returns.
    expect(await pushPages("https://a.example/one", "https://a.example/two")).toEqual({
      ingested: 1,
      suppressed: [one.external_id],
    });
    expect(webDocUrls()).toEqual(["https://a.example/two"]);
  });

  test("a page deleted for good takes its visit rows with it; a copy-only delete keeps them", async () => {
    const analyticsDb = await openVisits();
    await pushPages("https://a.example/one", "https://a.example/two");
    const visitsSchema: AnalyticsTableSchema = {
      tableName: "page_visits",
      displayName: "Page visits",
      description: "Invented visits",
      columns: [
        { name: "url", type: "VARCHAR", description: "Page URL", references: "url" },
        { name: "visited_at", type: "TIMESTAMPTZ", description: "When" },
      ],
      primaryKey: ["url", "visited_at"],
      semanticTimeColumn: "visited_at",
      record: { titleColumns: ["url"], keyColumns: ["url", "visited_at"] },
    };
    await analyticsDb.ingestPage({
      tableName: "page_visits",
      records: [
        { url: "https://a.example/one", visited_at: "2026-01-15T10:00:00Z" },
        { url: "https://a.example/one", visited_at: "2026-01-15T11:00:00Z" },
        { url: "https://a.example/two", visited_at: "2026-01-15T12:00:00Z" },
      ],
      schema: visitsSchema,
      sourceId: "web",
    });
    const visitUrls = async () =>
      (
        await analyticsDb.executeQuery("SELECT url FROM page_visits ORDER BY url", { limit: 10 })
      ).rows.map((row) => String(row[0]));
    expect(await visitUrls()).toEqual([
      "https://a.example/one",
      "https://a.example/one",
      "https://a.example/two",
    ]);

    // Another source's table citing the same URL is not this source's record of the page.
    await analyticsDb.ingestPage({
      tableName: "bookmark_visits",
      records: [{ url: "https://a.example/one", visited_at: "2026-01-15T10:00:00Z" }],
      schema: { ...visitsSchema, tableName: "bookmark_visits", displayName: "Bookmark visits" },
      sourceId: "chrome-bookmarks:invented",
    });

    const ids = db
      .prepare<[], { id: string; external_id: string }>(
        "SELECT id, external_id FROM documents WHERE source_id = 'web' ORDER BY external_id",
      )
      .all();
    await call(`/documents/${ids[0].id}?tombstone=true`, browserToken, { method: "DELETE" });
    expect(await visitUrls()).toEqual(["https://a.example/two"]);
    await call(`/documents/${ids[1].id}?tombstone=0`, browserToken, { method: "DELETE" });
    expect(await visitUrls()).toEqual(["https://a.example/two"]);
    const bookmarks = await analyticsDb.executeQuery("SELECT url FROM bookmark_visits", {
      limit: 10,
    });
    expect(bookmarks.rows.map((row) => String(row[0]))).toEqual(["https://a.example/one"]);
  });
});

describe("a browser token's reach", () => {
  test("cannot wipe the whole source", async () => {
    await openVisits();
    await pushPages("https://a.example/one");
    const res = await call("/documents/delete-all/source/web", browserToken, { method: "POST" });
    expect(res.status).toBe(403);
    expect(webDocUrls()).toEqual(["https://a.example/one"]);
  });
});

describe("secret redaction on ingest", () => {
  /** Invented credential, assembled at run time so no scanner matches this file. */
  const token = ["gh", "p_", "Q7rT2mX9pL4vN8kB3cZ6wY1hJ5dF0sGaAbCd"].join("");

  test("a captured page's title and text are redacted before they are stored", async () => {
    const page = {
      ...webPage("https://a.example/runbook"),
      title: `Runbook ${token}`,
      content: `Set DEPLOY_TOKEN=${token} and password: correct-horse before the fictional deploy.`,
    };
    const res = await call("/documents", browserToken, {
      method: "POST",
      body: JSON.stringify({ documents: [page] }),
    });
    expect(res.status).toBe(200);
    const stored = db
      .prepare<[], { title: string; content: string; content_hash: string }>(
        "SELECT title, content, content_hash FROM documents WHERE source_id = 'web'",
      )
      .get()!;
    expect(stored.title).toBe("Runbook [redacted]");
    expect(stored.content).toBe(
      "Set DEPLOY_TOKEN=[redacted] and password: [redacted] before the fictional deploy.",
    );
    expect(stored.content).not.toContain(token);
    expect(stored.content_hash).not.toBe(page.contentHash);
  });

  test("a page visit's title is redacted before it is stored", async () => {
    const analyticsDb = await openVisits();
    const schema: AnalyticsTableSchema = {
      tableName: "page_visits",
      displayName: "Page visits",
      description: "Invented visits",
      columns: [
        { name: "url", type: "VARCHAR", description: "Page URL", references: "url" },
        { name: "title", type: "VARCHAR", description: "Title", nullable: true },
        { name: "visited_at", type: "TIMESTAMPTZ", description: "When" },
      ],
      primaryKey: ["url", "visited_at"],
      semanticTimeColumn: "visited_at",
      record: { titleColumns: ["title", "url"], keyColumns: ["url", "visited_at"] },
    };
    const res = await call("/analytics/ingest", browserToken, {
      method: "POST",
      body: JSON.stringify({
        tableName: "page_visits",
        sourceId: "web",
        schema,
        records: [
          {
            url: "https://a.example/runbook",
            title: `Runbook ${token}`,
            visited_at: "2026-01-15T10:00:00Z",
          },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const rows = (await analyticsDb.executeQuery("SELECT title FROM page_visits", { limit: 10 }))
      .rows;
    expect(rows.map((row) => String(row[0]))).toEqual(["Runbook [redacted]"]);
  });
});

describe("the backstop on ingest", () => {
  /** Invented credential, assembled at run time so no scanner matches this file. */
  const token = ["gh", "p_", "Q7rT2mX9pL4vN8kB3cZ6wY1hJ5dF0sGaAbCd"].join("");
  const visitsSchema: AnalyticsTableSchema = {
    tableName: "page_visits",
    displayName: "Page visits",
    description: "Invented visits",
    columns: [
      { name: "url", type: "VARCHAR", description: "Page URL", references: "url" },
      { name: "title", type: "VARCHAR", description: "Title", nullable: true },
      { name: "visited_at", type: "TIMESTAMPTZ", description: "When" },
    ],
    primaryKey: ["url", "visited_at"],
    semanticTimeColumn: "visited_at",
    record: { titleColumns: ["title", "url"], keyColumns: ["url", "visited_at"] },
  };

  test("pages and visits the capture policy refuses are turned away, named as suppressed", async () => {
    const analyticsDb = await openVisits();
    expect(
      (
        await call("/web-capture-policy/excluded-domains", browserToken, {
          method: "POST",
          body: JSON.stringify({ domain: "bank.example" }),
        })
      ).status,
    ).toBe(200);
    const refused = [
      "https://vault.bitwarden.com/vault",
      "https://online.bank.example/statements",
      "https://code.example.org/settings/tokens",
    ];
    const result = await pushPages(...refused, "https://blog.example.org/post");
    expect(result.ingested).toBe(1);
    expect(result.suppressed).toEqual(refused.map((url) => `id-${url}`));
    expect(webDocUrls()).toEqual(["https://blog.example.org/post"]);

    const visits = await call("/analytics/ingest", browserToken, {
      method: "POST",
      body: JSON.stringify({
        tableName: "page_visits",
        sourceId: "web",
        schema: visitsSchema,
        records: [
          {
            url: "https://online.bank.example/statements",
            title: "Statements",
            visited_at: "2026-01-15T10:00:00Z",
          },
          {
            url: "https://blog.example.org/post",
            title: "Post",
            visited_at: "2026-01-15T10:00:00Z",
          },
        ],
      }),
    });
    expect(visits.status).toBe(200);
    const rows = (await analyticsDb.executeQuery("SELECT url FROM page_visits", { limit: 10 }))
      .rows;
    expect(rows.map((row) => String(row[0]))).toEqual(["https://blog.example.org/post"]);
  });

  test("a token link is judged by the address it arrived with, before redaction", async () => {
    const jwt = [
      "ey",
      "JhbGciOiJIUzI1NiJ9",
      ".ey",
      "JzdWIiOiJmaWN0aW9uYWwifQ",
      ".c2lnbmF0dXJl",
    ].join("");
    const link = `https://app.example.org/magic/${jwt}`;
    const result = await pushPages(link);
    expect(result).toMatchObject({ ingested: 0, suppressed: [`id-${link}`] });
    expect(webDocUrls()).toEqual([]);
  });

  test("a page longer than one document carries is stored whole, as continuation parts", async () => {
    const line = "An invented line of a very long fictional page.\n";
    const page = { ...webPage("https://a.example/long"), content: line.repeat(10_000) };
    const res = await call("/documents", browserToken, {
      method: "POST",
      body: JSON.stringify({ documents: [page] }),
    });
    expect(res.status).toBe(200);
    const stored = db
      .prepare<
        [],
        { external_id: string; content: string; part: number | null; parts: number | null }
      >(
        `SELECT d.external_id, d.content, c.part, c.parts
           FROM documents d LEFT JOIN document_continuations c ON c.document_id = d.id
          WHERE d.source_id = 'web' ORDER BY c.part`,
      )
      .all();
    expect(stored.map((row) => row.external_id)).toEqual([
      page.externalId,
      `${page.externalId}#part-2`,
      `${page.externalId}#part-3`,
    ]);
    expect(stored.map((row) => [row.part, row.parts])).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
    for (const row of stored) {
      expect(row.content.length).toBeLessThanOrEqual(MAX_CAPTURED_TEXT_CHARS + 32);
    }
    const lines = stored
      .map((row) => row.content.replace(/^_\(part \d of 3\)_\n\n/, ""))
      .join("\n")
      .trimEnd()
      .split("\n");
    expect(lines).toHaveLength(10_000);
    expect(new Set(lines)).toEqual(new Set([line.trimEnd()]));

    // The same page captured again, shorter: the parts it no longer has go.
    const shorter = { ...page, content: line.repeat(5_000) };
    const again = await call("/documents", browserToken, {
      method: "POST",
      body: JSON.stringify({ documents: [shorter] }),
    });
    expect(again.status).toBe(200);
    expect(
      db
        .prepare<[], { external_id: string }>(
          "SELECT external_id FROM documents WHERE source_id = 'web' ORDER BY external_id",
        )
        .all()
        .map((row) => row.external_id),
    ).toEqual([page.externalId, `${page.externalId}#part-2`]);
  });

  test("a web page with no http(s) address is turned away", async () => {
    const page = { ...webPage("https://a.example/x"), metadata: {} };
    const res = await call("/documents", browserToken, {
      method: "POST",
      body: JSON.stringify({ documents: [page] }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { suppressed?: string[] }).suppressed).toEqual([page.externalId]);
    expect(webDocUrls()).toEqual([]);
  });

  test("a token without the source's scope is refused before its visit rows are read", async () => {
    await openVisits();
    const notesToken = mintToken("cli", [writeScope(SourceType("notes"))]);
    const body = JSON.stringify({
      tableName: "page_visits",
      sourceId: "web",
      schema: visitsSchema,
      records: Array.from({ length: 2 }, (_, i) => ({
        url: `https://a.example/${i}`,
        title: `Invented page ${i}`,
        visited_at: "2026-01-15T10:00:00Z",
      })),
    });
    vi.mocked(redactWebVisitRecords).mockClear();
    const refused = await call("/analytics/ingest", notesToken, { method: "POST", body });
    expect(refused.status).toBe(403);
    expect(redactWebVisitRecords).not.toHaveBeenCalled();
    const accepted = await call("/analytics/ingest", browserToken, { method: "POST", body });
    expect(accepted.status).toBe(200);
    expect(redactWebVisitRecords).toHaveBeenCalledTimes(1);
  });

  test("a page's address and metadata are redacted before they are stored", async () => {
    const page = {
      ...webPage("https://maya:hunter-two@a.example/cb?access_token=abc&tab=2"),
      metadata: {
        sourceUrl: "https://maya:hunter-two@a.example/cb?access_token=abc&tab=2",
        tags: [`tag ${token}`],
        extra: { browserProfileLabel: `Work ${token}` },
      },
    };
    const res = await call("/documents", browserToken, {
      method: "POST",
      body: JSON.stringify({ documents: [page] }),
    });
    expect(res.status).toBe(200);
    const stored = db
      .prepare<[], { source_url: string; metadata: string }>(
        "SELECT source_url, metadata FROM documents WHERE source_id = 'web'",
      )
      .get()!;
    expect(stored.source_url).toBe("https://a.example/cb?tab=2");
    expect(stored.metadata).not.toContain(token);
    expect(stored.metadata).not.toContain("access_token");
    expect(stored.metadata).not.toContain("hunter-two");
  });
});
