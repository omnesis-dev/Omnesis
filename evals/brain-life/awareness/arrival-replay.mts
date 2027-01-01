// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Cheap development replay. Measure what the request could carry before
 * asking a model. It cannot measure delivery latency, citations or answers. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { CitationReads } from "@omnesis/agent";
import { createGatewayDocumentPort } from "@omnesis/gateway/src/agent/ports.js";
import { openOriginals } from "@omnesis/gateway/src/agent/open-originals.js";
import { originalFence } from "@omnesis/gateway/src/agent/returning-store.js";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { responseBudget } from "../dialogue-protocol.mjs";
import { fixture, inventory, request } from "./arrival-fixture.mjs";
import { LIMIT, materialize } from "./arrival-gateway.mjs";
import { inspectHighlights } from "./arrival-opening.mjs";
import { snapshots } from "./arrival-story.mjs";
import { question } from "./arrival-questions.mjs";
import { openingCoverage } from "./arrival-score.mjs";
import { routeDelta, routeTotals } from "./route-deltas.mjs";

export async function replayOpening(id: string) {
  const dir = mkdtempSync(join(tmpdir(), "arrival-replay-"));
  try {
    const file = join(dir, "image.db");
    const { image, blank } = fixture(id);
    writeFileSync(file, image, { mode: 0o600 });
    const db = new Database(file, { readonly: true });
    try {
      const turn = { sessionId: "offline", messageId: id };
      const { library } = inventory(db);
      const reads = new CitationReads();
      const fence = originalFence(db);
      const view = captureOwnerOrientation(db, { ...request(question(id)), proposeExcerpts: true });
      // The blank arm receives the direct directory with its own brief.
      // Exercise the same replacement, without dispatching a conversation.
      const tail = "\n" + responseBudget(LIMIT);
      const control = materialize(blank.text + tail, blank, blank, "blank", 1, view);
      const blankRoutes = routeDelta(blank, control.system.split(tail)[0]!);
      const proposed = view.excerpts;
      const delivery =
        proposed &&
        (await openOriginals(
          turn,
          new AbortController().signal,
          createGatewayDocumentPort(db),
          reads,
          (rows) => !!fence(rows),
          { reason: "current_highlights", view: proposed },
        ));
      const packet = delivery?.packet();
      const text = packet ? view.overview + packet.section : view.text;
      const { opened } = inspectHighlights(text + "\n", view, library, proposed?.candidates ?? []);
      packet?.confirm();
      const evidence = [];
      for (const row of library) {
        const revision = reads.deliveredSourceRevision(turn, row.id);
        if (opened.includes(row.id)) {
          if (
            !revision ||
            revision !== proposed?.candidates.find((c) => c.documentId === row.id)?.revision
          )
            throw Error("Opening lacks a matching receipt");
          evidence.push({ key: row.key, passage: row.body, qualified: false, step: 0 });
        } else if (revision) throw Error("Receipt for an unopened lead");
      }
      return {
        id,
        blankRoutes,
        proposed: proposed?.candidates.length ?? 0,
        characters: text.length - view.overview.length,
        ...openingCoverage(id, evidence),
      };
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const rows = [];
  for (const id of snapshots) rows.push(await replayOpening(id));
  const totals = rows.reduce(
    (sum, r) => ({
      proposed: sum.proposed + r.proposed,
      opened: sum.opened + r.openingDocuments,
      offTopic: sum.offTopic + r.openingOffTopic,
      covered: sum.covered + r.openingFacts,
      crossChecks: sum.crossChecks + Number(r.openingScope),
      required: sum.required + r.required,
      characters: sum.characters + r.characters,
    }),
    { proposed: 0, opened: 0, offTopic: 0, covered: 0, crossChecks: 0, required: 0, characters: 0 },
  );
  const blankRoutes = routeTotals(rows.map((row) => row.blankRoutes));
  process.stdout.write(JSON.stringify({ totals, blankRoutes, rows }) + "\n");
}
