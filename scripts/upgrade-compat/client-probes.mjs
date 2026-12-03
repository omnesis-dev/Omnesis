// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchProcess, loopbackUrl } from "./wire-process.mjs";

/** Content-free evidence from an actual historical/current extension push actor. */
export function assertBrowserProbe(result) {
  assert.equal(result.protocol, "production-extension-push");
  assert.equal(result.paired, true);
  assert.equal(typeof result.expectedReuse, "boolean");
  assert.equal(result.credentialsReused, result.expectedReuse);
  assert.equal(result.documentCount, 1, "A repeated page capture must keep one stored document");
  assert.equal(result.documentIdentityPreserved, true);
  assert.equal(result.deviceIdentityPreserved, true);
  assert.equal(result.updatedContentReadable, true);
  assert.equal(result.queuedAfterRestart, 2);
  assert.equal(result.delivered, 2);
  assert.equal(result.retained, 0);
  assert.equal(result.dropped, 0);
  assert.ok(
    Number.isInteger(result.expectedVisitRows) && result.expectedVisitRows > 0,
    "A visit must actually have been queued",
  );
  assert.equal(result.visitRows, result.expectedVisitRows);
  assert.equal(result.nonWebWriteStatus, 403);
  assert.equal(result.policyReadable, true);
  return result;
}

/** Run both real extension generations before and after the gateway moves. */
export async function clientProbes({
  gateway,
  baselineCheckout,
  candidateCheckout,
  output,
  phase,
}) {
  const base = loopbackUrl(gateway.base);
  assert.ok(
    ["before-gateway-upgrade", "after-gateway-upgrade"].includes(phase),
    "Client probe phase must name the gateway transition",
  );
  const results = [];
  const root = resolve(output, "browser-protocol");
  await mkdir(root, { recursive: true });
  for (const [label, checkout] of [
    ["baseline", baselineCheckout],
    ["candidate", candidateCheckout],
  ]) {
    const directory = join(root, label, phase);
    await mkdir(directory, { recursive: true });
    const resultFile = join(directory, "result.json");
    const requestFile = join(directory, "request.json");
    await writeFile(
      requestFile,
      JSON.stringify({
        checkout: resolve(checkout),
        base,
        adminToken: gateway.token,
        phase,
        label,
        stateFile: join(root, label, "state.json"),
        resultFile,
      }),
      { mode: 0o600 },
    );
    const actor = await launchProcess(
      checkout,
      fileURLToPath(new URL("./client-process.mjs", import.meta.url)),
      [requestFile],
      directory,
    );
    let timer;
    try {
      const ended = await Promise.race([
        actor.closed,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Extension compatibility actor exceeded its 90 second budget")),
            90_000,
          );
        }),
      ]);
      if (ended.code !== 0)
        throw new Error(
          `Extension compatibility actor ${label}/${phase} failed; inspect its private process.log`,
        );
      const result = assertBrowserProbe(JSON.parse(await readFile(resultFile, "utf8")));
      results.push({ label, phase, ...result });
    } finally {
      clearTimeout(timer);
      await actor.stop();
    }
  }
  return results;
}
