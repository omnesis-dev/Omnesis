// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFreshTestDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import {
  deleteDocuments,
  upsertDocuments,
  upsertWithCursor,
} from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { buildKnowledgeDocumentInput } from "@omnesis/gateway/src/brain/knowledge/mirror.js";
import { resolveKnowledgeDocumentAlias } from "@omnesis/gateway/src/brain/knowledge/document-context.js";
import { isKnowledgeDocumentReadable } from "@omnesis/gateway/src/brain/knowledge/retrieval-fence.js";
import { createOpenLoop } from "@omnesis/gateway/src/brain/storage/open-loops.js";
import { applyTaskCommand, type TaskCommand } from "@omnesis/gateway/src/brain/storage/tasks.js";
import {
  getKnowledgeClaims,
  getKnowledgeNode,
  knowledgeClaimFingerprint,
  recordKnowledgeSourceChange,
  saveKnowledgeNode,
} from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
} from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { records, story, type Change, type Key, type RecordVersion } from "./story.mjs";
import type { OwnerOrientationRequest } from "@omnesis/gateway/src/brain/knowledge/orientation-types.js";
import type { SaveKnowledgeNodeInput } from "@omnesis/gateway/src/brain/knowledge/types.js";
import type { DocumentInput } from "@omnesis/types";

type Db = ReturnType<typeof createFreshTestDatabase>;
const provider = "example-studio";
const taskOrigin = { surface: "tasks", runId: "user:tasks" } as const;
const node = (id: string) => "studio_" + id;
export type Source = { id: string; hash: string; created: string };

/** Publish the same search projection that the interactive page tools
 * require, then prove that the alias reaches that exact revision. */
export function publishPage(
  db: Parameters<typeof saveKnowledgeNode>[0],
  input: Parameters<typeof saveKnowledgeNode>[1],
  now: number,
) {
  const { node } = saveKnowledgeNode(db, input, now);
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  const id = resolveKnowledgeDocumentAlias(db, "wiki:" + node.id);
  if (!id || !isKnowledgeDocumentReadable(db, id)) throw Error("Unpublished synthetic page");
}

export function writeSource(
  db: Db,
  row:
    | RecordVersion
    | { form: "page"; source: string; id: string; title: string; label: string; date: string },
  now: number,
  previous?: Source,
  projection: "document" | "calendar" = "document",
): Source {
  const at = new Date(now).toISOString();
  const created =
    previous?.created ?? (row.form === "page" ? new Date(row.date).toISOString() : at);
  const content =
    row.form === "page"
      ? row.label
      : [
          row.label,
          row.date,
          row.form === "event" ? row.end : "",
          "cancelled" in row ? "Cancelled" : "",
        ]
          .filter(Boolean)
          .join(" — ");
  const hash = createHash("sha256").update(content).digest("hex");
  const doc: DocumentInput = {
    providerId: provider as DocumentInput["providerId"],
    sourceId: row.source as DocumentInput["sourceId"],
    externalId: row.id,
    title: row.form === "page" ? row.title : row.label,
    content,
    contentHash: hash,
    sourceCreatedAt: created,
    sourceUpdatedAt: at,
    metadata:
      row.form === "event"
        ? projection === "calendar"
          ? {
              documentType: "event",
              extra: {
                start: row.date,
                end: row.end,
                status: "cancelled" in row ? "cancelled" : "confirmed",
              },
            }
          : {
              documentType: "event",
              scheduledAt: row.date,
              ...(row.end ? { endsAt: row.end } : {}),
            }
        : { documentType: "note" },
  };
  upsertWithCursor(db, {
    providerId: provider,
    sourceId: row.source,
    documents: [doc],
    hasMore: false,
    cursor: { complete: true },
    documentTemporalProjections:
      row.form === "event" && projection === "document"
        ? [
            {
              slot: "booking",
              start: "scheduledAt",
              end: "endsAt",
              kind: "event",
              modality: "scheduled",
              status: "cancelled" in row ? "cancelled" : "active",
            },
          ]
        : [],
  });
  const saved = db
    .prepare<[string, string], { id: string; hash: string }>(
      "SELECT id,content_hash hash FROM documents WHERE source_id=? AND external_id=?",
    )
    .get(row.source, row.id);
  if (!saved || saved.hash !== hash || (previous && saved.id !== previous.id))
    throw Error("Source replay mismatch");
  if (
    row.form === "event" &&
    projection === "document" &&
    !db.prepare("SELECT 1 FROM document_temporal_projections WHERE document_id=?").get(saved.id)
  )
    throw Error("Missing event projection");
  recordKnowledgeSourceChange(db, { documentId: saved.id, contentHash: hash }, now);
  return { ...saved, created };
}

function publish(
  db: Db,
  row: Extract<RecordVersion, { form: "page" }>,
  source: Source,
  now: number,
) {
  const id = node(row.id);
  const ref = "source:" + source.id;
  const revision = readKnowledgeSourceRevision(db, source.id);
  if (!revision) throw Error("Missing source for curated statement");
  const proposed: SaveKnowledgeNodeInput = {
    id,
    kind: "wiki",
    title: row.title,
    expectedRevision: getKnowledgeNode(db, id)?.revision ?? 0,
    inputVersions: { [ref]: revision },
    markdown: '<claim id="detail" refs="' + ref + '">' + row.label + "</claim>",
  };
  // Only the verifier is scripted. The store checks placement, claim fingerprint and revision.
  if (row.verified) {
    const claim = parseClaimMarkup(proposed.markdown).claims[0]!;
    proposed.claims = [
      {
        id: claim.id,
        verification: {
          status: "verified",
          verifier: CONTEXTUAL_VERIFIER,
          fingerprint: knowledgeClaimFingerprint(
            claim,
            proposed.inputVersions,
            undefined,
            knowledgeClaimContexts(proposed).get(claim.id),
          ),
        },
      },
    ];
  }
  publishPage(db, proposed, now);
  if ((getKnowledgeClaims(db, id)[0]?.verification === "verified") !== row.verified)
    throw Error("Verification precondition failed");
}

function command(db: Db, op: TaskCommand, now: number) {
  if (!applyTaskCommand(db, op, now, { recordInterest: false }).ok)
    throw Error("Commitment replay failed");
}

type Evidence = { key: Key; refs: string[]; active: boolean };
function mutate(db: Db, sources: Map<string, Source>, change: Change, now: number) {
  const { key, action } = change;
  const row = records[key];
  const previous = sources.get(row.id);
  const id = node(row.id);
  if (action === "withdraw") {
    if (!previous || !deleteDocuments(db, provider, row.source, [row.id]).includes(previous.id))
      throw Error("Failed withdrawal");
    recordKnowledgeSourceChange(
      db,
      { documentId: previous.id, contentHash: previous.hash, deleted: true },
      now,
    );
    return;
  }
  if (action === "finish") {
    command(db, { ...taskOrigin, kind: "complete", id }, now);
    return;
  }
  const source = action === "publish" ? previous : writeSource(db, row, now, previous);
  if (!source) throw Error("Missing replay source");
  sources.set(row.id, source);
  if (action === "invalidate") return;
  if (row.form === "page") publish(db, row, source, now);
  if (row.form === "task") {
    const docs = [source.id];
    const timing = row.due
      ? { deadline: { type: "by", date: row.date } }
      : { scheduledFor: row.date };
    if (previous)
      command(
        db,
        {
          ...taskOrigin,
          id,
          kind: "edit",
          fields: { ...timing, title: row.label, docs },
        },
        now,
      );
    else if (row.origin === "user")
      command(
        db,
        {
          ...taskOrigin,
          id,
          kind: "create",
          origin: "user",
          ...timing,
          title: row.label,
          docs,
        },
        now,
      );
    else {
      createOpenLoop(
        db,
        {
          createdByRun: "studio",
          id,
          docs,
          confidence: 0.8,
          importance: 0.5,
          title: row.label,
          ...timing,
        },
        now,
      );
      if (row.origin === "accepted") command(db, { ...taskOrigin, id, kind: "accept" }, now);
    }
  }
}

export type Observation = {
  id: string;
  request: OwnerOrientationRequest;
  evidence: Evidence[];
  capture: ReturnType<typeof captureOwnerOrientation>;
  readMs: number;
};

/** A passive capture asks no question. Save the same revision for a later query. */
export type Checkpoint = (now: number, image: Buffer) => void;
export function replay(checkpoint?: Checkpoint): Observation[] {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-awareness-"));
  try {
    const db = createFreshTestDatabase(join(dir, "isolated.db"));
    try {
      publishPage(
        db,
        {
          id: "orientation",
          kind: "root",
          title: "Current context",
          markdown:
            "Sacha Bellamy coordinates Glasswater listening walks and accessible exhibitions with Tilda. Moss runs the lending desk.",
          expectedRevision: 0,
          inputVersions: {},
        },
        Date.parse(story[0]!.at),
      );
      const sources = new Map<string, Source>();
      let prior = -Infinity;
      const observations: Observation[] = [];
      const seen = new Set<Key>();
      const current = new Map<string, Key>();
      for (const stage of story) {
        const now = Date.parse(stage.at);
        if (!(now > prior)) throw Error("Non-chronological story");
        prior = now;
        for (const change of stage.changes) {
          mutate(db, sources, change, now);
          seen.add(change.key);
          const id = records[change.key].id;
          if (change.action === "put" || change.action === "publish") current.set(id, change.key);
          else current.delete(id);
        }
        const evidence = [...seen].flatMap((key) => {
          const row = records[key];
          const source = sources.get(row.id);
          if (!source) return [];
          const refs = ["source:" + source.id];
          if (row.form !== "event")
            refs.push((row.form === "task" ? "loop:" : "wiki:") + node(row.id));
          return [{ key, refs, active: current.get(row.id) === key }];
        });
        for (const q of stage.probes) {
          const request = {
            now,
            timeZone: q.zone ?? "UTC",
            query: checkpoint ? "" : q.query,
            excludedSources: q.exclude ?? [],
            tasks: q.tasks ?? true,
            rootMaxChars: 8000,
          };
          const before = performance.now();
          const capture = captureOwnerOrientation(db, request);
          const readMs = performance.now() - before;
          observations.push({ id: q.id, request, capture, evidence, readMs });
        }
        checkpoint?.(now, db.serialize());
      }
      return observations;
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
