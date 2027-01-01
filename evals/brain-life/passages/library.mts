// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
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
import { registerKnowledgeEvidence } from "@omnesis/gateway/src/brain/knowledge/storage-evidence.js";
import { knowledgeClaimFingerprint } from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import { publishPage, writeSource } from "../awareness/replay.mjs";
import type { SaveKnowledgeNodeInput } from "@omnesis/gateway/src/brain/knowledge/types.js";
import type { Case, Source } from "./cases.mjs";

export const now = Date.parse("2028-05-11T17:00:00Z");
type Db = ReturnType<typeof createFreshTestMemoryDatabase>;
type Page = Case["pages"][number];

function page(db: Db, key: string, data: Page, kind: "wiki" | "root") {
  const inputVersions: SaveKnowledgeNodeInput["inputVersions"] = {};
  const originals = data.records.map(({ heading, body, proof, whole }, i) => {
    const at = now - (6 - i) * 3600000;
    const row = {
      form: "page" as const,
      id: key + "_" + i,
      source: "example-notes:folio",
      date: new Date(at).toISOString(),
      title: heading,
      label: body,
    };
    const doc = writeSource(db, row, at);
    const ref = "source:" + doc.id;
    if (whole) {
      const revision = readKnowledgeSourceRevision(db, doc.id);
      if (!revision) throw Error("Source unavailable");
      inputVersions[ref] = revision;
    } else
      for (const quote of proof) {
        const part = registerKnowledgeEvidence(
          db,
          { documentId: doc.id, contentHash: doc.hash, quote },
          now - 1000,
        );
        inputVersions[ref + "#evidence:" + part.id] = part.revision;
      }
    return {
      id: doc.id,
      update: () => {
        writeSource(db, { ...row, label: "This notice has been withdrawn." }, now, doc);
      },
    };
  });
  const markdown =
    '<claim id="summary" refs="' +
    Object.keys(inputVersions).join(" ") +
    '">' +
    data.claim +
    "</claim>";
  const input: SaveKnowledgeNodeInput = {
    id: key,
    title: data.title,
    kind,
    markdown,
    expectedRevision: 0,
    inputVersions,
  };
  const claim = parseClaimMarkup(markdown).claims[0]!;
  const context = knowledgeClaimContexts(input).get(claim.id);
  if (!context) throw Error("Missing proof context");
  // The verdict is scripted. Publication, contextual fingerprints, source
  // fences and the final qualified read are the production implementations.
  input.claims = [
    {
      id: claim.id,
      verification: {
        status: "verified",
        verifier: CONTEXTUAL_VERIFIER,
        fingerprint: knowledgeClaimFingerprint(claim, inputVersions, undefined, context),
      },
    },
  ];
  publishPage(db, input, now - 1000);
  const count = () => readQualifiedKnowledgeSupport(db, key, { now }).verifiedSupport.length;
  if (count() !== 1) throw Error("Proof was never qualified");
  return {
    ids: originals.map((r) => r.id),
    edit() {
      originals.at(-1)!.update();
      if (count()) throw Error("Proof did not go stale");
    },
  };
}

const hobby = "Most weekends I illustrate a foldout alphabet using leaf prints.";
const neutral: Source = {
  heading: "Weekend notes",
  body: hobby,
  proof: [hobby],
  omit: [],
  whole: true,
};

function seed(db: Db, pages: Page[]) {
  page(
    db,
    "about",
    { title: "Current context", claim: "I draw letters in my free time.", records: [neutral] },
    "root",
  );
  const saved = pages.map((p, i) => page(db, "folio_" + i, p, "wiki"));
  for (let pass = 0; pass < 10; pass++) {
    const cues = prepareKnowledgeCues(db);
    if (!cues.length) return { db, ids: saved.map((p) => p.ids), edit: saved[0]!.edit };
    publishKnowledgeCues(db, cues);
  }
  throw Error("Unsettled cue queue");
}

export type Store = ReturnType<typeof seed>;
export async function withLibrary<T>(pages: Page[], read: (store: Store) => Promise<T>) {
  const db = createFreshTestMemoryDatabase();
  try {
    return await read(seed(db, pages));
  } finally {
    db.close();
  }
}
