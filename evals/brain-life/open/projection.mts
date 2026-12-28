// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { knowledgeClaimContexts } from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import { scopedClaimWindow } from "@omnesis/gateway/src/brain/knowledge/evidence-chronology.js";
import { parseClaimReference } from "@omnesis/gateway/src/brain/knowledge/references.js";
import { checkedEpisodes, type Episode } from "./records.mjs";
import type { Snapshot } from "./snapshot.mjs";

const id = z.string().trim().min(1).max(256);
const reference = z.strictObject({
  id,
  facet: z.enum(["state", "open", "resolved", "uncertain", "distinction"]),
  expected: z.string().trim().min(1),
  reject: z.string().trim().min(1),
  keys: z.array(id).min(1),
  object: z.enum(["wiki", "loop", "either"]),
});
type Original = Episode["upsert"][number] & {
  created: string;
  firstSeen: string;
  received: string;
};
type Source = Original & { role: "supports" | "context" | "contradicts"; excerpt?: string };
type Claim = Snapshot["pages"][number]["claims"][number];
type Bounds = Pick<
  Claim,
  "attribution" | "modality" | "epistemicStatus" | "validFrom" | "validUntil"
>;
export type Passage = {
  text: string;
  title: string;
  kind: "wiki" | "loop";
  group: string;
  current: boolean;
  sources: Source[];
  assertable: boolean;
  scope?: ReturnType<typeof scope> & {
    sectionPaths: string[][];
    enclosing: Array<{ text: string } & ReturnType<typeof scope>>;
    window: string;
  };
  task?: {
    state: string;
    actors: unknown;
    involved: unknown;
    blockedBy: unknown;
    history: { at: string; note: string }[];
  };
};

function scope(c: Partial<Bounds>) {
  return {
    attribution: c.attribution ?? null,
    modality: c.modality ?? "observation",
    epistemicStatus: c.epistemicStatus ?? "asserted",
    validFrom: c.validFrom == null ? null : new Date(c.validFrom).toISOString(),
    validUntil: c.validUntil == null ? null : new Date(c.validUntil).toISOString(),
  };
}

export function checkpoints(raw: readonly Episode[], keys: unknown) {
  const episodes = checkedEpisodes(raw);
  const answers = z.array(z.array(reference).min(1)).length(episodes.length).parse(keys);
  const originals = new Map<string, Original>();
  return episodes.map((episode, i) => {
    for (const key of episode.remove ?? []) originals.delete(key);
    for (const record of episode.upsert) {
      const prev = originals.get(record.id);
      originals.set(record.id, {
        ...record,
        created: prev?.created ?? record.at,
        firstSeen: prev?.firstSeen ?? episode.receivedAt ?? episode.at,
        received: episode.receivedAt ?? episode.at,
      });
    }
    const facts = answers[i]!;
    if (
      new Set(facts.map((f) => f.id)).size !== facts.length ||
      facts.some(
        (f) =>
          f.expected === f.reject ||
          new Set(f.keys).size !== f.keys.length ||
          f.keys.some((k) => !originals.has(k)),
      )
    )
      throw Error("Invalid or unavailable checkpoint evidence");
    return { at: episode.at, facts, originals: new Map(originals) };
  });
}
export type Checkpoint = ReturnType<typeof checkpoints>[number];
type Page = Snapshot["pages"][number];

function structured(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : null;
}

export function activePages(step: Snapshot) {
  return step.pages.filter((page) => page.canonicalFields.withdrawn !== true);
}
export function activeTasks(step: Snapshot) {
  return step.loops.filter((task) => !task.ignored && task.state !== "dismissed");
}

// Review the statement in its section and enclosing conditions. Never turn
// a heading, another claim or a superseded revision into its evidence.
export function passages(step: Snapshot, cut: Checkpoint) {
  if (step.at !== cut.at) throw Error("Mismatched cutoff");
  const docs = new Map(step.documents.filter((d) => !d.removed).map((d) => [d.id, d]));
  if (
    docs.size !== cut.originals.size ||
    new Set([...docs.values()].map((d) => d.key)).size !== docs.size ||
    [...docs.values()].some((d) => !cut.originals.has(d.key))
  )
    throw Error("Incorrect active inventory");
  function direct(page: Page, filter: (dep: Page["dependencies"][number]) => boolean) {
    const sources: Source[] = [];
    for (const dep of page.dependencies) {
      if (
        dep.nodeId !== page.id ||
        dep.targetKind !== "source" ||
        dep.relation === "depends_on" ||
        !filter(dep)
      )
        continue;
      const d = docs.get(dep.targetId);
      if (!d?.version || d.version !== dep.inputVersion) continue;
      const ref = parseClaimReference(dep.ref);
      if (ref.kind !== "source" || ref.id !== d.id) continue;
      const original = cut.originals.get(d.key)!;
      let excerpt: string | undefined;
      if (ref.selector) {
        const matched = step.excerpts.find(
          (e) => e.id === ref.selector!.id && e.documentId === d.id,
        );
        if (!matched) continue;
        excerpt = matched.quote;
      }
      sources.push({ ...original, role: dep.relation, ...(excerpt ? { excerpt } : {}) });
    }
    return sources;
  }
  const items: Passage[] = [];
  for (const [i, page] of activePages(step).entries()) {
    const byId = new Map(page.claims.map((c) => [c.id, c]));
    const contexts = knowledgeClaimContexts({
      ...page,
      claims: page.claims.map(
        ({ id, supportLogic, modality, epistemicStatus, attribution, validFrom, validUntil }) => ({
          id,
          supportLogic,
          modality,
          epistemicStatus,
          attribution,
          validFrom,
          validUntil,
        }),
      ),
    });
    for (const c of page.claims) {
      const place = contexts.get(c.id);
      if (!place) throw Error("Unmapped wiki statement");
      const window = scopedClaimWindow(c, Date.parse(cut.at), byId);
      const hierarchy = [c, ...place.enclosingSemantics.map((p) => byId.get(p.id))];
      const sources = direct(page, (dep) => dep.claimId === c.id && c.refs.includes(dep.ref));
      const assertable = hierarchy.every(
        (p) =>
          p &&
          p.modality !== "question" &&
          p.epistemicStatus === "asserted" &&
          !page.dependencies.some((d) => d.claimId === p.id && d.relation === "contradicts"),
      );
      items.push({
        kind: "wiki",
        group: "W" + (i + 1),
        title: page.title,
        text: c.text,
        scope: {
          ...scope(c),
          window,
          sectionPaths: place.sectionPaths,
          enclosing: place.enclosingClaims.map((text, j) => ({
            text,
            ...scope(place.enclosingSemantics[j]!),
          })),
        },
        current:
          page.validity === "current" &&
          hierarchy.every(
            (p) =>
              p &&
              p.nodeId === page.id &&
              p.verification !== "stale" &&
              p.verification !== "rejected",
          ) &&
          (window === "active" || window === "undated"),
        assertable,
        sources,
      });
    }
  }
  for (const [i, loop] of activeTasks(step).entries()) {
    const state = String(loop.state);
    const owner = step.otherNodes.find((n) => n.kind === "loop" && n.ownerId === loop.id);
    const links = new Set(
      step.loopEvidence.filter((l) => l.loop_id === loop.id).map((l) => l.doc_id),
    );
    const sources = owner ? direct(owner, (dep) => links.has(dep.targetId)) : [];
    const history = step.loopHistory
      .filter((r) => r.loop_id === loop.id)
      .sort((a, b) => Number(a.seq) - Number(b.seq))
      .map((r) => ({ at: new Date(Number(r.at)).toISOString(), note: String(r.note) }));
    items.push({
      kind: "loop",
      group: "L" + (i + 1),
      title: String(loop.title),
      text: [state, loop.description, loop.deadline_json, loop.completion_note]
        .filter(Boolean)
        .join(" · "),
      task: {
        state,
        actors: structured(loop.actors_json),
        involved: structured(loop.involved_json),
        blockedBy: structured(loop.blocked_by_json),
        history,
      },
      current:
        owner?.validity === "current" &&
        owner.claims.every((c) => c.verification !== "stale" && c.verification !== "rejected"),
      assertable: !sources.some((s) => s.role === "contradicts"),
      sources,
    });
  }
  return items;
}
