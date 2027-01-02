// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import {
  fitCandidateDecisions,
  fitKnowledgeFrontierItem,
  guideFrontier,
  knowledgeFrontierPreflight,
  wikiInputReview,
  withWikiInputReview,
} from "./engine-frontier.js";
import { ROOT_NAVIGATION_RECOVERY_TASK } from "./navigation-recovery.js";

it("keeps previous citations that return as leads or use a different version or selector", () => {
  const item = {
    id: "ceramics",
    depth: 1,
    pendingClaimIds: ["opening"],
    inputFingerprint: "current",
    inputVersions: {},
    reconciliation: [{ sourceId: "route", claimId: "opening", reason: "review" }],
  };
  const source = (id: string) => ({
    nodeId: item.id,
    claimId: "opening",
    ref: "source:" + id,
    targetKind: "source" as const,
    targetId: id,
    relation: "supports" as const,
    inputVersion: "v1",
  });
  const unchanged = Array.from({ length: 32 }, (_, i) => source("glaze-" + i));
  const folded = Object.fromEntries(unchanged.map((dep) => [dep.ref, "v1"]));
  const remaining = {
    "node:ceramics": 7,
    "source:reply": "v1",
    "source:route": "v1",
    "source:changed": "v2",
    "source:arrival": "v1",
    "source:origin#evidence:part": "v1",
    "wiki:hours": 4,
  };
  const dependencies = [
    ...unchanged,
    source("route"),
    source("arrival"),
    source("changed"),
    { ...source("changed"), claimId: "later", inputVersion: "v2" },
    { ...source("origin"), ref: "source:origin#evidence:part" },
    { ...source("hours"), targetKind: "node" as const, ref: "wiki:hours", inputVersion: 4 },
  ];
  const versions = { ...folded, ...remaining };
  for (const deps of [dependencies, [...dependencies].reverse()]) {
    expect(wikiInputReview(item, versions, deps, ["arrival"])).toEqual({
      unchangedSources: 32,
      remaining,
    });
    expect(wikiInputReview(item, versions, deps, ["arrival", "glaze-0"])).toBeUndefined();
    expect(
      wikiInputReview(item, { ...versions, "source:reply": "missing" }, deps, ["arrival"]),
    ).toBeUndefined();
  }
});

it("adds the entire wiki input directory only within the final delivery budget", () => {
  const item = {
    id: "editions",
    inputFingerprint: "current",
    depth: 0,
    pendingClaimIds: ["print"],
    inputVersions: {},
    inputVersionsOmitted: true,
    fetchRequired: {
      id: "editions",
      kind: "wiki",
      revision: 1,
      title: "Editions",
      instruction: "Read",
    },
  };
  const packet = { batchId: "b", done: false, items: [item], nextAction: "Read the current wiki" };
  const read = () => ({
    unchangedSources: 34,
    remaining: { "node:editions": 1, "source:reply": "v1" },
  });
  const data = { ...packet, items: [{ ...item, inputReview: read() }] };
  const limit = JSON.stringify({
    kind: "structured",
    resultType: "knowledge_next_frontier",
    data,
  }).length;
  expect(withWikiInputReview(packet, limit, read)).toEqual(data);
  expect(
    withWikiInputReview(packet, limit - 100, () => {
      throw new Error("No space");
    }),
  ).toBe(packet);
  expect(withWikiInputReview(packet, limit - 1, read)).toBe(packet);
  expect(withWikiInputReview(packet, limit, () => undefined)).toBe(packet);
  expect(item).not.toHaveProperty("inputReview");
  for (const items of [
    [],
    [item, item],
    [{ ...item, inputVersionsOmitted: false }],
    [{ ...item, fetchRequired: { ...item.fetchRequired, kind: "root" } }],
  ]) {
    const skip = { ...packet, items };
    expect(
      withWikiInputReview(skip, limit, () => {
        throw new Error("Unexpected read");
      }),
    ).toBe(skip);
  }
});

it("keeps action hints within spare space and out of handoff and completed frontiers", () => {
  const packet = {
    batchId: "b",
    done: false,
    items: [
      {
        id: "source:private",
        inputFingerprint: "sensitive",
        inputVersions: {},
        depth: 0,
        pendingClaimIds: [],
      },
    ],
  };
  const full = guideFrontier(packet, 8192);
  expect(full.nextAction).toContain("knowledge_discovery_complete");
  expect(full.nextAction).toMatch(/knowledge_discovery_complete.*targets.*offer/i);
  expect(full.nextAction).not.toMatch(/private|sensitive|open_loop/);
  expect(full.nextAction).toContain("knowledge_propose_page");
  expect(full.nextAction).toContain("knowledge_save");
  const withTasks = guideFrontier(packet, 8192, true);
  expect(withTasks.nextAction).toContain("open_loop_create");
  expect(withTasks.nextAction).toContain("empty search");
  expect(withTasks.nextAction!.indexOf("open_loop_create")).toBeLessThan(
    withTasks.nextAction!.indexOf("knowledge_discovery_complete"),
  );
  expect(
    guideFrontier(
      {
        ...packet,
        organization: {
          id: "org",
          inputFingerprint: "v",
          sourceIds: ["private"],
          readyToComplete: false,
        },
      },
      8192,
      true,
    ).nextAction,
  ).not.toContain("open_loop_create");
  expect(full.items).toBe(packet.items);
  const limit = JSON.stringify({
    kind: "structured",
    resultType: "knowledge_next_frontier",
    data: full,
  }).length;
  expect(guideFrontier(packet, limit)).toEqual(full);
  expect(guideFrontier(packet, limit - 1)).toBe(packet);
  for (const special of [
    { done: true },
    { heldUntil: 123 },
    { interrupted: true },
    { items: [], continuation: true },
  ]) {
    const value = { ...packet, ...special };
    expect(guideFrontier(value, 8192)).toBe(value);
  }
});
it("points at the current obligation before the joint decision", () => {
  const empty = {
    batchId: "b",
    done: false,
    items: [],
    organization: {
      id: "org",
      inputFingerprint: "fingerprint",
      sourceIds: ["d"],
      readyToComplete: true,
    },
  };
  expect(guideFrontier(empty, 4096).nextAction).toContain("knowledge_organization_complete");
  expect(
    guideFrontier({ ...empty, candidateDecisions: [{ id: "c", revision: 1 }] }, 4096).nextAction,
  ).toContain("knowledge_candidates");
});
it("fits candidate obligations into the complete frontier budget without discarding durable input", () => {
  const decisions = Array.from({ length: 20 }, (_, i) => ({
    id: `${i}`.padEnd(256, "x"),
    revision: 123,
  }));
  const input = {
    batchId: "batch",
    done: false,
    items: [],
    candidateDecisions: decisions,
    organization: {
      id: "cohort",
      inputFingerprint: "fingerprint",
      sourceIds: ["source"],
      readyToComplete: true,
    },
  };
  const fitted = fitCandidateDecisions(input, 4096);
  expect(
    JSON.stringify({ kind: "structured", resultType: "knowledge_next_frontier", data: fitted })
      .length,
  ).toBeLessThanOrEqual(4096);
  expect(fitted.candidateDecisions!.length).toBeGreaterThan(0);
  expect(fitted.candidateDecisions!.length).toBeLessThan(20);
  expect(fitted.candidateDecisions).toEqual(decisions.slice(0, fitted.candidateDecisions!.length));
  expect(input.candidateDecisions).toHaveLength(20);
  expect(knowledgeFrontierPreflight({ ...fitted, organization: undefined })).toBe("continue");
});

it("keeps complete recovery pointers within a compact frontier budget", () => {
  const candidates = Array.from({ length: 32 }, (_, i) => ({
    id: `wiki_${i}`.padEnd(256, "x"),
    title: "\u0001".repeat(200),
    revision: 9,
  }));
  const item = {
    id: "root_overview",
    inputFingerprint: "fingerprint",
    inputVersions: { large: "x".repeat(6000) },
    pendingClaimIds: ["scope"],
    depth: 0,
    maintenanceGoal: "root_orientation" as const,
    maintenanceTask: ROOT_NAVIGATION_RECOVERY_TASK,
    recoverableNavigation: { candidates, incomplete: false },
  };
  const result = fitKnowledgeFrontierItem(item, 3500, true)!;
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(3500);
  expect(result.fetchRequired).toBeDefined();
  expect(result.recoverableNavigation?.incomplete).toBe(true);
  expect(result.recoverableNavigation!.candidates.length).toBeGreaterThan(0);
  expect(result.recoverableNavigation!.candidates.length).toBeLessThan(candidates.length);
  expect(result.recoverableNavigation!.candidates).toEqual(
    candidates.slice(0, result.recoverableNavigation!.candidates.length),
  );
  expect(item.recoverableNavigation.candidates).toHaveLength(32);
});

it("retains advisory leads while compacting a long source and can drop them under a hard cap", () => {
  const item = {
    id: "source:letter",
    inputVersions: { "source:letter": "v1" },
    inputFingerprint: "fp",
    depth: 0,
    pendingClaimIds: [],
    possibleReplies: [{ nodeId: "orchard", claimId: "arrival" }],
    source: {
      id: "letter",
      title: "Orchard delivery",
      contentHash: "v1",
      sourceRevision: "v1",
      sourceCreatedAt: null,
      sourceUpdatedAt: null,
      content: "b".repeat(10000),
    },
  };
  const compact = fitKnowledgeFrontierItem(item, 3000, true)!;
  expect(compact.source?.contentTruncated).toBe(true);
  expect(compact.possibleReplies).toEqual(item.possibleReplies);
  expect(compact.fetchRequired?.id).toBe("letter");
  const smaller = fitKnowledgeFrontierItem(item, JSON.stringify(compact).length - 1, true)!;
  expect(smaller.fetchRequired?.id).toBe("letter");
  expect(smaller.possibleReplies).toBeUndefined();
  expect(item.possibleReplies).toHaveLength(1);
});

it("prioritizes matching pending claims without adding claims or multiplying ids", () => {
  const hint = (claimId: string, sourceId: string) => ({
    claimId,
    sourceId,
    reason: "subject_update",
  });
  const item = {
    id: "station",
    depth: 1,
    inputFingerprint: "fp",
    inputVersions: {},
    pendingClaimIds: ["a", "b", "c", "y", "z"],
    reconciliation: [
      hint("z", "alert"),
      hint("z", "second"),
      hint("y", "alert"),
      hint("settled", "hidden"),
    ],
  };
  const full = fitKnowledgeFrontierItem(item, 4096, true)!;
  expect(full.pendingClaimIds).toEqual(["z", "y", "a", "b", "c"]);
  expect(full.reconciliation).toEqual([
    hint("z", "alert"),
    hint("y", "alert"),
    hint("z", "second"),
  ]);
  expect(item.pendingClaimIds).toEqual(["a", "b", "c", "y", "z"]);
  expect(item.reconciliation).toHaveLength(4);
});

it("keeps one lead per claim before extra evidence and never lists hints outside the visible prefix", () => {
  const ids = Array.from({ length: 1024 }, (_, n) => String(n).padStart(4, "0").padEnd(110, "x"));
  const hints = [1023, 1023, 1022, 1021].map((n, i) => ({
    claimId: ids[n]!,
    sourceId: "record-" + i,
    reason: "open_question",
  }));
  const item = {
    id: "long",
    depth: 1,
    inputFingerprint: "fp",
    inputVersions: { large: "x".repeat(8000) },
    pendingClaimIds: ids,
    reconciliation: hints,
    fetchRequired: {
      id: "long",
      kind: "wiki",
      title: "Storage",
      revision: 7,
      instruction: "Read the page.",
    },
  };
  const compact = fitKnowledgeFrontierItem(item, 4096, true)!;
  expect(compact.fetchRequired).toEqual(item.fetchRequired);
  expect(compact.pendingClaimIds.slice(0, 3)).toEqual([ids[1023], ids[1022], ids[1021]]);
  expect(compact).toMatchObject({ pendingClaimCount: 1024, pendingClaimIdsOmitted: true });
  expect(compact.reconciliation).toEqual([hints[0], hints[2], hints[3], hints[1]]);
  // Fit the exact descriptor again as the decorated tool does.
  const cap = JSON.stringify({
    ...compact,
    pendingClaimIds: compact.pendingClaimIds.slice(0, 2),
    reconciliation: [hints[0], hints[2]],
  }).length;
  const smaller = fitKnowledgeFrontierItem(compact, cap, true)!;
  expect(JSON.stringify(smaller).length).toBeLessThanOrEqual(cap);
  expect(smaller).toMatchObject({
    pendingClaimCount: 1024,
    pendingClaimIdsOmitted: true,
    fetchRequired: item.fetchRequired,
  });
  expect(smaller.reconciliation).toEqual([hints[0], hints[2]]);
  expect(smaller.pendingClaimIds).toEqual([ids[1023], ids[1022]]);
  const last = fitKnowledgeFrontierItem(smaller, cap - 1, true)!;
  expect(last.reconciliation).toEqual([hints[0]]);
  expect(last.pendingClaimIds[0]).toBe(ids[1023]);
  const tiny = JSON.stringify({
    ...last,
    reconciliation: undefined,
    pendingClaimIds: [ids[1023]],
  }).length;
  expect(fitKnowledgeFrontierItem(last, tiny, true)).toMatchObject({
    pendingClaimIds: [ids[1023]],
    pendingClaimCount: 1024,
  });
  expect(fitKnowledgeFrontierItem(last, tiny - 1, true)).toBeNull();
  expect(fitKnowledgeFrontierItem(item, 4096, false)).toBeNull();
  expect(item.reconciliation).toEqual(hints);
});

it("retains a matching lead when the complete claim list is cheaper than omission metadata", () => {
  const lead = { sourceId: "reply", claimId: "z", reason: "open_question" };
  const item = {
    id: "page",
    inputFingerprint: "fp",
    depth: 1,
    inputVersions: { long: "x".repeat(8000) },
    pendingClaimIds: ["a", "z"],
    reconciliation: [lead, { ...lead, sourceId: "other" }],
  };
  const descriptor = fitKnowledgeFrontierItem(item, 4096, true)!;
  const cap = JSON.stringify({ ...descriptor, reconciliation: [lead] }).length;
  const fitted = fitKnowledgeFrontierItem(item, cap, true)!;
  expect(fitted.pendingClaimIds).toEqual(["z", "a"]);
  expect(fitted.pendingClaimIdsOmitted).toBeUndefined();
  expect(fitted.pendingClaimCount).toBeUndefined();
  expect(fitted.reconciliation).toEqual([lead]);
  expect(JSON.stringify(fitted).length).toBe(cap);
});

it("asks for shared context beyond independent actions only on the appropriate frontier", () => {
  const joint = {
    batchId: "b",
    done: false,
    items: [
      { id: "source:a", inputFingerprint: "fg", inputVersions: {}, depth: 0, pendingClaimIds: [] },
    ],
    organization: {
      id: "org",
      inputFingerprint: "v",
      sourceIds: ["a", "b"],
      readyToComplete: false,
    },
  };
  const disabled = guideFrontier(joint, 4096).nextAction;
  expect(disabled).toContain("roles, timing, place and conditions");
  expect(disabled).not.toMatch(/task|loop/iu);
  const enabled = guideFrontier(joint, 4096, true).nextAction;
  expect(enabled).toContain("Target a task only for an actual change or gap");
  expect(enabled).toContain("Shared wording alone is insufficient");
  expect(enabled).toContain("knowledge_discovery_complete");
  expect(guideFrontier(joint, 120, true)).toBe(joint);
});
