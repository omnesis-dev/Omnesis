// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFreshTestDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { upsertWithCursor } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { buildKnowledgeDocumentInput } from "@omnesis/gateway/src/brain/knowledge/mirror.js";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
} from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import { KNOWLEDGE_SOURCE_ID } from "@omnesis/gateway/src/brain/knowledge/source-meta.js";
import {
  getKnowledgeNode,
  saveKnowledgeNode,
  knowledgeClaimFingerprint,
} from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { readQualifiedKnowledgeSupport } from "@omnesis/gateway/src/brain/knowledge/qualified-support.js";
import { dialogueRoster, type Projection } from "../dialogue-documents.mjs";
import { writeSource } from "./replay.mjs";
import { arrivalNow, at, history, overview as originalOverview } from "./arrival-story.mjs";
import { freshHistory, freshOverview, freshSnapshots } from "./arrival-fresh.mjs";
import type Database from "better-sqlite3";
import type { SaveKnowledgeNodeInput } from "@omnesis/gateway/src/brain/knowledge/types.js";

type Db = Database.Database;
function save(db: Db, input: SaveKnowledgeNodeInput) {
  const contexts = knowledgeClaimContexts(input);
  input.claims = parseClaimMarkup(input.markdown).claims.map((claim) => ({
    id: claim.id,
    verification: {
      status: "verified",
      verifier: CONTEXTUAL_VERIFIER,
      fingerprint: knowledgeClaimFingerprint(
        claim,
        input.inputVersions,
        undefined,
        contexts.get(claim.id),
      ),
    },
  }));
  const { node } = saveKnowledgeNode(db, input, arrivalNow - 60_000);
  const projection = buildKnowledgeDocumentInput(node);
  upsertWithCursor(db, {
    providerId: projection.providerId,
    sourceId: projection.sourceId,
    documents: [projection],
    cursor: { complete: true },
    hasMore: false,
  });
}

// Only the verifier is scripted. Both the stored claim fingerprint and the
// projected body are produced by production code. Each page cites separate
// standing and operational originals. No launch receives a prior chat.
function populate(
  db: Db,
  { events, pages }: ReturnType<typeof history>,
  overview: readonly string[],
) {
  for (const event of events) writeSource(db, event, arrivalNow - 300_000);
  const delayed: SaveKnowledgeNodeInput[] = [];
  const guides = new Map<string, string>();
  const versions: SaveKnowledgeNodeInput["inputVersions"] = {};
  for (const page of pages) {
    const inputs: SaveKnowledgeNodeInput["inputVersions"] = {};
    const claim = (name: string, external: string, title: string, text: string, day: number) => {
      const source = writeSource(
        db,
        {
          form: "page",
          source: "example-notes:cooperative",
          id: external,
          date: at("13:15", day),
          title,
          label: text,
        },
        Date.parse(at("13:30", day)),
      );
      const ref = "source:" + source.id;
      const revision = readKnowledgeSourceRevision(db, source.id);
      if (!revision) throw Error("Missing dispatch");
      inputs[ref] = revision;
      return '<claim id="' + name + '" refs="' + ref + '">' + text + "</claim>";
    };
    const guide = claim("route", "g" + page.id, "Working agreement — " + page.title, page.guide, 4);
    const detail = claim("detail", page.dispatch, "Crew desk — " + page.title, page.statement, 17);
    delayed.push({
      id: page.id,
      title: page.title,
      kind: "wiki",
      markdown: guide + "\n\n" + detail,
      inputVersions: inputs,
      expectedRevision: 0,
    });
    guides.set(page.id, page.guide);
  }
  // Source the standing narrative as well as its page pointers.
  // Keep the same non-question-specific biography in every world.
  const paragraphs = overview
    .join("\n\n")
    .split(/(\[\[w\d+\]\])/)
    .map((p) => p.trim())
    .filter(Boolean);
  const biography = writeSource(
    db,
    {
      form: "page",
      source: "example-notes:cooperative",
      id: "survey",
      date: at("10:00", 3),
      title: "Programme handbook",
      label: paragraphs.filter((p) => !p.startsWith("[[")).join("\n\n"),
    },
    Date.parse(at("10:15", 3)),
  );
  // Cut the control before writing any derived view. This preserves every
  // original, including its physical ID, appointment and initialized index.
  const originals = {
    image: db.serialize(),
    rows: inventory(db, true).rows,
    blank: captureOwnerOrientation(db, request("")),
  };
  if (originals.blank.overview || !originals.blank.text) throw Error("Unexpected raw control");
  for (const page of delayed) save(db, page);
  const original = "source:" + biography.id;
  const version = readKnowledgeSourceRevision(db, biography.id);
  if (!version) throw Error("Missing handbook");
  versions[original] = version;
  const markdown = paragraphs
    .map((line, i) => {
      const node = /^\[\[(w\d+)\]\]$/.exec(line)?.[1];
      if (!node) return '<claim id="s' + i + '" refs="' + original + '">' + line + "</claim>";
      const ref = "wiki:" + node + "#claim:route";
      if (!guides.has(node)) throw Error("Missing overview link");
      versions[ref] = 1;
      return '<claim id="' + node + '" refs="' + ref + '">' + guides.get(node) + "</claim>";
    })
    .join("\n\n");
  if (markdown.length < 7200 || markdown.length > 8000)
    throw Error("Expected a full life overview");
  save(db, {
    id: "orientation",
    kind: "root",
    title: "Current context",
    markdown,
    inputVersions: versions,
    expectedRevision: 0,
  });
  for (let batch = 0; batch < 40; batch++) {
    const updates = prepareKnowledgeCues(db);
    if (!updates.length) return originals;
    publishKnowledgeCues(db, updates);
  }
  throw Error("Unsettled cue queue");
}

export const request = (query: string) => ({
  now: arrivalNow,
  timeZone: "UTC",
  tasks: false,
  excludedSources: [],
  rootMaxChars: 8000,
  query,
});

type DocumentRow = {
  id: string;
  sourceId: string;
  external: string;
  content: string;
  title: string;
};
export type LibraryEntry = {
  id: string;
  key: string;
  body: string;
  qualified: Record<string, string>;
};
export function inventory(db: Db, originalsOnly = false) {
  const rows = db
    .prepare<[], DocumentRow>(
      "SELECT id, source_id sourceId, external_id external, content, title FROM documents ORDER BY id",
    )
    .all();
  const originals = new Map<string, { id: string; content: string; sourceId: string }>();
  const views = new Map<string, Projection>();
  const library: LibraryEntry[] = [];
  for (const { id, sourceId, external, content, title } of rows) {
    const qualified: Record<string, string> = {};
    if (sourceId === KNOWLEDGE_SOURCE_ID) {
      const node = getKnowledgeNode(db, external);
      if (
        !node ||
        node.validity !== "current" ||
        node.title !== title ||
        content !== buildKnowledgeDocumentInput(node).content
      )
        throw Error("Unexpected mirror");
      views.set(id, {
        nodeId: external,
        kind: node.kind,
        revision: node.revision,
        sourceId,
        content,
      });
      if (node.kind === "wiki") {
        for (const entry of readQualifiedKnowledgeSupport(db, external, { now: arrivalNow })
          .verifiedSupport)
          qualified[entry.ref] = entry.text;
        if (Object.keys(qualified).length !== 2) throw Error("Unqualified fixture page");
      }
    } else originals.set(id, { id: external, sourceId, content });
    library.push({ id, key: external, body: content, qualified });
  }
  // Both lives have the same number of originals and maintained pages.
  const { events, pages } = history("s1a");
  if (
    views.size !== (originalsOnly ? 0 : pages.length + 1) ||
    originals.size !== 1 + events.length + 2 * pages.length ||
    new Set(library.map((l) => l.key)).size !== rows.length
  )
    throw Error("Unexpected arrival inventory");
  return { rows, library, documents: dialogueRoster(originals, views) };
}

/** Capture all uncued reads before loading the question module. Keep the
 * original generated IDs in a sealed, disposable image shared by the arms. */
export function fixture(id: string) {
  const dir = mkdtempSync(join(tmpdir(), "arrival-library-"));
  try {
    const db = createFreshTestDatabase(join(dir, "image.db"));
    try {
      const fresh = freshSnapshots.includes(id);
      const overview = fresh ? freshOverview : originalOverview;
      const story = (fresh ? freshHistory : history)(id);
      const originals = populate(db, story, overview);
      const { rows } = inventory(db);
      const blank = captureOwnerOrientation(db, request(""));
      if (
        !blank.overview.includes(overview.at(-1)!) ||
        !blank.overview.includes("wiki:" + story.pages.at(-1)!.id) ||
        !blank.overview.includes("wiki:" + story.pages[0]!.id) ||
        blank.text === blank.overview
      )
        throw Error("Incomplete arrival orientation");
      if (
        JSON.stringify(rows.filter((r) => r.sourceId !== KNOWLEDGE_SOURCE_ID)) !==
        JSON.stringify(originals.rows)
      )
        throw Error("Derived views changed the control sources");
      return { image: db.serialize(), rows, blank, originals };
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
