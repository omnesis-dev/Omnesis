// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { createGatewayDocumentPort } from "@omnesis/gateway/src/agent/ports.js";
import { recordKnowledgeDiscoveryTargets } from "@omnesis/gateway/src/brain/knowledge/work-lifecycle.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import { knowledgeClaimFingerprint } from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
} from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import { publishPage, writeSource } from "../awareness/replay.mjs";
import type {
  KnowledgeClaimState,
  SaveKnowledgeNodeInput,
} from "@omnesis/gateway/src/brain/knowledge/types.js";
import type { stories } from "./stories.mjs";

type Story = (typeof stories)[number];
type Db = ReturnType<typeof createFreshTestMemoryDatabase>;
const at = Date.UTC(2026, 2, 4, 9);
const ref = (id: string) => "wiki:" + id + "#claim:fact";

interface Fact extends KnowledgeClaimState {
  text: string;
  refs: string[];
  accepted?: string;
}

function publish(db: Db, id: string, title: string, facts: Fact[]) {
  const proposal: SaveKnowledgeNodeInput = {
    id,
    kind: "wiki",
    title,
    markdown: facts
      .map((f) => `<claim id="${f.id}" refs="${f.refs.join(" ")}">${f.text}</claim>`)
      .join("\n\n"),
    expectedRevision: 0,
    inputVersions: Object.fromEntries(
      facts
        .flatMap((f) => f.refs)
        .map((key) => [
          key,
          key.startsWith("source:") ? readKnowledgeSourceRevision(db, key.slice(7))! : 1,
        ]),
    ),
    claims: facts.map(({ text: _text, refs: _refs, accepted: _accepted, ...state }) => state),
  };
  // Only the verifier is scripted. The store still checks claim placement,
  // support, the exact witness for an alternative and every observed version.
  const contexts = knowledgeClaimContexts(proposal);
  for (const claim of parseClaimMarkup(proposal.markdown).claims) {
    const state = proposal.claims!.find((entry) => entry.id === claim.id)!;
    const witness = facts.find((fact) => fact.id === claim.id)!.accepted;
    state.verification = {
      status: "verified",
      verifier: CONTEXTUAL_VERIFIER,
      fingerprint: knowledgeClaimFingerprint(
        claim,
        proposal.inputVersions,
        state,
        contexts.get(claim.id),
      ),
      ...(witness ? { witnessRefs: [witness] } : {}),
    };
  }
  publishPage(db, proposal, at);
}

function record(db: Db, key: string, label: string, source: string, when: number) {
  return writeSource(
    db,
    {
      form: "page",
      source,
      date: new Date(when).toISOString(),
      id: key,
      title: "Workshop log " + key,
      label,
    },
    when,
  ).id;
}

export type Premise = "measurement" | "copy" | "aside" | "one" | "two" | "three";

export function build(
  story: Story,
  witness: "measurement" | "copy",
  window: "all" | "expired" | "future",
) {
  const db = createFreshTestMemoryDatabase();
  const rules = ["one", "two", "three"] as const;
  const updates = new Map<Premise, string>();
  function premise(key: Premise, text: string, correction: string) {
    const doc = record(db, key, text, "example-notes:records", at);
    publish(db, key, story.name + " · " + key, [
      {
        id: "fact",
        text,
        refs: ["source:" + doc],
        ...(key === "one" && window === "expired" ? { validUntil: Date.now() - 86_400_000 } : {}),
        ...(key === "two" && window === "future" ? { validFrom: Date.now() + 86_400_000 } : {}),
      },
    ]);
    updates.set(key, correction);
  }
  premise("measurement", story.opening, story.correction);
  premise("copy", story.second, story.correction);
  premise("aside", story.note, story.aside);
  const decisions: Fact[] = [];
  let prior = ref("measurement");
  for (const [index, step] of story.steps.entries()) {
    const key = rules[index]!;
    premise(key, step.rule, step.correction);
    const id = "plan-" + key;
    const refs = [prior, ref(key)];
    publish(db, id, story.name + " · " + key, [{ id: "fact", text: step.conclusion, refs }]);
    prior = ref(id);
    decisions.push({ id: key, text: story.name + " · " + step.conclusion, refs: [prior] });
  }
  // Two versions of the same visible page. Only the branch the verifier
  // accepted for the alternative differs.
  const either: Fact = {
    id: "entry",
    text: story.name + " · " + story.opening,
    refs: [ref("copy"), ref("measurement")],
    accepted: ref(witness),
    supportLogic: "any",
  };
  const note: Fact = {
    id: "note",
    text: story.name + " · " + story.note,
    refs: [ref("aside"), ref("measurement")],
    relations: { [ref("measurement")]: "context" },
  };
  publish(db, "overview", story.name, [either, note, ...decisions]);

  const port = createGatewayDocumentPort(db);
  function challenge(key: Premise) {
    const id = record(
      db,
      "follow-" + key,
      updates.get(key)!,
      "example-notes:changes",
      at + 3600000,
    );
    recordKnowledgeDiscoveryTargets(
      db,
      {
        sourceId: id,
        sourceRevision: readKnowledgeSourceRevision(db, id)!,
        nodeIds: [key],
        routes: [
          { nodeId: key, kind: "wiki", claimId: "fact", revision: 1, reason: "linked_evidence" },
        ],
      },
      at + 3600001,
    );
    return [id, updates.get(key)!, "Workshop log follow-" + key, "example-notes:changes"];
  }
  return { db, port, challenge };
}
