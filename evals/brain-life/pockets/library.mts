// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { seedSourceStats } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { originalFence } from "@omnesis/gateway/src/agent/returning-store.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
} from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { readQualifiedKnowledgeSupport } from "@omnesis/gateway/src/brain/knowledge/qualified-support.js";
import { knowledgeClaimFingerprint } from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import { publishPage } from "../awareness/replay.mjs";
import { openLibrary } from "../bridges/library.mjs";
import { hash } from "../interpretations/world.mjs";
import { instant, type History } from "./cases.mjs";
import type { SaveKnowledgeNodeInput } from "@omnesis/gateway/src/brain/knowledge/types.js";

export type Library = Awaited<ReturnType<typeof openLibrary>>;
type Db = Library["gatewayDb"];
type Evidence = { link?: string; id: string; text: string; ref: string; revision: string | number };

function save(
  db: Db,
  kind: "root" | "wiki",
  id: string,
  title: string,
  evidence: Evidence[],
  now: number,
) {
  const input: SaveKnowledgeNodeInput = {
    id,
    kind,
    title,
    expectedRevision: 0,
    markdown: evidence
      .map(
        (e) =>
          (e.link ?? "") + '<claim id="' + e.id + '" refs="' + e.ref + '">' + e.text + "</claim>",
      )
      .join("\n\n"),
    inputVersions: Object.fromEntries(evidence.map((e) => [e.ref, e.revision])),
  };
  const parsed = parseClaimMarkup(input.markdown);
  const context = knowledgeClaimContexts(input);
  input.claims = parsed.claims.map((c) => ({
    id: c.id,
    verification: {
      status: "verified",
      verifier: CONTEXTUAL_VERIFIER,
      fingerprint: knowledgeClaimFingerprint(c, input.inputVersions, undefined, context.get(c.id)),
    },
  }));
  publishPage(db, input, now - 180000);
  if (kind !== "wiki") return;
  // This checks the fixture, outside the reader. Larger pages take several
  // reads. The owner's normal per-call limit still applies in the experiment.
  for (let i = 0; i < evidence.length; i += 8) {
    const capturedRefs = evidence.slice(i, i + 8).map((e) => "wiki:" + id + "#claim:" + e.id);
    const { verifiedSupport } = readQualifiedKnowledgeSupport(db, id, { now, capturedRefs });
    const checked = new Set(verifiedSupport.map((r) => r.ref));
    if (capturedRefs.some((ref) => !checked.has(ref))) throw Error("Page proof did not qualify");
  }
}

export interface Edition {
  pages: {
    id: string;
    title: string;
    claims: readonly { id: string; text: string; doc: string; section?: string }[];
  }[];
  overview: { pageId: string; reference: string; text: string }[];
}

export function supplied(h: History): Edition {
  return {
    pages: h.pages,
    overview: h.pages.map((p) => ({
      pageId: p.id,
      reference: p.claims[0].id,
      text: p.claims[0].text,
    })),
  };
}

/** The verifier decisions are scripted. The live overview can be too
 * long to display every activity, including some asked about later. */
export async function desk(h: History, prepared?: Edition) {
  return await publishLibrary(h.rows, prepared ?? supplied(h), !!prepared);
}

export async function publishLibrary(
  originals: History["rows"],
  edition: Edition,
  linked = true,
  now = instant,
) {
  const source = await openLibrary(originals, now);
  const db = source.gatewayDb;
  try {
    // The small lexical library bulk-loads raw rows. Restore the source counters
    // used to qualify automatic owner openings before preparing any prompt.
    if (!db.memory) throw Error("Expected a disposable source library");
    seedSourceStats(db);
    if (!originalFence(db)([])) throw Error("Automatic openings are unavailable");
    const chapters: Evidence[] = [];
    const { pages, overview } = edition;
    for (const page of pages) {
      if (!page.claims.length) continue;
      const claims = page.claims.map(({ doc, id, text, section }, i) => {
        const revision = readKnowledgeSourceRevision(db, doc);
        if (!revision) throw Error("Missing source revision");
        const link =
          section && section !== page.claims[i - 1]?.section ? "## " + section + "\n\n" : undefined;
        return { id, text, ref: "source:" + doc, revision, ...(link ? { link } : {}) };
      });
      save(db, "wiki", page.id, page.title, claims, now);
    }
    const mentions = Map.groupBy(overview, (r) => r.pageId);
    for (const { pageId, reference, text } of overview) {
      const page = pages.find((p) => p.id === pageId);
      if (!page?.claims.some((c) => c.id === reference)) throw Error("Invalid overview proof");
      chapters.push({
        id:
          mentions.get(pageId)!.length === 1
            ? pageId
            : hash(JSON.stringify([pageId, reference])).slice(0, 24),
        text,
        ref: "wiki:" + pageId + "#claim:" + reference,
        revision: 1,
        ...(linked ? { link: "[" + page.title + "](wiki:" + pageId + ")\n" } : {}),
      });
    }
    if (chapters.length) save(db, "root", "overview", "Current context", chapters, now);
    for (let i = 0; i < 20; i++) {
      const batch = prepareKnowledgeCues(db);
      if (!batch.length) return source;
      publishKnowledgeCues(db, batch);
    }
    throw Error("Page queue did not drain");
  } catch (e) {
    source.close();
    throw e;
  }
}
