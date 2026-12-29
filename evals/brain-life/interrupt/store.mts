// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { z } from "zod";
import { ProviderId, SourceId } from "@omnesis/types";
import { upsertDocuments } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
} from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { buildKnowledgeDocumentInput } from "@omnesis/gateway/src/brain/knowledge/mirror.js";
import {
  readQualifiedKnowledgeSupport,
  readFocusedKnowledgeSupport,
} from "@omnesis/gateway/src/brain/knowledge/qualified-support.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import { saveKnowledgeNode } from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { registerKnowledgeEvidence } from "@omnesis/gateway/src/brain/knowledge/storage-evidence.js";
import { knowledgeClaimFingerprint } from "@omnesis/gateway/src/brain/knowledge/storage-validation.js";
import type Database from "better-sqlite3";
import type { Situation, Note } from "./cases.mjs";

type Db = Database.Database;
export const day = 86400000;
export const arrival = Date.parse("2026-02-07T12:00:00Z");
export const history = SourceId("paperdesk:letters");
export const inbox = SourceId("paperdesk:dispatch");
export const ambientSource = SourceId("paperdesk:notebook");
const support = z.object({ statement: z.string() });
const assertion = z.object({ claim: z.string() });
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export function put(
  db: Db,
  sourceId: SourceId,
  externalId: string,
  [title, content]: Note,
  created: number,
  updated = created,
) {
  const contentHash = hash(content);
  upsertDocuments(db, [
    {
      sourceId,
      providerId: ProviderId("paperdesk"),
      externalId,
      title,
      content,
      contentHash,
      sourceCreatedAt: new Date(created).toISOString(),
      sourceUpdatedAt: new Date(updated).toISOString(),
      metadata: { tags: [] },
    },
  ]);
  const row = db
    .prepare<[string, string], { id: string; content_hash: string }>(
      "SELECT id, content_hash FROM documents WHERE source_id=? AND external_id=?",
    )
    .get(sourceId, externalId);
  if (!row || row.content_hash !== contentHash) throw new Error("Missing arrival");
  const revision = readKnowledgeSourceRevision(db, row.id);
  if (!revision) throw new Error("Missing source revision");
  return { id: row.id, revision, contentHash };
}

type Fact = { nodeId: string; claimId: string; documentId: string; quote: string };
export type Library = Fact[];

export function addLibrary(db: Db, input: Situation): Library {
  const published = arrival - 3 * day;
  const facts: Library = [];
  for (const [title, ...claims] of input.pages) {
    const id = "p" + hash(title).slice(0, 16);
    const original = (body: string) => put(db, history, hash(body), [title, body], published - day);
    const bundle = input.shared ? original(claims.join("\n")) : undefined;
    const inputVersions: Record<string, string> = {};
    const lines = claims.map((quote) => {
      const claimId = "c" + hash(quote).slice(0, 16);
      const doc = bundle ?? original(quote);
      facts.push({ nodeId: id, claimId, documentId: doc.id, quote });
      let ref = "source:" + doc.id;
      if (bundle) {
        const evidence = registerKnowledgeEvidence(
          db,
          { documentId: doc.id, contentHash: doc.contentHash, quote },
          published,
        );
        ref += "#evidence:" + evidence.id;
      }
      inputVersions[ref] = doc.revision;
      return `<claim id="${claimId}" refs="${ref}">${quote}</claim>`;
    });
    const page = {
      id,
      kind: "wiki" as const,
      title,
      markdown: lines.join("\n\n"),
      expectedRevision: 0,
      inputVersions,
    };
    // Only the pre-existing verdict is scripted. Every source contains
    // its exact assertion. The real writer checks context and input versions.
    const parsed = parseClaimMarkup(page.markdown);
    const contexts = knowledgeClaimContexts(page, parsed);
    const { node } = saveKnowledgeNode(
      db,
      {
        ...page,
        claims: parsed.claims.map((claim) => ({
          id: claim.id,
          verification: {
            status: "verified",
            verifier: CONTEXTUAL_VERIFIER,
            fingerprint: knowledgeClaimFingerprint(
              claim,
              inputVersions,
              undefined,
              contexts.get(claim.id),
            ),
            witnessRefs: claim.refs.map((r) => r.raw),
          },
        })),
      },
      published,
    );
    upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  }
  if (publishKnowledgeCues(db, prepareKnowledgeCues(db)) !== input.pages.length)
    throw new Error("Incomplete cue index");
  return facts;
}

export function deliver(db: Db, input: Situation, facts: Library) {
  const created = input.older ? arrival - 35 * day : arrival;
  const primary = put(db, inbox, "letter", input.note, created);
  if (input.link) {
    const [relation, ordinal] = input.link;
    const parent = facts[ordinal]!.documentId;
    db.prepare(
      `INSERT INTO document_links
      (source_doc_id,link_type,raw_target,normalized_target,target_doc_id,created_at)
      VALUES(?,?,?,?,?,?)`,
    ).run(primary.id, relation, parent, parent, parent, new Date(created).toISOString());
  }
  return { ...primary, created };
}

export const ref = ({ nodeId, claimId }: Pick<Fact, "nodeId" | "claimId">) =>
  `wiki:${nodeId}#claim:${claimId}`;

// A bulk read can hide collateral loss. Ask for each individual authority
// as well, including siblings of every apparently challenged statement.
export function authorities(db: Db, facts: Library, now: number) {
  const pages = new Set(facts.map((fact) => fact.nodeId));
  const visible = new Map<string, string>();
  for (const page of pages) {
    const view = readQualifiedKnowledgeSupport(db, page, { now });
    if (view.truncated) throw new Error("Truncated trial page");
    for (const item of view.verifiedSupport) {
      const original = facts.find((fact) => ref(fact) === item.ref && fact.nodeId === page);
      const { statement } = support.parse(JSON.parse(item.text));
      if (
        !original ||
        visible.has(item.ref) ||
        assertion.parse(JSON.parse(statement)).claim !== original.quote
      )
        throw new Error("Unknown or changed assertion");
      visible.set(item.ref, item.text);
    }
  }
  const focused = facts.map((fact) => {
    const key = ref(fact);
    const one = readFocusedKnowledgeSupport(db, fact.nodeId, [key], now);
    const proof = one.authorities?.get(key);
    if (
      one.truncated ||
      !!proof !== visible.has(key) ||
      one.verifiedSupport.length !== Number(!!proof) ||
      one.verifiedSupport[0]?.text !== visible.get(key)
    )
      throw new Error("Qualified readers disagree");
    return proof;
  });
  return {
    focused,
    withheld: focused.flatMap((proof, i) => (proof ? [] : [i])),
  };
}
