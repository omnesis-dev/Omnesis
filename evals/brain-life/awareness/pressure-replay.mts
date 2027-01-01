// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFreshTestDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { deleteDocumentsByIds } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { createOpenLoop, updateOpenLoop } from "@omnesis/gateway/src/brain/storage/open-loops.js";
import { applyTaskCommand } from "@omnesis/gateway/src/brain/storage/tasks.js";
import {
  getKnowledgeClaims,
  getKnowledgeNode,
  knowledgeClaimFingerprint,
  recordKnowledgeSourceChange,
} from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
} from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import {
  publishPage,
  writeSource,
  type Source,
  type Observation,
  type Checkpoint,
} from "./replay.mjs";
import {
  commitments,
  documents,
  pages,
  pressure,
  when,
  zone,
  type Booking,
  type Doc,
  type Item,
  type Task,
} from "./pressure-story.mjs";
import type { SaveKnowledgeNodeInput } from "@omnesis/gateway/src/brain/knowledge/types.js";

type Db = ReturnType<typeof createFreshTestDatabase>;
const origin = { surface: "tasks", runId: "user:tasks" } as const;
type Evidence = {
  key: Item;
  text: string;
  at: number;
  end?: number;
  form: "scheduled" | "deadline" | "update";
  sources: Doc[];
  refs: string[];
  owner?: string;
};
export type Proof = Evidence & { horizon: "today" | "week"; blocked?: string };
export type Reading = Omit<Observation, "evidence"> & { evidence: Proof[] };

function play(db: Db, checkpoint?: Checkpoint) {
  const records = new Map<Doc, Source>();
  const live = new Map<string, Doc>();
  const tasks = new Set<Task>();
  const active = new Set<Item>();
  const history: Evidence[] = [];
  const output: Reading[] = [];
  const stored = (key: Doc) => {
    const source = records.get(key);
    if (!source) throw Error("Evidence not yet available");
    return source;
  };
  const ref = (k: Doc) => "source:" + stored(k).id;
  let prior = -Infinity;
  let interrupts = 0;
  publishPage(
    db,
    {
      kind: "root",
      id: "orientation",
      title: "Current context",
      markdown: "Sacha leads Rill House sound tours. Tilda heads the projection crew.",
      expectedRevision: 0,
      inputVersions: {},
    },
    Date.parse(when(pressure[0]!.at)),
  );
  for (const step of pressure) {
    const now = Date.parse(when(step.at));
    if (!(now > prior)) throw Error("Out of order");
    prior = now;
    for (const key of step.put ?? []) {
      const row = documents[key];
      const previous = live.get(row.id);
      const source = writeSource(db, row, now, previous && stored(previous));
      records.set(key, source);
      live.set(row.id, key);
      if (row.form !== "event") continue;
      const booking = key as Booking;
      active.add(booking);
      history.push({
        key: booking,
        form: "scheduled",
        text: row.label,
        at: Date.parse(row.date),
        end: Date.parse(row.end),
        sources: [key],
        refs: [ref(key)],
      });
    }
    for (const key of step.withdraw ?? []) {
      const { id, hash } = stored(key);
      if (!deleteDocumentsByIds(db, [id]).includes(id)) throw Error("Missing pressure withdrawal");
      recordKnowledgeSourceChange(db, { documentId: id, contentHash: hash, deleted: true }, now);
      live.delete(documents[key].id);
    }
    for (const key of step.accept ?? []) {
      const { id, source, date, label, state } = commitments[key];
      createOpenLoop(
        db,
        {
          id,
          createdByRun: "studio",
          title: label,
          confidence: 0.85,
          importance: 0.5,
          deadline: { type: "by", date },
          docs: [stored(source).id],
        },
        now,
      );
      if (
        state !== "suggested" &&
        !applyTaskCommand(db, { ...origin, id, kind: "accept" }, now, { recordInterest: false }).ok
      )
        throw Error("Could not accept commitment");
      if (state === "snoozed") updateOpenLoop(db, id, { state: "snoozed" }, now);
      if (state === "open") tasks.add(key);
      active.add(key);
      const owner = "loop:" + id;
      history.push({
        key,
        form: "deadline",
        text: label,
        at: Date.parse(date),
        sources: [source],
        owner,
        refs: [owner, ref(source)],
      });
    }
    for (const key of step.finish ?? []) {
      if (
        !tasks.delete(key) ||
        !applyTaskCommand(db, { ...origin, id: commitments[key].id, kind: "complete" }, now, {
          recordInterest: false,
        }).ok
      )
        throw Error("Commitment was not open");
    }
    for (const key of step.publish ?? []) {
      const { id, title, label, sources } = pages[key];
      const refs = sources.map(ref);
      const owner = "wiki:" + id;
      const doc: SaveKnowledgeNodeInput = {
        id,
        title,
        kind: "wiki",
        expectedRevision: getKnowledgeNode(db, id)?.revision ?? 0,
        inputVersions: Object.fromEntries(
          sources.map((k) => {
            const version = readKnowledgeSourceRevision(db, stored(k).id);
            if (!version || live.get(documents[k].id) !== k)
              throw Error("Cannot publish old evidence");
            return [ref(k), version];
          }),
        ),
        markdown: '<claim id="detail" refs="' + refs.join(" ") + '">' + label + "</claim>",
      };
      const claim = parseClaimMarkup(doc.markdown).claims[0]!;
      doc.claims = [
        {
          id: claim.id,
          verification: {
            status: "verified",
            verifier: CONTEXTUAL_VERIFIER,
            fingerprint: knowledgeClaimFingerprint(
              claim,
              doc.inputVersions,
              undefined,
              knowledgeClaimContexts(doc).get(claim.id),
            ),
          },
        },
      ];
      publishPage(db, doc, now);
      if (getKnowledgeClaims(db, id)[0]?.verification !== "verified")
        throw Error("Unverified fixture");
      for (const prev of history) if (prev.owner === owner) active.delete(prev.key);
      active.add(key);
      history.push({
        key,
        form: "update",
        text: label,
        at: Math.max(...sources.map((k) => Date.parse(stored(k).created))),
        sources,
        owner,
        refs: [owner, ...refs],
      });
    }
    for (const q of step.questions) {
      const request = {
        now,
        timeZone: zone,
        query: checkpoint ? "" : q.question,
        tasks: q.tasks ?? true,
        excludedSources: q.exclude ?? [],
        rootMaxChars: 8000,
      };
      if (step.interrupt && q === step.questions[0]) {
        const abort = new Error("Interrupted context read");
        let checks = 0;
        try {
          captureOwnerOrientation(db, request, () => {
            if (++checks === 3) throw abort;
          });
          throw Error("Cancellation point was never reached");
        } catch (error) {
          if (error !== abort || db.inTransaction) throw error;
        }
        interrupts++;
      }
      // This story stays in one offset and civil week. Its assertions derive
      // from original, owner, and page actions, never a query of the candidate pool.
      const civil = (ms: number) => new Date(ms - 210 * 60_000).toISOString().slice(0, 10);
      const evidence = history.map((item): Proof => {
        const start = civil(item.at);
        const end = item.end ? civil(item.end - 1) : start;
        const today = civil(now);
        const horizon = start <= today && end >= today ? "today" : "week";
        const blocked =
          !active.has(item.key) || item.sources.some((k) => live.get(documents[k].id) !== k)
            ? "revoked"
            : item.sources.some((k) => request.excludedSources.includes(documents[k].source))
              ? "excluded"
              : item.form === "deadline" && (!request.tasks || !tasks.has(item.key as Task))
                ? "not-open"
                : start > "2026-12-13" || end < "2026-12-07"
                  ? "outside-week"
                  : undefined;
        return { ...item, horizon, blocked };
      });
      const start = performance.now();
      const capture = captureOwnerOrientation(db, request);
      output.push({ id: q.id, request, capture, readMs: performance.now() - start, evidence });
    }
    checkpoint?.(now, db.serialize());
  }
  if (interrupts !== 1) throw Error("Missing interrupted read");
  return output;
}

export function replayPressure(checkpoint?: Checkpoint) {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-awareness-pressure-"));
  try {
    const db = createFreshTestDatabase(join(dir, "isolated.db"));
    try {
      return play(db, checkpoint);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
