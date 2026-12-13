// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import "../../../packages/collector/src/e2e/synth-env.ts";
import { SyntheticE2EHarness } from "../../../packages/collector/src/e2e/synth-harness.ts";

// An old portal tab can outlive a gateway upgrade. Re-serialize the level
// with the actual editor from that checkout, then save it over HTTPS.
const harness = new SyntheticE2EHarness({
  gatewayMode: "experimental",
  labFeatures: { watches: true },
  universe: "default",
  agentBackend: "replay",
});
try {
  await harness.start();
  const editor = await harness.gatewayJson("/admin/devices", {
    method: "POST",
    body: JSON.stringify({ kind: "ios", name: "Fictional editor", scopes: ["admin", "read"] }),
  });
  async function save(path, body) {
    const response = await fetch(harness.gatewayUrl + "/admin/access/levels" + path, {
      method: path ? "PATCH" : "POST",
      body: JSON.stringify(body),
      headers: { Authorization: `Bearer ${editor.token}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    return { status: response.status, ...(await response.json()) };
  }
  for (const checkout of process.argv.slice(2)) {
    const api = await import(
      pathToFileURL(
        resolve(checkout, "packages/gateway/portal/js/components/grant-builder-state.js"),
      ).href
    );
    const { version: tag } = JSON.parse(
      await readFile(resolve(checkout, "packages/cli/package.json"), "utf8"),
    );
    const created = await save("", {
      name: `Watch fixture ${tag}`,
      rules: [
        {
          capability: "answer",
          sources: { mode: "all", sourceIds: [] },
          release: { mode: "unreviewed" },
          watches: "ask",
        },
      ],
    });
    assert.equal(created.status, 201);
    const path = "/" + created.level.id;
    const renamed = await save(path, {
      name: `Updated fixture ${tag}`,
      expectedRevision: created.level.revision,
    });
    assert.equal(renamed.status, 200);
    const { rules, revision } = renamed.level;
    assert.equal(rules[0].watches, "ask");
    const data = api.normalizeGrantRules(rules);
    data.notes = api.newGrantRule("notes");
    const changed = await save(path, {
      expectedRevision: revision,
      rules: api.serializeGrantRules(data),
    });
    if (/^0\.[78]\./.test(tag)) {
      assert.equal(changed.status, 409);
      assert.match(changed.message, /Watches/);
      const retry = await save(path, {
        expectedRevision: revision,
        name: `Checked fixture ${tag}`,
      });
      assert.equal(retry.status, 200);
      assert.deepEqual(retry.level.rules, rules);
    } else {
      assert.equal(changed.status, 200);
      assert.equal(changed.level.rules.find((rule) => rule.capability === "answer").watches, "ask");
      assert.ok(changed.level.rules.some((rule) => rule.capability === "notes"));
    }
    process.stdout.write(`PASS ${tag} access editor preserves the watch grant\n`);
  }
} finally {
  await harness.destroy();
}
