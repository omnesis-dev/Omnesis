// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { strict as assert } from "node:assert";
import { createGatewayDocumentPort } from "@omnesis/gateway/src/agent/ports.js";
import { resolveKnowledgeDocumentAlias } from "@omnesis/gateway/src/brain/knowledge/document-context.js";
import { build } from "./fixture.mjs";
import { stories } from "./stories.mjs";

// Disclosure holdout. A valid route four edges down can never grant a
// source read or cross a suppressed projection. Perturb the same database
// in turn so a control differs only at the point tested.
const stats = { controls: 0, withheld: 0, reads: 0 };
for (const story of stories) {
  const { db, challenge } = build(story, "copy", "all");
  try {
    const markers = challenge("measurement");
    const terminal = resolveKnowledgeDocumentAlias(db, "wiki:measurement")!;
    const path = ["measurement", "plan-one", "plan-two"];
    async function probe(mode: "open" | "hidden" | "limited" | "historical" | "disabled") {
      const port = createGatewayDocumentPort(db, undefined, {
        knowledgeReads: mode !== "disabled",
        allowVerifiedAnswers: mode !== "limited",
      });
      const hit = await port.fetch("wiki:overview", {
        knowledgeFocus: {
          question: story.question,
          ...(mode === "historical" ? { asOf: Date.UTC(2026, 2, 4) } : {}),
        },
      });
      assert.equal(hit === null, mode === "disabled");
      assert.equal(hit?.readSnapshot?.focusedAuthorities, undefined);
      const text = JSON.stringify(hit?.document ?? null);
      for (const marker of markers) assert.equal(text.includes(marker), false);
      assert.equal(text.includes(terminal), mode === "open");
      assert.equal(text.includes("check_updates"), mode === "open");
      if (mode === "open") stats.controls++;
      else stats.withheld++;
      stats.reads++;
    }
    await probe("open");
    for (const page of path) {
      const id = resolveKnowledgeDocumentAlias(db, "wiki:" + page)!;
      for (const mutation of [
        () => db.prepare("DELETE FROM documents WHERE id=?").run(id),
        () => db.prepare("UPDATE documents SET metadata='{}' WHERE id=?").run(id),
        () =>
          db
            .prepare("UPDATE knowledge_nodes SET fields_json=? WHERE id=?")
            .run(JSON.stringify({ withdrawn: true }), page),
      ]) {
        db.exec("SAVEPOINT suppress");
        mutation();
        await probe("hidden");
        db.exec("ROLLBACK TO suppress; RELEASE suppress");
      }
    }
    await probe("limited");
    await probe("historical");
    await probe("disabled");
    await probe("open");
  } finally {
    db.close();
  }
}
process.stdout.write(JSON.stringify(stats) + "\n");
