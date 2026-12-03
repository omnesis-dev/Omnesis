// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isEntryScript } from "../lib/is-entry-script.mjs";
import { loopbackUrl, requestJson } from "./wire-process.mjs";

/** Never let a tested client send even synthetic credentials off the isolated gateway. */
export function gatewayFetch(base, implementation = fetch) {
  const origin = loopbackUrl(base);
  return (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, origin, "Extension probe attempted an off-gateway request");
    return implementation(url.href, {
      ...init,
      body: init.method === "GET" || init.method === "HEAD" ? undefined : init.body,
      redirect: "error",
      signal: init.signal ?? AbortSignal.timeout(30_000),
    });
  };
}

async function save(file, state) {
  const pending = `${file}.${randomUUID()}.tmp`;
  await writeFile(pending, JSON.stringify(state), { mode: 0o600 });
  await rename(pending, file);
}

export async function runBrowserActor(request) {
  const { checkout, adminToken, phase, label, stateFile } = request;
  const base = loopbackUrl(request.base);
  const transport = gatewayFetch(base);
  // launchProcess installs this checkout's own tsx loader; production imports
  // and their runtime dependencies resolve from the version actually tested.
  const {
    PushClient,
    pair,
    buildWebPageDocument,
    buildPageVisit,
    CapturePolicyClient,
    PersistentQueue,
  } = await import(pathToFileURL(join(checkout, "extension/src/push/index.ts")).href);
  const version = JSON.parse(
    await readFile(join(checkout, "extension/package.json"), "utf8"),
  ).version;
  let state;
  try {
    state = JSON.parse(await readFile(stateFile, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const reused = state !== undefined;
  if (!state) {
    const minted = await requestJson(base, adminToken, "/admin/devices/pair", {
      name: `Upgrade browser ${label}`,
      kind: "browser",
    });
    const paired = await pair(base, minted.pairingCode, transport, `Upgrade ${label}`, { version });
    assert.deepEqual(paired.scopes, ["write:web"]);
    state = { paired, storage: {}, visits: [], documentId: null };
    await save(stateFile, state);
  }
  let writes = Promise.resolve();
  const store = {
    async get(key) {
      await writes;
      return JSON.parse(await readFile(stateFile, "utf8")).storage[key];
    },
    set(key, value) {
      writes = writes.then(async () => {
        state.storage[key] = value;
        await save(stateFile, state);
      });
      return writes;
    },
  };
  const makeClient = () =>
    new PushClient({
      gatewayUrl: base,
      token: state.paired.token,
      store,
      fetch: transport,
      clientVersion: version,
    });
  const token = `compatbrowser${label}`;
  const url = `https://guides.example.org/${token}`;
  const visitedAt = new Date().toISOString();
  const content = `${token} invented release compatibility guide, ${phase}.`;
  const document = await buildWebPageDocument({
    normalizedUrl: url,
    title: `${token} compatibility guide`,
    text: content,
    contentHash: createHash("sha256").update(content).digest("hex"),
    visitedAt,
    browserProfile: { deviceId: state.paired.device.id, label: `Upgrade ${label}` },
  });
  const first = makeClient();
  await first.enqueueDocument(document);
  await first.enqueueVisit(
    buildPageVisit({ normalizedUrl: url, title: document.title, visitedAt, dwellMs: 8200 }),
  );
  // A new facade reads the persisted queue, as an MV3 service-worker restart does.
  const queued = await new PersistentQueue(store).list();
  assert.equal(queued.length, 2, "Both pending planes must survive the durable store reload");
  const restarted = makeClient();
  const drained = await restarted.drain();
  assert.equal(
    drained.delivered,
    2,
    "The real push client did not deliver both content and visit planes",
  );
  assert.equal(drained.retained, 0);
  assert.equal(drained.dropped, 0);
  assert.equal(drained.suppressed, 0);
  const matches = await requestJson(base, adminToken, `/documents/search?q=${token}&limit=100`);
  const pages = matches.results.filter((row) => row.source_id === "web");
  assert.equal(pages.length, 1);
  const stored = await requestJson(
    base,
    adminToken,
    `/documents/${encodeURIComponent(pages[0].id)}`,
  );
  assert.equal(stored.content, content);
  const metadata =
    typeof stored.metadata === "string" ? JSON.parse(stored.metadata) : stored.metadata;
  assert.equal(
    metadata.extra.browserDeviceId,
    state.paired.device.id,
    "The existing browser credential must still attribute writes to the original device",
  );
  if (state.documentId !== null)
    assert.equal(
      pages[0].id,
      state.documentId,
      "A gateway upgrade must not mint a new page identity",
    );
  state.documentId = pages[0].id;
  state.visits.push(visitedAt);
  const rows = await requestJson(base, adminToken, "/analytics/sql", {
    sql: `SELECT visited_at FROM page_visits WHERE url = '${url}'`,
  });
  assert.equal(rows.rows.length, state.visits.length);
  const refused = await transport(`${base}/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${state.paired.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      documents: [{ ...document, providerId: "google", sourceId: "gmail:compat-probe" }],
    }),
  });
  assert.equal(refused.status, 403, "A historical browser token must remain web-only");
  await new CapturePolicyClient(base, state.paired.token, transport).read();
  await save(stateFile, state);
  return {
    protocol: "production-extension-push",
    paired: true,
    credentialsReused: reused,
    expectedReuse: phase === "after-gateway-upgrade",
    documentCount: pages.length,
    documentIdentityPreserved: true,
    deviceIdentityPreserved: true,
    updatedContentReadable: true,
    queuedAfterRestart: queued.length,
    delivered: drained.delivered,
    retained: drained.retained,
    dropped: drained.dropped,
    visitRows: rows.rows.length,
    expectedVisitRows: state.visits.length,
    nonWebWriteStatus: refused.status,
    policyReadable: true,
  };
}

if (isEntryScript(import.meta.url)) {
  const request = JSON.parse(await readFile(process.argv[2], "utf8"));
  const result = await runBrowserActor(request);
  await writeFile(request.resultFile, JSON.stringify(result), { mode: 0o600 });
}
