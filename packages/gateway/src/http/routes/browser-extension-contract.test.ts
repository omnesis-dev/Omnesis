// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The browser extension's release contract (`extension/release-contract.json`)
 * names every gateway route the store build calls, whether each needs a token,
 * the device kind a pairing creates and the scopes its token carries. The
 * extension's own suite pins the file's content; this suite proves the file
 * against the live Hono app, so a route the gateway renames, re-guards or drops
 * reddens here rather than in a shipped extension.
 *
 * For every contract route: it is registered on the app under exactly the
 * contract's method and path pattern; a well-formed request from the browser's
 * own `write:web` token, optional `notes:create` or `read` credential, or no token for a
 * public route is served; an
 * authenticated route refuses a missing token with 401 while a public route
 * never does; and the recipe table below stays in lockstep with the contract.
 */

import { readFileSync, existsSync, rmSync, unlinkSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import webSource from "@omnesis/provider-web";
import {
  SCOPE_ADMIN,
  SCOPE_READ,
  SCOPE_WRITE_ALL,
  SourceType,
  writeScope,
  Scope,
} from "@omnesis/types";
import { AnalyticsDb } from "../../analytics-db.js";
import { createDevice, getDevice } from "../../data/repositories/DeviceRepository.js";
import { createToken, lookupToken } from "../../data/repositories/TokenRepository.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { resetOwnedWebDomains } from "../../owned-web-domains.js";
import { createServer } from "../../server.js";
import { DocumentPreviewStore } from "../../previews/store.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

interface ContractRoute {
  method: string;
  path: string;
  authenticated: boolean;
}

interface ReleaseContract {
  deviceKind: string;
  tokenScopes: string[];
  optionalNotesTokenScopes: string[];
  optionalFindTokenScopes: string[];
  optionalNotesEditTokenScopes: string[];
  gatewayRoutes: ContractRoute[];
}

const contract = JSON.parse(
  readFileSync(new URL("../../../../../extension/release-contract.json", import.meta.url), "utf8"),
) as ReleaseContract;

/** `"GET /health"` — the key both the contract and the recipe table are indexed by. */
type RouteKey = `${string} ${string}`;

function keyOf(route: ContractRoute): RouteKey {
  return `${route.method} ${route.path}`;
}

/**
 * A concrete request to a contract route, filled the way the extension fills
 * it. `build` may set up what the request needs (a pairing recipe mints its
 * code) and is called afresh for every send, so each send is well-formed on
 * its own. `expected` is the status the browser token — or no token, for a
 * public route — must receive.
 */
interface Recipe {
  build(
    token?: string,
  ): Promise<{ path: string; init: RequestInit }> | { path: string; init: RequestInit };
  expected: number;
  notesCredential?: boolean;
  findCredential?: boolean;
  editCredential?: boolean;
  /** Enrollment transcripts reject unknown fields instead of silently changing their meaning. */
  unknownBodyStatus?: number;
}

let db: Db;
let app: ReturnType<typeof createServer>;
let dbPath: string;
let analyticsPath: string;
let analyticsDb: AnalyticsDb;
let previewPath: string;
let previewStore: DocumentPreviewStore;
let browserToken: string;
let notesToken: string;
let findToken: string;
let editToken: string;
let notesRuntime: import("../../sources/omnesis-notes/index.js").OmnesisNotesRuntime | undefined;
let adminToken: string;

function cleanupDb(path: string) {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
  }
}

function mintToken(kind: "browser" | "cli", scopes: readonly Scope[]): string {
  const dev = createDevice(db, { name: `test-${randomUUID()}`, kind });
  return createToken(db, dev.id, scopes).token;
}

function call(path: string, token: string | null, init: RequestInit = {}) {
  return app.request(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
}

function json(method: string, body: unknown): RequestInit {
  return { method, body: JSON.stringify(body) };
}

/** A pairing code minted the way `omnesis devices pair --kind browser` mints one. */
async function mintBrowserPairingCode(): Promise<string> {
  const res = await call("/admin/devices/pair", adminToken, json("POST", { kind: "browser" }));
  expect(res.status, "POST /admin/devices/pair").toBe(200);
  const { pairingCode } = (await res.json()) as { pairingCode: string };
  return pairingCode;
}

/** The body the extension's `pair()` sends when redeeming a code. */
function pairingBody(pairingCode: string) {
  return {
    pairingCode,
    deviceKind: "browser",
    capabilities: {
      platform: "web",
      suggestedName: "invented browser profile",
      installId: `install-${randomUUID()}`,
    },
  };
}

const pageVisitsSchema = webSource.analyticsSchemas?.find((s) => s.tableName === "page_visits");

/** The routing contract substitutes identity verification; enrollment E2E verifies real proofs. */
const ownerIdentity = {
  issuer: "extension-contract-fixture",
  subject: "fictional-browser-owner",
  expiresAt: 4_000_000_000,
};

async function browserEnrollmentRequest() {
  const challenge = await call("/devices/account/challenge", null, json("POST", {}));
  expect(challenge.status).toBe(200);
  return {
    requestId: randomUUID(),
    kind: "browser",
    name: "Fictional browser",
    secret: "a".repeat(64),
    identityToken: "fixture-enrollment-attestation",
    challenge: ((await challenge.json()) as { challenge: string }).challenge,
    requireApproval: true,
  };
}

const recipes: Record<RouteKey, Recipe> = {
  "GET /devices/account/config": {
    build: () => ({ path: "/devices/account/config", init: { method: "GET" } }),
    expected: 200,
  },
  "POST /devices/account/challenge": {
    build: () => ({ path: "/devices/account/challenge", init: json("POST", {}) }),
    expected: 200,
  },
  "POST /devices/account/request": {
    build: async () => ({
      path: "/devices/account/request",
      init: json("POST", await browserEnrollmentRequest()),
    }),
    expected: 200,
    unknownBodyStatus: 400,
  },
  "POST /devices/account/poll": {
    build: async () => {
      const request = await browserEnrollmentRequest();
      const started = await call("/devices/account/request", null, json("POST", request));
      expect(started.status).toBe(200);
      return {
        path: "/devices/account/poll",
        init: json("POST", { requestId: request.requestId, secret: request.secret }),
      };
    },
    expected: 200,
    unknownBodyStatus: 400,
  },
  ...Object.fromEntries(
    ["/browser/notes/enable", "/browser/find/enable", "/browser/notes/edit/enable"].map((path) => [
      `POST ${path}`,
      { build: () => ({ path, init: json("POST", { id: randomUUID() }) }), expected: 200 },
    ]),
  ),
  "GET /browser/notes/edit": {
    build: () => ({
      path: "/browser/notes/edit?url=https%3A%2F%2Fexample.org%2Farticle",
      init: { method: "GET" },
    }),
    expected: 200,
    findCredential: true,
  },
  "PATCH /browser/notes/edit/:id": {
    build: async () => {
      const id = randomUUID();
      const url = "https://example.org/article";
      const created = await call(
        "/browser/notes",
        notesToken,
        json("POST", {
          version: 1,
          id,
          text: "An invented original thought",
          page: { url },
        }),
      );
      expect(created.status).toBe(201);
      const listed = await call(`/browser/notes/edit?url=${encodeURIComponent(url)}`, findToken);
      const { notes } = (await listed.json()) as { notes: { id: string; revision: string }[] };
      const entry = notes.find((note) => note.id === id);
      expect(entry).toBeDefined();
      return {
        path: `/browser/notes/edit/${id}`,
        init: json("PATCH", {
          version: 1,
          url,
          text: "An invented revised thought",
          revision: entry?.revision,
        }),
      };
    },
    expected: 200,
    editCredential: true,
  },
  "GET /browser/find": {
    build: () => ({ path: "/browser/find", init: { method: "GET" } }),
    expected: 200,
    findCredential: true,
  },
  "POST /browser/find/search": {
    build: () => ({
      path: "/browser/find/search",
      init: json("POST", { text: "example", limit: 25 }),
    }),
    expected: 200,
    findCredential: true,
  },
  "POST /browser/find/search/v2": {
    build: () => ({
      path: "/browser/find/search/v2",
      init: json("POST", { version: 2, mode: "direct", text: "example", limit: 25 }),
    }),
    expected: 200,
    findCredential: true,
  },
  "POST /browser/find/suggest": {
    build: () => ({
      path: "/browser/find/suggest",
      init: json("POST", { version: 1, text: "example", limit: 5 }),
    }),
    // This fixture deliberately has no search index; authority and boundary pass before availability.
    expected: 503,
    findCredential: true,
  },
  "POST /browser/find/authorization": {
    build: () => ({
      path: "/browser/find/authorization",
      init: json("POST", { id: randomUUID() }),
    }),
    expected: 201,
  },
  "GET /browser/find/authorization/:id": {
    build: async (token = browserToken) => {
      const result = await call(
        "/browser/find/authorization",
        token,
        json("POST", { id: randomUUID() }),
      );
      const { requestId } = (await result.json()) as { requestId: string };
      return { path: `/browser/find/authorization/${requestId}`, init: { method: "GET" } };
    },
    expected: 200,
  },
  "GET /browser/notes": {
    build: () => ({ path: "/browser/notes", init: { method: "GET" } }),
    expected: 200,
    notesCredential: true,
  },
  "POST /browser/notes": {
    build: () => ({
      path: "/browser/notes",
      init: json("POST", {
        version: 1,
        id: randomUUID(),
        text: "Compare the examples.",
        page: { url: "https://example.org/article", title: "Example article" },
      }),
    }),
    expected: 201,
    notesCredential: true,
  },
  "POST /browser/notes/authorization": {
    build: () => ({
      path: "/browser/notes/authorization",
      init: json("POST", { id: randomUUID() }),
    }),
    expected: 201,
  },
  "GET /browser/notes/authorization/:id": {
    build: async (token = browserToken) => {
      const result = await call(
        "/browser/notes/authorization",
        token,
        json("POST", { id: randomUUID() }),
      );
      const { requestId } = (await result.json()) as { requestId: string };
      return { path: `/browser/notes/authorization/${requestId}`, init: { method: "GET" } };
    },
    expected: 200,
  },
  "GET /health": {
    build: () => ({ path: "/health", init: { method: "GET" } }),
    expected: 200,
  },
  "POST /devices/gateway-proof": {
    build: () => ({
      path: "/devices/gateway-proof",
      init: json("POST", {
        deviceId: lookupToken(db, browserToken)!.deviceId,
        nonce: "ab".repeat(32),
      }),
    }),
    expected: 200,
  },
  "POST /devices/pair": {
    build: async () => ({
      path: "/devices/pair",
      init: json("POST", pairingBody(await mintBrowserPairingCode())),
    }),
    expected: 200,
  },
  "GET /web-capture-policy": {
    build: () => ({ path: "/web-capture-policy", init: { method: "GET" } }),
    expected: 200,
  },
  "POST /web-capture-policy/excluded-domains": {
    build: () => ({
      path: "/web-capture-policy/excluded-domains",
      init: json("POST", { domain: "news.example.com", purge: false }),
    }),
    expected: 200,
  },
  "DELETE /web-capture-policy/excluded-domains/:domain": {
    build: () => ({
      path: "/web-capture-policy/excluded-domains/news.example.com",
      init: { method: "DELETE" },
    }),
    expected: 200,
  },
  "PUT /web-capture-policy/pause": {
    build: () => ({ path: "/web-capture-policy/pause", init: json("PUT", { until: null }) }),
    expected: 200,
  },
  "DELETE /web-capture-policy/pause": {
    build: () => ({ path: "/web-capture-policy/pause", init: { method: "DELETE" } }),
    expected: 200,
  },
  "PUT /web-capture-policy/screenshots": {
    build: () => ({
      path: "/web-capture-policy/screenshots",
      init: json("PUT", { enabled: true }),
    }),
    expected: 200,
  },
  // A page's screenshot, after the page itself was accepted and with screenshots on.
  "PUT /documents/preview": {
    build: async () => {
      const url = "https://news.example.com/invented-story";
      const externalId = `contract-${randomUUID()}`;
      expect(
        (
          await call(
            "/web-capture-policy/screenshots",
            browserToken,
            json("PUT", { enabled: true }),
          )
        ).status,
      ).toBe(200);
      const pushed = await call(
        "/documents",
        browserToken,
        json("POST", {
          documents: [
            {
              providerId: "web",
              sourceId: "web",
              externalId,
              documentType: "webpage",
              title: "An invented story",
              content: "Invented readable text of a fictional page.",
              contentHash: `hash-${externalId}`,
              metadata: { sourceUrl: url },
              sourceCreatedAt: "2026-01-15T10:00:00Z",
              sourceUpdatedAt: "2026-01-15T10:00:00Z",
            },
          ],
        }),
      );
      expect(pushed.status).toBe(200);
      const image = Buffer.alloc(32);
      image.write("RIFF", 0, "ascii");
      image.write("WEBP", 8, "ascii");
      return {
        path: "/documents/preview",
        init: json("PUT", {
          providerId: "web",
          sourceId: "web",
          externalId,
          contentType: "image/webp",
          width: 1280,
          height: 720,
          capturedAt: "2026-01-15T10:00:05.000Z",
          image: image.toString("base64"),
        }),
      };
    },
    expected: 200,
  },
  "POST /sync-state/:sourceId/frontier": {
    build: () => {
      const at = new Date().toISOString();
      return {
        path: "/sync-state/web/frontier",
        init: json("POST", {
          readStartedAt: at,
          sentAt: at,
          normalDelayMs: 86_400_000,
          queued: { count: 1, oldestAt: at },
        }),
      };
    },
    expected: 200,
  },
  // An empty batch is the extension's own auth probe after pairing.
  "POST /documents": {
    build: () => ({ path: "/documents", init: json("POST", { documents: [] }) }),
    expected: 200,
  },
  // The visit push, with the schema the provider package publishes for the table.
  "POST /analytics/ingest": {
    build: () => ({
      path: "/analytics/ingest",
      init: json("POST", {
        tableName: "page_visits",
        sourceId: "web",
        records: [],
        schema: pageVisitsSchema,
      }),
    }),
    expected: 200,
  },
};

function recipeFor(route: ContractRoute): Recipe {
  const recipe = recipes[keyOf(route)];
  if (!recipe) throw new Error(`No request recipe for contract route ${keyOf(route)}`);
  return recipe;
}

beforeEach(async () => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  dbPath = fixtureJoin(fixtureTmpdir(), `omnesis-extension-contract-${randomUUID()}.db`);
  analyticsPath = fixtureJoin(fixtureTmpdir(), `omnesis-extension-contract-${randomUUID()}.duckdb`);
  db = createFreshTestDatabase(dbPath);
  analyticsDb = new AnalyticsDb(analyticsPath);
  await analyticsDb.open();
  previewPath = fixtureJoin(
    fixtureTmpdir(),
    `omnesis-extension-contract-${randomUUID()}.previews.db`,
  );
  previewStore = DocumentPreviewStore.open(previewPath, null);
  notesRuntime = undefined;
  app = createServer(db, undefined, {
    analyticsDb,
    previewStore,
    tlsFingerprintSha256: "b".repeat(64),
    cloudIdentity: {
      ownerAccountId: createHash("sha256")
        .update(JSON.stringify([ownerIdentity.issuer, ownerIdentity.subject]))
        .digest("hex"),
      identity: { verify: () => Promise.resolve(ownerIdentity) },
    },
    onOmnesisNotesRuntime: (runtime) => {
      notesRuntime = runtime;
    },
  });
  resetOwnedWebDomains();
  browserToken = mintToken("browser", [writeScope(SourceType("web"))]);
  const featureBrowser = createDevice(db, { name: "invented feature browser", kind: "browser" });
  notesToken = createToken(db, featureBrowser.id, [Scope("notes:create")]).token;
  findToken = createToken(db, featureBrowser.id, [SCOPE_READ]).token;
  editToken = createToken(db, featureBrowser.id, [Scope("notes:update")]).token;
  adminToken = mintToken("cli", [SCOPE_ADMIN, SCOPE_READ, SCOPE_WRITE_ALL]);
});

afterEach(async () => {
  await notesRuntime?.flushAll();
  notesRuntime?.dispose();
  await analyticsDb.close();
  previewStore.close();
  cleanupDb(previewPath);
  db.close();
  cleanupDb(dbPath);
  rmSync(analyticsPath, { force: true });
  rmSync(`${analyticsPath}.wal`, { force: true });
  resetOwnedWebDomains();
  vi.unstubAllEnvs();
});

describe("the contract file", () => {
  test("names the browser device kind, its one scope, and at least the pairing route", () => {
    expect(contract.deviceKind).toBe("browser");
    expect(contract.tokenScopes).toEqual([writeScope(SourceType("web"))]);
    expect(contract.optionalNotesTokenScopes).toEqual(["notes:create"]);
    expect(contract.optionalFindTokenScopes).toEqual(["read"]);
    expect(contract.optionalNotesEditTokenScopes).toEqual(["notes:update"]);
    expect(contract.gatewayRoutes.length).toBeGreaterThan(0);
    expect(pageVisitsSchema, "the web provider publishes a page_visits schema").toBeDefined();
  });

  test("every contract route has a request recipe and every recipe is a contract route", () => {
    const contractKeys = contract.gatewayRoutes.map(keyOf).sort();
    expect(new Set(contractKeys).size, "contract routes are unique").toBe(contractKeys.length);
    expect(Object.keys(recipes).sort()).toEqual(contractKeys);
  });
});

describe("every contract route is mounted on the gateway app", () => {
  test.each(contract.gatewayRoutes)("$method $path", (route) => {
    // `strictRoute` wraps the registrars but hands the call on to Hono, so the
    // app's route table carries every mount under its method and pattern.
    const mounted = app.routes.some((r) => r.method === route.method && r.path === route.path);
    expect(mounted, `${keyOf(route)} is not registered on the gateway app`).toBe(true);
  });
});

/** The credential the extension sends to a contract route, or none for a public route. */
function credentialFor(route: ContractRoute): string | null {
  const recipe = recipeFor(route);
  if (!route.authenticated) return null;
  if (recipe.editCredential) return editToken;
  if (recipe.notesCredential) return notesToken;
  if (recipe.findCredential) return findToken;
  return browserToken;
}

describe("a well-formed request is served", () => {
  test.each(contract.gatewayRoutes)("$method $path", async (route) => {
    const recipe = recipeFor(route);
    const { path, init } = await recipe.build();
    const res = await call(path, credentialFor(route), init);
    expect(res.status, `${keyOf(route)} answered ${res.status}: ${await res.text()}`).toBe(
      recipe.expected,
    );
  });
});

describe("newer extension fields respect each route's compatibility boundary", () => {
  // A store build ships ahead of the gateways it talks to; an optional field
  // it adds is ignored by capture routes. Signed enrollment transcripts stay strict.
  const withBody = contract.gatewayRoutes.filter((r) => !["GET", "DELETE"].includes(r.method));

  test.each(withBody)("$method $path handles an unknown body field", async (route) => {
    const recipe = recipeFor(route);
    const { path, init } = await recipe.build();
    const body: unknown = JSON.parse(String(init.body));
    expect(body, `${keyOf(route)} sends a JSON object`).toBeTypeOf("object");
    const res = await call(path, credentialFor(route), {
      ...init,
      body: JSON.stringify({ ...(body as object), fieldFromANewerExtension: true }),
    });
    expect(res.status, `${keyOf(route)} answered ${res.status}: ${await res.text()}`).toBe(
      recipe.unknownBodyStatus ?? recipe.expected,
    );
  });

  test("GET /browser/notes/edit ignores an unknown query parameter", async () => {
    const res = await call(
      "/browser/notes/edit?url=https%3A%2F%2Fexample.org%2Farticle&fieldFromANewerExtension=1",
      findToken,
    );
    expect(res.status, await res.text()).toBe(200);
  });
});

describe("a browser's reported version", () => {
  // The extension appends its manifest version to the requests it already
  // makes. Every authenticated route must answer exactly as it does without it,
  // so a gateway that predates the parameter and one that reads it agree.
  const authenticated = contract.gatewayRoutes.filter((r) => r.authenticated);

  test.each(authenticated)("$method $path answers the same with ?clientVersion", async (route) => {
    const recipe = recipeFor(route);
    const { path, init } = await recipe.build();
    const separator = path.includes("?") ? "&" : "?";
    const res = await call(`${path}${separator}clientVersion=0.7.0`, credentialFor(route), init);
    expect(res.status, `${keyOf(route)} answered ${res.status}: ${await res.text()}`).toBe(
      recipe.expected,
    );
  });

  test("a push carrying a new version moves only the pushing browser's row", async () => {
    const pushing = createDevice(db, {
      name: "invented pushing browser",
      kind: "browser",
      capabilities: { version: "0.6.0" },
    });
    const sibling = createDevice(db, {
      name: "invented sibling browser",
      kind: "browser",
      capabilities: { version: "0.6.0" },
    });
    const token = createToken(db, pushing.id, [writeScope(SourceType("web"))]).token;
    const probe = json("POST", { documents: [] });

    const malformed = await call("/documents?clientVersion=seven", token, probe);
    expect(malformed.status).toBe(200);
    await vi.waitFor(() => expect(getDevice(db, pushing.id)!.version).toBe("0.6.0"));

    const res = await call("/documents?clientVersion=0.7.0", token, probe);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(getDevice(db, pushing.id)!.version).toBe("0.7.0"));
    expect(getDevice(db, pushing.id)!.versionSeenAt).toBeGreaterThanOrEqual(pushing.pairedAt);
    expect(getDevice(db, sibling.id)!.version).toBe("0.6.0");
  });

  test("a collector's token cannot move its version over HTTP", async () => {
    const collector = createDevice(db, {
      name: "invented collector",
      kind: "collector",
      capabilities: { version: "0.6.0" },
    });
    const token = createToken(db, collector.id, [SCOPE_WRITE_ALL]).token;
    const res = await call(
      "/documents?clientVersion=0.7.0",
      token,
      json("POST", { documents: [] }),
    );
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(getDevice(db, collector.id)!.version).toBe("0.6.0");
  });
});

describe("optional browser features require explicit experimental mode", () => {
  test("synthetic mode alone hides feature routes even for existing optional tokens", async () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
    vi.stubEnv("OMNESIS_SYNTHETIC", "1");
    for (const feature of ["notes", "find"]) {
      for (const [path, token, init] of [
        [`/browser/${feature}`, feature === "notes" ? notesToken : findToken, undefined],
        [
          `/browser/${feature}/authorization`,
          browserToken,
          { method: "POST", body: JSON.stringify({ id: randomUUID() }) },
        ],
        [`/browser/${feature}/authorization/${randomUUID()}`, browserToken, undefined],
        [`/admin/browser-${feature}/authorizations/${randomUUID()}`, adminToken, undefined],
        [
          `/admin/browser-${feature}/authorizations/${randomUUID()}/approve`,
          adminToken,
          { method: "POST" },
        ],
      ] as const)
        expect((await call(path, token, init)).status, path).toBe(404);
    }
    for (const path of [
      "/browser/notes/enable",
      "/browser/find/enable",
      "/browser/notes/edit/enable",
    ]) {
      expect((await call(path, browserToken, json("POST", { id: randomUUID() }))).status).toBe(404);
    }
    expect(
      (await call("/browser/notes/edit?url=https%3A%2F%2Fexample.org", findToken)).status,
    ).toBe(404);
    expect(
      (
        await call(
          `/browser/notes/edit/${randomUUID()}`,
          editToken,
          json("PATCH", {
            version: 1,
            url: "https://example.org",
            text: "A hidden revision",
            revision: "0".repeat(64),
          }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await call("/browser/find/search", findToken, {
          method: "POST",
          body: JSON.stringify({ text: "hidden query" }),
        })
      ).status,
    ).toBe(404);
    for (const [path, body] of [
      ["/browser/find/search/v2", { version: 2, mode: "agentic", text: "hidden query" }],
      ["/browser/find/suggest", { version: 1, text: "hidden query" }],
    ] as const)
      expect((await call(path, findToken, json("POST", body))).status).toBe(404);
    expect(
      (
        await call("/browser/notes", notesToken, {
          method: "POST",
          body: JSON.stringify({
            version: 1,
            id: randomUUID(),
            text: "hidden note",
            page: { url: "https://example.org/hidden" },
          }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call("/documents", browserToken, {
          method: "POST",
          body: JSON.stringify({ documents: [] }),
        })
      ).status,
    ).toBe(200);
  });
});

describe("the authenticated flag matches the route's guard", () => {
  const authenticated = contract.gatewayRoutes.filter((r) => r.authenticated);
  const open = contract.gatewayRoutes.filter((r) => !r.authenticated);

  test.each(authenticated)("$method $path refuses a missing token with 401", async (route) => {
    const { path, init } = await recipeFor(route).build();
    const res = await call(path, null, init);
    expect(res.status, keyOf(route)).toBe(401);
  });

  test.each(open)("$method $path serves a request with no token", async (route) => {
    const { path, init } = await recipeFor(route).build();
    const res = await call(path, null, init);
    expect([401, 403], `${keyOf(route)} answered ${res.status}`).not.toContain(res.status);
  });
});

describe("pairing", () => {
  test("a browser code redeems into the contract's device kind and token scopes", async () => {
    const res = await call(
      "/devices/pair",
      null,
      json("POST", pairingBody(await mintBrowserPairingCode())),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      device: { id: string; name: string; kind: string };
      token: string;
      scopes: string[];
    };
    expect(body.device.kind).toBe(contract.deviceKind);
    expect(body.device.name).toBe("invented browser profile");
    expect(body.scopes).toEqual(contract.tokenScopes);

    // Default pairing opens capture and automatic credential brokers;
    // feature operations still require their separate narrow credentials.
    for (const route of contract.gatewayRoutes.filter((r) => r.authenticated)) {
      const recipe = recipeFor(route);
      const { path, init } = await recipe.build(body.token);
      const reply = await call(path, body.token, init);
      expect(reply.status, `${keyOf(route)} with the paired token`).toBe(
        recipe.notesCredential || recipe.findCredential || recipe.editCredential
          ? 403
          : recipe.expected,
      );
    }
  });

  test("a code made for another kind of device is refused before any device exists", async () => {
    const res0 = await call("/admin/devices/pair", adminToken, json("POST", { kind: "portal" }));
    expect(res0.status).toBe(200);
    const { pairingCode } = (await res0.json()) as { pairingCode: string };
    const before = (db.prepare("SELECT COUNT(*) AS n FROM devices").get() as { n: number }).n;

    const res = await call("/devices/pair", null, json("POST", pairingBody(pairingCode)));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code?: string }).code).toBe("PAIRING_KIND_MISMATCH");
    expect((db.prepare("SELECT COUNT(*) AS n FROM devices").get() as { n: number }).n).toBe(before);

    // The refused code is untouched: the client it was made for still redeems it.
    const owner = await call(
      "/devices/pair",
      null,
      json("POST", { pairingCode, deviceKind: "portal", capabilities: { platform: "web" } }),
    );
    expect(owner.status).toBe(200);
    expect(((await owner.json()) as { device: { kind: string } }).device.kind).toBe("portal");
  });

  test("a read-only token is not enough for the browser's routes", async () => {
    const readOnly = mintToken("cli", [SCOPE_READ]);
    const res = await call("/web-capture-policy", readOnly, { method: "GET" });
    expect(res.status).toBe(403);
  });
});
