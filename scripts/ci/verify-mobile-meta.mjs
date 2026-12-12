// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:https";
import { pairNativeOwner } from "./native-e2e-pair.mjs";

assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
const state = process.env.OMNESIS_CONFIG_DIR;
const gatewayURL = "https://localhost:18647";
const ca = readFileSync(state + "/tls/cert.pem");
const { apiToken, deviceId } = await pairNativeOwner({
  gatewayURL,
  ca,
  kind: "ios",
  bootstrapToken: readFileSync(state + "/token", "utf8").trim(),
});

function call(path, body) {
  return new Promise((resolve, reject) => {
    const req = request(
      new URL(path, gatewayURL),
      {
        method: body ? "POST" : "GET",
        ca,
        signal: AbortSignal.timeout(30000),
        headers: { Authorization: "Bearer " + apiToken, "Content-Type": "application/json" },
      },
      (response) => {
        let raw = "";
        response.setEncoding("utf8");
        response.on("error", reject);
        response.on("data", (chunk) => {
          raw += chunk;
        });
        response.on("end", () => {
          if (response.statusCode !== 200)
            return reject(new Error(path + " HTTP " + response.statusCode));
          try {
            resolve(JSON.parse(raw));
          } catch {
            reject(new Error("No JSON returned"));
          }
        });
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

await call("/admin/sources", { type: "photos", accountId: "local", deviceId, enabled: true });
const path = "/sync-state/photos:local";
const identity = {
  label: "Test media",
  icon: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};
const meta = { ...identity, family: identity };
const empty = await call(path);
assert.equal(empty.cursor, null);
assert.equal(empty.lastSyncedAt, null);
assert.equal((await call(path + "/meta", meta)).ok, true);
const fresh = await call(path);
assert.equal(fresh.cursor, null);
assert.equal(fresh.lastSyncedAt, null);
assert.equal(fresh.wipeEpoch, empty.wipeEpoch);
// Reproduce the old identity write without using an actual source library.
assert.equal((await call(path, { ...meta, cursor: fresh.cursor ?? {} })).ok, true);
const legacy = await call(path);
assert.deepEqual(legacy.cursor, {});
assert.ok(legacy.lastSyncedAt);
assert.ok(Number.isSafeInteger(legacy.wipeEpoch) && legacy.wipeEpoch >= 0);
const progress = { cursor: { page: 42 }, label: identity.label, writeEpoch: legacy.wipeEpoch };
assert.equal((await call(path, progress)).ok, true);
const before = await call(path);
assert.equal((await call(path + "/meta", meta)).ok, true);
const after = await call(path);
assert.deepEqual(after.cursor, { page: 42 });
assert.equal(after.lastSyncedAt, before.lastSyncedAt);
assert.equal(after.wipeEpoch, before.wipeEpoch);
