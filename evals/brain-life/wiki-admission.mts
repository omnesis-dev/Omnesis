// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { KnowledgeStorageError } from "@omnesis/gateway/src/brain/knowledge/types.js";
import { assertWikiSourceDiversity } from "@omnesis/gateway/src/brain/knowledge/wiki-publication.js";
import { database } from "./replay.mjs";
import { streamQuestions, type StreamDocument } from "./stream/index.js";
import { checkpoints } from "./synthesis/index.js";
import { accountsQuestions } from "./transfer/accounts.js";
import { editionsQuestions } from "./transfer/editions.js";
import { tripsQuestions } from "./transfer/trips.js";
import { yardQuestions } from "./transfer/yard.js";
import { verifiedHistory } from "./wiki-checkpoint.mjs";
import { snapshot, start, timelineLibrary, type Library } from "./wiki-state.mjs";
import { transferCorpus, transferDates } from "./wiki-transfer.mjs";

type Target = { id: string; asOf: string; evidence: readonly { id: string }[]; holdout?: boolean };
type Page = { title: string; firstSeen: string; firstEligible: string | null; refused: number };
type View = { at: number; claims: { admitted: boolean; sources: StreamDocument[] }[] };

// A page can point to every required document but still misstate the answer.
// Count distinct required documents per question, even if it asks for two
// passages from one source. An empty reference set earns no coverage.
function coverage(views: View[], targets: readonly Target[]) {
  const before = { documents: 0, complete: 0 };
  const after = { documents: 0, complete: 0 };
  const affected: string[] = [];
  let withTargets = 0,
    documents = 0;
  for (const t of targets) {
    const at = Date.parse(t.asOf);
    if (t.holdout || !Number.isFinite(at)) throw Error("Expected dated development references");
    const ids = new Set(t.evidence.map((e) => e.id));
    if (!ids.size) continue;
    withTargets++;
    documents += ids.size;
    const visible = new Set<string>();
    const available = new Set<string>();
    for (const c of views.findLast((v) => v.at <= at)?.claims ?? []) {
      // A withdrawal may happen after this publication and before the next.
      if (c.sources.some((d) => d.deleted && Date.parse(d.deleted) <= at)) continue;
      for (const d of c.sources)
        if (ids.has(d.id)) {
          visible.add(d.id);
          if (c.admitted) available.add(d.id);
        }
    }
    before.documents += visible.size;
    after.documents += available.size;
    if (visible.size === ids.size) before.complete++;
    if (available.size === ids.size) after.complete++;
    if (available.size < visible.size) affected.push(t.id);
  }
  return { total: targets.length, withTargets, documents, before, after, affected };
}

// Rehydrate the same unverified page projection as a dated reader, with
// actual source IDs and content hashes. Run the creation rule only until a
// title first passes. Existing pages can lose support without being recreated.
function project(
  library: Library,
  records: ReadonlyMap<string, StreamDocument>,
  active: Map<string, Page>,
  pages: Page[],
) {
  const db = database();
  try {
    const put = db.prepare("INSERT INTO documents VALUES(?,?,?,?,?,?,?)");
    for (const d of records.values())
      put.run(
        d.id,
        d.channel,
        createHash("sha256").update(d.body).digest("hex"),
        d.body,
        d.title,
        d.at,
        d.arrived ?? d.at,
      );
    const { asOf } = library;
    timelineLibrary(db, [library], records, [asOf])(Date.parse(asOf));
    const next = new Map<string, Page>();
    for (const { id, title } of db
      .prepare<[], { id: string; title: string }>(
        "SELECT id,title FROM knowledge_nodes WHERE kind='wiki' ORDER BY title",
      )
      .all()) {
      const page = active.get(title) ?? { title, firstSeen: asOf, firstEligible: null, refused: 0 };
      if (!active.has(title)) pages.push(page);
      if (!page.firstEligible) {
        try {
          assertWikiSourceDiversity(db, id);
          page.firstEligible = asOf;
        } catch (error) {
          // A traversal budget error or corrupt projection must fail the run.
          if (
            !(error instanceof KnowledgeStorageError) ||
            error.code !== "claim_invalid" ||
            !error.message.startsWith("A new wiki must synthesize")
          )
            throw error;
          page.refused++;
        }
      }
      next.set(title, page);
    }
    return next;
  } finally {
    db.close();
  }
}

type Options = {
  corpus?: ReadonlyMap<string, StreamDocument>;
  readers: readonly Target[];
  facets?: readonly Target[];
};

export function wikiAdmission(history: readonly Library[], options: Options) {
  return evaluate(history, options).report;
}

// Apply the rule at each checkpoint. A title that appears only because of a
// later source must never become a retrieval path for an earlier question.
export function admittedHistory(
  history: readonly Library[],
  corpus?: ReadonlyMap<string, StreamDocument>,
) {
  return evaluate(history, { ...(corpus ? { corpus } : {}), readers: [] }).projection;
}

function evaluate(history: readonly Library[], options: Options) {
  const projection: Library[] = [];
  let active = new Map<string, Page>();
  const pages: Page[] = [];
  const views: View[] = [];
  // The sealed writer assigns new IDs even when replacing an old assertion.
  const claimsSeen = new Set<string>();
  const claimsWithheld = new Set<string>();
  const claimsAvailable = new Set<string>();
  const cutoffs = history.map((library, i) => {
    const { asOf } = library;
    const { records } = snapshot(
      { ...start, asOf: history[i - 1]?.asOf ?? "" },
      asOf,
      options.corpus,
    );
    active = project(library, records, active, pages);
    const claims = library.claims.map((c) => {
      const page = active.get(c.page);
      if (!page) throw Error("Missing projected title");
      claimsSeen.add(c.id);
      (page.firstEligible ? claimsAvailable : claimsWithheld).add(c.id);
      return { admitted: !!page.firstEligible, sources: c.sources.map((id) => records.get(id)!) };
    });
    projection.push({ ...library, claims: library.claims.filter((_, i) => claims[i]!.admitted) });
    views.push({ at: Date.parse(asOf), claims });
    return {
      asOf,
      pages: active.size,
      withheldPages: [...active.values()].filter((p) => !p.firstEligible).length,
      claims: claims.length,
      withheldClaims: claims.filter((c) => !c.admitted).length,
    };
  });
  const report = {
    format: 1,
    historyHash: createHash("sha256").update(JSON.stringify(history)).digest("hex"),
    method:
      "Creation diversity only. Each continuous run of an exact title is one page. Counts across cutoffs repeat surviving claims. Compare cited required documents before and after withholding ineligible pages. Source availability alone does not establish that an answer is correct.",
    summary: {
      immediate: pages.filter((p) => p.firstSeen === p.firstEligible).length,
      delayed: pages.filter((p) => p.firstEligible && p.refused).length,
      never: pages.filter((p) => !p.firstEligible).length,
      claims: cutoffs.reduce((n, c) => n + c.claims, 0),
      withheldClaims: cutoffs.reduce((n, c) => n + c.withheldClaims, 0),
    },
    distinctClaims: {
      total: claimsSeen.size,
      everWithheld: claimsWithheld.size,
      neverAvailable: claimsSeen.size - claimsAvailable.size,
    },
    cutoffs,
    pages,
    readers: coverage(views, options.readers),
    ...(options.facets ? { facets: coverage(views, options.facets) } : {}),
  };
  return { report, projection };
}

if (import.meta.main) {
  const [root, split, ...extra] = process.argv.slice(2);
  if (!root || extra.length || (split !== "stream-dev" && split !== "stream-transfer-dev"))
    throw Error("Pass an absolute writer path and stream-dev or stream-transfer-dev");
  const report =
    split === "stream-dev"
      ? wikiAdmission(verifiedHistory(root), {
          readers: streamQuestions.filter((q) => !q.holdout),
          facets: checkpoints.flatMap((c) =>
            c.facets.map((f) => ({ id: c.id + "/" + f.id, asOf: c.asOf, evidence: f.evidence })),
          ),
        })
      : wikiAdmission(verifiedHistory(root, transferDates.length, "transfer"), {
          corpus: transferCorpus,
          readers: [
            ...tripsQuestions,
            ...editionsQuestions,
            ...yardQuestions,
            ...accountsQuestions,
          ],
        });
  process.stdout.write(JSON.stringify({ split, ...report }, null, 2) + "\n");
}
