// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import {
  assertKnowledgeDiscoveryComplete,
  requiredKnowledgeDiscoveryPhases,
} from "@omnesis/gateway/src/brain/knowledge/discovery-completion.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "@omnesis/gateway/src/brain/knowledge/discovery-policy.js";
import { knowledgePuppet } from "./knowledge-puppet.js";
import { type RunContext, type ToolStep, call } from "./puppet-plan.js";
const ctx: RunContext = {
  runId: "r",
  kind: "synthesis",
  attempt: 1,
  flavour: "synthesis.knowledge",
  subject: null,
  detail: null,
  prompt: "",
};
const source = {
  id: "source:doc",
  inputFingerprint: "fp",
  inputVersions: { "source:doc": "v1" },
  depth: 0,
  source: { id: "doc", title: "Plan", content: "A fictional plan.", contentHash: "v1" },
};
const frontier = (items: unknown[], done = false): ToolStep => ({
  name: "knowledge_next_frontier",
  args: {},
  result: { kind: "structured", data: { batchId: "b", done, items } },
});
describe("knowledge puppet protocol", () => {
  it("works around inputs it leaves pending and ends its turn once only those remain", () => {
    const next = knowledgePuppet({
      plan: () => ({ calls: [] }),
      leavePending: (item) => item.source?.id === "heavy",
    });
    const heavy = {
      ...source,
      id: "source:heavy",
      inputFingerprint: "fp-heavy",
      source: { ...source.source, id: "heavy" },
    };
    expect(next(ctx, [frontier([heavy, source])])).toMatchObject({
      name: "knowledge_discovery_complete",
      args: { id: "source:doc" },
    });
    const settled: ToolStep = {
      name: "knowledge_discovery_complete",
      args: { id: "source:doc", inputFingerprint: "fp" },
      result: { kind: "structured", data: {} },
    };
    expect(next(ctx, [frontier([heavy, source]), settled])).toMatchObject({
      name: "knowledge_next_frontier",
    });
    expect(next(ctx, [frontier([heavy, source]), settled, frontier([heavy])])).toMatchObject({
      kind: "final",
      text: expect.stringContaining("pending"),
    });
  });

  it("allows an explicitly refused new-page draft during source discovery without swallowing node settlement errors", () => {
    const next = knowledgePuppet({
      expectedRefusals: () => [{ tool: "knowledge_save", code: "claim_invalid" }],
      plan: () => ({ calls: [call("knowledge_save", { node: { id: "new-page" } })] }),
      targets: () => [],
    });
    const refused: ToolStep = {
      name: "knowledge_save",
      args: { node: { id: "new-page" } },
      result: { kind: "error", code: "claim_invalid", message: "Draft refused" },
    };
    expect(next(ctx, [frontier([source]), refused])).toMatchObject({
      name: "knowledge_discovery_complete",
    });
    expect(
      next(ctx, [
        frontier([{ id: "new-page", depth: 0, inputFingerprint: "fp", inputVersions: {} }]),
        refused,
      ]),
    ).toMatchObject({ kind: "final", text: expect.stringContaining("refused") });
    expect(
      next(ctx, [
        frontier([source]),
        { ...refused, result: { kind: "error", code: "revision_conflict", message: "Stale" } },
      ]),
    ).toMatchObject({ kind: "final" });
  });

  it("re-reads a source after a source_read_required refusal, within a bound", () => {
    const next = knowledgePuppet({ plan: () => ({ calls: [] }) });
    const refused: ToolStep = {
      name: "knowledge_discovery_complete",
      args: { id: "source:doc", inputFingerprint: "fp" },
      result: { kind: "error", code: "source_read_required", message: "Read it again" },
    };
    const reread: ToolStep = {
      name: "fetch_many",
      args: { documents: [{ documentId: "doc" }] },
      result: { kind: "document.batch", items: [] },
    };
    expect(next(ctx, [frontier([source]), refused])).toEqual({
      kind: "tool",
      name: "fetch_many",
      args: { documents: [{ documentId: "doc" }] },
    });
    expect(next(ctx, [frontier([source]), refused, reread])).toMatchObject({
      name: "knowledge_discovery_complete",
      args: { id: "source:doc", inputFingerprint: "fp" },
    });
    const settled = { ...refused, result: { kind: "structured", data: {} } };
    expect(next(ctx, [frontier([source]), refused, reread, settled])).toMatchObject({
      name: "knowledge_next_frontier",
    });
    expect(
      next(ctx, [frontier([source]), refused, reread, refused, reread, refused]),
    ).toMatchObject({ kind: "final", text: expect.stringContaining("refused") });
  });

  it("accepts a complete source read at its semantic revision without confusing the body hash", () => {
    const next = knowledgePuppet({ plan: () => ({ calls: [] }) });
    const offered = {
      ...source,
      source: { ...source.source, sourceRevision: "v1:knowledge:2" },
      fetchRequired: { id: "doc", kind: "source" },
    };
    const read: ToolStep = {
      name: "knowledge_reference",
      args: { ref: "source:doc" },
      result: {
        kind: "structured",
        data: { text: source.source.content, revision: "v1:knowledge:2", contentHash: "v1" },
      },
    };
    expect(next(ctx, [frontier([offered]), read])).toMatchObject({
      name: "knowledge_discovery_complete",
    });
    const stale = {
      ...read,
      result: {
        kind: "structured" as const,
        data: { text: source.source.content, revision: "v1" },
      },
    };
    expect(next(ctx, [frontier([offered]), stale])).toMatchObject({
      kind: "final",
      text: expect.stringContaining("Source changed"),
    });
  });
  it.each([true, false])(
    "interprets adopted evidence but not original cohort members (member=%s)",
    (member) => {
      const next = knowledgePuppet({
        plan: () => ({ calls: [call("fetch_many", { documents: [{ documentId: "doc" }] })] }),
        targets: () => ["topic"],
      });
      const joint: ToolStep = {
        name: "knowledge_next_frontier",
        args: {},
        result: {
          kind: "structured",
          data: {
            batchId: "b",
            done: false,
            items: [source],
            organization: {
              id: "cohort",
              inputFingerprint: "joint",
              sourceIds: member ? ["doc", "other"] : ["a", "b"],
              readyToComplete: false,
            },
          },
        },
      };
      if (!member) expect(next(ctx, [joint])).toMatchObject({ name: "fetch_many" });
      expect(
        next(ctx, [
          joint,
          ...(!member
            ? [
                {
                  name: "fetch_many",
                  args: { documents: [{ documentId: "doc" }] },
                  result: { kind: "document.batch", items: [] },
                },
              ]
            : []),
        ]),
      ).toMatchObject({
        name: "knowledge_discovery_complete",
        args: { targets: member ? [] : ["topic"] },
      });
    },
  );

  it("records a scripted joint outcome after the source frontier is settled", () => {
    const next = knowledgePuppet({ plan: () => ({ calls: [] }) });
    const joint: ToolStep = {
      name: "knowledge_next_frontier",
      args: {},
      result: {
        kind: "structured",
        data: {
          batchId: "b",
          done: false,
          items: [],
          organization: {
            id: "cohort",
            inputFingerprint: "joint-fp",
            sourceIds: ["a", "b"],
            readyToComplete: true,
          },
        },
      },
    };
    expect(next(ctx, [joint])).toMatchObject({
      kind: "tool",
      name: "knowledge_organization_complete",
      args: { id: "cohort", inputFingerprint: "joint-fp", outcome: "no_page" },
    });
    expect(
      next(ctx, [
        joint,
        {
          name: "knowledge_organization_complete",
          args: {},
          result: { kind: "structured", data: true },
        },
      ]),
    ).toMatchObject({ name: "knowledge_next_frontier" });
  });

  it.each([undefined, [], ["date"]])(
    "preserves explicit claim review scope %j",
    (reviewedClaimIds) => {
      const next = knowledgePuppet({
        plan: (item) => ({
          calls: [
            call("knowledge_save", {
              node: { id: item.id },
              inputFingerprint: item.inputFingerprint,
              ...(reviewedClaimIds !== undefined ? { reviewedClaimIds } : {}),
            }),
          ],
        }),
      });
      const offered = frontier([
        {
          id: "page",
          inputFingerprint: "fp",
          inputVersions: {},
          depth: 0,
          pendingClaimIds: ["date", "place"],
          node: {
            id: "page",
            kind: "wiki",
            title: "Workshop",
            markdown: "Tagged page",
            revision: 1,
            ownerId: null,
          },
        },
      ]);
      expect(next(ctx, [offered])).toMatchObject({ kind: "tool", name: "knowledge_fetch" });
      const fetched: ToolStep = {
        name: "knowledge_fetch",
        args: { id: "page", editing: true },
        result: {
          kind: "structured",
          data: {
            id: "page",
            kind: "wiki",
            title: "Workshop",
            markdown: "Tagged page",
            revision: 1,
            ownerId: null,
          },
        },
      };
      expect(next(ctx, [offered, fetched])).toMatchObject({
        kind: "tool",
        name: "knowledge_save",
        args: { reviewedClaimIds: reviewedClaimIds ?? ["date", "place"] },
      });
    },
  );
  it("settles, scopes and stops on a targeted knowledge_edit exactly like knowledge_save", () => {
    const next = knowledgePuppet({
      plan: (item) => ({
        calls: [
          call("knowledge_edit", {
            inputFingerprint: item.inputFingerprint,
            node: {
              id: item.id,
              expectedRevision: 1,
              edits: [{ op: "replace_text", old: "Tagged", new: "Edited" }],
            },
          }),
        ],
      }),
    });
    const node = {
      id: "page",
      kind: "wiki",
      title: "Workshop",
      markdown: "Tagged page",
      revision: 1,
      ownerId: null,
    };
    const offered = frontier([
      {
        id: "page",
        inputFingerprint: "fp",
        inputVersions: {},
        depth: 0,
        pendingClaimIds: ["date"],
        node,
      },
    ]);
    const fetched: ToolStep = {
      name: "knowledge_fetch",
      args: { id: "page", editing: true },
      result: { kind: "structured", data: node },
    };
    const edit = next(ctx, [offered, fetched]);
    expect(edit).toMatchObject({
      kind: "tool",
      name: "knowledge_edit",
      args: { reviewedClaimIds: ["date"] },
    });
    if (edit?.kind !== "tool") throw new Error("expected an edit call");
    const saved: ToolStep = {
      name: "knowledge_edit",
      args: edit.args,
      result: { kind: "structured", data: { node: { id: "page", revision: 2 } } },
    };
    expect(next(ctx, [offered, fetched, saved])).toMatchObject({
      kind: "tool",
      name: "knowledge_next_frontier",
    });
    const refused: ToolStep = {
      ...saved,
      result: { kind: "error", code: "claim_invalid", message: "Refused" },
    };
    expect(next(ctx, [offered, fetched, refused])).toMatchObject({ kind: "final" });
  });
  it("settles an offered page on a successful knowledge_retire and stops on a refused one", () => {
    const next = knowledgePuppet({
      plan: (item) => ({
        calls: [
          call("knowledge_retire", {
            id: item.id,
            expectedRevision: 2,
            reason: "Its only sources were deleted.",
          }),
        ],
      }),
    });
    const node = {
      id: "page",
      kind: "wiki",
      title: "Workshop",
      markdown: "Tagged page",
      revision: 2,
      ownerId: null,
    };
    const offered = frontier([
      { id: "page", inputFingerprint: "fp", inputVersions: {}, depth: 0, node },
    ]);
    const fetched: ToolStep = {
      name: "knowledge_fetch",
      args: { id: "page", editing: true },
      result: { kind: "structured", data: node },
    };
    const retire = next(ctx, [offered, fetched]);
    expect(retire).toMatchObject({ kind: "tool", name: "knowledge_retire", args: { id: "page" } });
    if (retire?.kind !== "tool") throw new Error("expected a retire call");
    const retired: ToolStep = {
      name: "knowledge_retire",
      args: retire.args,
      result: { kind: "structured", data: { id: "page", revision: 3, retired: true } },
    };
    expect(next(ctx, [offered, fetched, retired])).toMatchObject({
      kind: "tool",
      name: "knowledge_next_frontier",
    });
    const refused: ToolStep = {
      ...retired,
      result: { kind: "error", code: "revision_conflict", message: "Refused" },
    };
    expect(next(ctx, [offered, fetched, refused])).toMatchObject({ kind: "final" });
  });
  it("only finishes when the real engine returns done", () => {
    const next = knowledgePuppet({ plan: () => ({ calls: [] }) });
    expect(next(ctx, [])).toMatchObject({ kind: "tool", name: "knowledge_next_frontier" });
    expect(next(ctx, [frontier([])])).toMatchObject({
      kind: "tool",
      name: "knowledge_next_frontier",
    });
    expect(next(ctx, [frontier([], true)])).toMatchObject({ kind: "final" });
  });
  it("executes scripted real tool calls before completing the exact source version", () => {
    const next = knowledgePuppet({
      plan: () => ({ calls: [call("knowledge_propose_page", { title: "Workshop" })] }),
      targets: () => ["existing-page"],
    });
    const offered = frontier([source]);
    expect(next(ctx, [offered])).toMatchObject({ kind: "tool", name: "knowledge_propose_page" });
    const planCall: ToolStep = {
      name: "knowledge_propose_page",
      args: { title: "Workshop" },
      result: { kind: "structured", data: { id: "candidate" } },
    };
    expect(next(ctx, [offered, planCall])).toEqual({
      kind: "tool",
      name: "knowledge_discovery_complete",
      args: { id: "source:doc", inputFingerprint: "fp", targets: ["existing-page"] },
    });
    const completed: ToolStep = {
      name: "knowledge_discovery_complete",
      args: { id: "source:doc", inputFingerprint: "fp" },
      result: { kind: "structured", data: null },
    };
    expect(next(ctx, [offered, planCall, completed])).toMatchObject({
      kind: "tool",
      name: "knowledge_next_frontier",
    });
  });
  it("fetches oversized synthesis nodes before constructing a save plan", () => {
    let seen = "";
    const next = knowledgePuppet({
      plan: (item) => {
        seen = item.node!.markdown;
        return {
          calls: [
            call("knowledge_save", {
              inputFingerprint: item.inputFingerprint,
              node: { id: item.id },
            }),
          ],
        };
      },
    });
    const offered = frontier([
      {
        id: "page",
        inputFingerprint: "fp",
        inputVersions: {},
        depth: 0,
        fetchRequired: { id: "page", kind: "wiki" },
      },
    ]);
    expect(next(ctx, [offered])).toEqual({
      kind: "tool",
      name: "knowledge_fetch",
      args: { id: "page", editing: true },
    });
    const fetched: ToolStep = {
      name: "knowledge_fetch",
      args: { id: "page", editing: true },
      result: {
        kind: "structured",
        data: {
          id: "page",
          kind: "wiki",
          title: "Planning",
          markdown: "Full claim markup",
          revision: 1,
          ownerId: null,
        },
      },
    };
    expect(next(ctx, [offered, fetched])).toMatchObject({ kind: "tool", name: "knowledge_save" });
    expect(seen).toBe("Full claim markup");
  });
  it("does not mark discovery complete after a missing or refused earlier write", () => {
    const next = knowledgePuppet({
      plan: () => ({ calls: [call("open_loop_create", { title: "Workshop" })] }),
    });
    for (const result of [null, { kind: "error", code: "revision_conflict" }]) {
      expect(
        next(ctx, [
          frontier([source]),
          { name: "open_loop_create", args: { title: "Workshop" }, result },
        ]),
      ).toMatchObject({ kind: "final", text: expect.stringContaining("preserve pending") });
    }
  });
  it("does not fake completion when a canonical write was refused", () => {
    const next = knowledgePuppet({ plan: () => ({ calls: [] }) });
    expect(
      next(ctx, [
        frontier([source]),
        {
          name: "knowledge_discovery_complete",
          args: { id: "source:doc", inputFingerprint: "fp" },
          result: { kind: "error", code: "revision_conflict" },
        },
      ]),
    ).toMatchObject({ kind: "final", text: expect.stringContaining("refused") });
  });
  it("opt-in conflicts reacquire the frontier and redo reconciliation instead of replaying stale writes", () => {
    const next = knowledgePuppet({
      maxRevisionConflictRetries: 2,
      plan: (_item, _ctx, steps) => {
        const current = steps.slice(
          steps.findLastIndex((step) => step.name === "knowledge_next_frontier") + 1,
        );
        const search = current.find((step) => step.name === "open_loop_search");
        const data = search?.result as { data?: { loops?: { id: string }[] } } | undefined;
        const existing = data?.data?.loops?.[0];
        return {
          calls: [
            call("open_loop_search", { query: "Workshop" }),
            existing
              ? call("open_loop_update", { id: existing.id })
              : call("open_loop_create", { title: "Workshop" }),
          ],
        };
      },
    });
    const failed: ToolStep[] = [
      frontier([source]),
      {
        name: "open_loop_search",
        args: { query: "Workshop" },
        result: { kind: "structured", data: { loops: [] } },
      },
      { name: "open_loop_create", args: {}, result: { kind: "error", code: "revision_conflict" } },
    ];
    expect(next(ctx, failed)).toMatchObject({ kind: "tool", name: "knowledge_next_frontier" });
    const refreshed = [...failed, frontier([source])];
    expect(next(ctx, refreshed)).toMatchObject({ kind: "tool", name: "open_loop_search" });
    expect(
      next(ctx, [
        ...refreshed,
        {
          name: "open_loop_search",
          args: {},
          result: { kind: "structured", data: { loops: [{ id: "peer-created" }] } },
        },
      ]),
    ).toMatchObject({
      kind: "tool",
      name: "open_loop_update",
      args: { id: "peer-created" },
    });
  });

  it("bounds revision conflict recovery across refreshed frontiers", () => {
    const next = knowledgePuppet({ maxRevisionConflictRetries: 1, plan: () => ({ calls: [] }) });
    const conflict: ToolStep = {
      name: "knowledge_save",
      args: {},
      result: { kind: "error", code: "revision_conflict" },
    };
    const first = [frontier([source]), conflict];
    expect(next(ctx, first)).toMatchObject({ kind: "tool", name: "knowledge_next_frontier" });
    expect(next(ctx, [...first, frontier([source]), conflict])).toMatchObject({
      kind: "final",
      text: expect.stringContaining("retry budget exhausted"),
    });
  });

  it("opt-in retry preserves expected negative-path refusals and other error classes", () => {
    const next = knowledgePuppet({
      maxRevisionConflictRetries: 2,
      plan: () => ({ calls: [call("open_loop_create", {})] }),
      expectedRefusals: () => [{ tool: "open_loop_create", code: "revision_conflict" }],
    });
    const refusal: ToolStep = {
      name: "open_loop_create",
      args: {},
      result: { kind: "error", code: "revision_conflict" },
    };
    expect(next(ctx, [frontier([source]), refusal])).toMatchObject({
      kind: "tool",
      name: "knowledge_discovery_complete",
    });
    expect(
      next(ctx, [
        frontier([source]),
        { ...refusal, result: { kind: "error", code: "claim_invalid" } },
      ]),
    ).toMatchObject({ kind: "final", text: expect.stringContaining("preserve pending") });
  });
});

it("settles omitted fingerprints only from an actual matching saved revision", () => {
  const next = knowledgePuppet({
    plan: () => ({ calls: [call("knowledge_fetch", { id: "atlas", editing: true })] }),
  });
  const offer = frontier([{ id: "atlas", depth: 0, inputFingerprint: "fp", inputVersions: {} }]);
  const save: ToolStep = {
    name: "knowledge_save",
    args: { node: { id: "atlas", expectedRevision: 2 } },
    result: { kind: "structured", data: { node: { id: "atlas", revision: 3 } } },
  };
  expect(next(ctx, [offer, save])).toMatchObject({ name: "knowledge_next_frontier" });
  for (const result of [
    { kind: "structured", data: { reason: "Record refused" } },
    { kind: "structured", data: { node: { id: "other", revision: 3 } } },
    { kind: "structured", data: { node: { id: "atlas", revision: 2 } } },
  ])
    expect(next(ctx, [offer, { ...save, result }])).not.toMatchObject({
      name: "knowledge_next_frontier",
    });
});

describe("source discovery phase contract", () => {
  it.each([{ requiredPhases: [] }, { requiredPhases: ["organization"] }])(
    "does not repeat interpretation or target callbacks for covered interpretation (%j)",
    ({ requiredPhases }) => {
      const plan = vi.fn(() => ({
        calls: [call("open_loop_create", { title: "Fictional workshop outcome" })],
      }));
      const targets = vi.fn(() => ["old-outcome"]);
      const next = knowledgePuppet({ plan, targets });
      const offered = frontier([{ ...source, completionRequirements: { requiredPhases } }]);
      expect(next(ctx, [offered])).toEqual({
        kind: "tool",
        name: "knowledge_discovery_complete",
        args: {
          id: source.id,
          inputFingerprint: source.inputFingerprint,
          targets: [],
          phases: requiredPhases,
        },
      });
      expect(plan).not.toHaveBeenCalled();
      expect(targets).not.toHaveBeenCalled();
    },
  );

  it.each([
    { requiredPhases: ["interpretation"] },
    { requiredPhases: ["interpretation", "organization"] },
  ])(
    "still interprets newly-required source facts and attests only offered phases (%j)",
    ({ requiredPhases }) => {
      const plan = vi.fn(() => ({
        calls: [call("open_loop_create", { title: "Fictional workshop outcome" })],
      }));
      const targets = vi.fn(() => ["new-outcome"]);
      const next = knowledgePuppet({ plan, targets });
      const offered = frontier([{ ...source, completionRequirements: { requiredPhases } }]);
      expect(next(ctx, [offered])).toMatchObject({ name: "open_loop_create" });
      const created: ToolStep = {
        name: "open_loop_create",
        args: { title: "Fictional workshop outcome" },
        result: { kind: "structured", data: { loop: { id: "new-outcome" } } },
      };
      expect(next(ctx, [offered, created])).toEqual({
        kind: "tool",
        name: "knowledge_discovery_complete",
        args: {
          id: source.id,
          inputFingerprint: source.inputFingerprint,
          targets: ["new-outcome"],
          phases: requiredPhases,
        },
      });
      expect(targets).toHaveBeenCalledOnce();
    },
  );

  it("preserves source re-read and exact organization-only phase after a receipt refusal", () => {
    const plan = vi.fn(() => ({ calls: [call("open_loop_create", { title: "Must not repeat" })] }));
    const targets = vi.fn(() => ["must-not-redeclare"]);
    const next = knowledgePuppet({ plan, targets });
    const offered = frontier([
      { ...source, completionRequirements: { requiredPhases: ["organization"] } },
    ]);
    const refused: ToolStep = {
      name: "knowledge_discovery_complete",
      args: { id: source.id, inputFingerprint: source.inputFingerprint, phases: ["organization"] },
      result: { kind: "error", code: "source_read_required", message: "Read again" },
    };
    expect(next(ctx, [offered, refused])).toMatchObject({
      name: "fetch_many",
      args: { documents: [{ documentId: "doc" }] },
    });
    const fetched: ToolStep = {
      name: "fetch_many",
      args: { documents: [{ documentId: "doc" }] },
      result: { kind: "document.batch", items: [] },
    };
    expect(next(ctx, [offered, refused, fetched])).toMatchObject({
      name: "knowledge_discovery_complete",
      args: { phases: ["organization"], targets: [] },
    });
    expect(plan).not.toHaveBeenCalled();
    expect(targets).not.toHaveBeenCalled();
  });

  it("does not bypass a required full source fetch when interpretation is already covered", () => {
    const next = knowledgePuppet({
      plan: () => {
        throw new Error("Interpretation must not run");
      },
    });
    const offered = frontier([
      {
        ...source,
        completionRequirements: { requiredPhases: ["organization"] },
        fetchRequired: { id: "doc", kind: "source" },
      },
    ]);
    expect(next(ctx, [offered])).toMatchObject({
      name: "knowledge_reference",
      args: { ref: "source:doc" },
    });
    const fetched: ToolStep = {
      name: "knowledge_reference",
      args: { ref: "source:doc" },
      result: { kind: "structured", data: { text: source.source.content, revision: "v1" } },
    };
    expect(next(ctx, [offered, fetched])).toMatchObject({
      name: "knowledge_discovery_complete",
      args: { phases: ["organization"] },
    });
    expect(
      next(ctx, [
        offered,
        {
          ...fetched,
          result: { kind: "structured", data: { text: source.source.content, revision: "stale" } },
        },
      ]),
    ).toMatchObject({ kind: "final", text: expect.stringContaining("Source changed") });
  });

  it("still runs the separate joint organization policy after source interpretation is covered", () => {
    const plan = vi.fn(() => ({ calls: [call("open_loop_create", { title: "Must not repeat" })] }));
    const organize = vi.fn(() => ({
      calls: [call("search_many", { queries: [{ query: "fictional workshop" }] })],
    }));
    const next = knowledgePuppet({ plan, organize });
    const ready: ToolStep = {
      name: "knowledge_next_frontier",
      args: {},
      result: {
        kind: "structured",
        data: {
          batchId: "joint",
          done: false,
          items: [],
          organization: {
            id: "cohort",
            inputFingerprint: "joint-fp",
            sourceIds: ["doc", "second"],
            readyToComplete: true,
          },
        },
      },
    };
    expect(next(ctx, [ready])).toMatchObject({ name: "search_many" });
    const searched: ToolStep = {
      name: "search_many",
      args: { queries: [{ query: "fictional workshop" }] },
      result: { kind: "structured", data: {} },
    };
    expect(next(ctx, [ready, searched])).toMatchObject({
      name: "knowledge_organization_complete",
      args: { id: "cohort", inputFingerprint: "joint-fp" },
    });
    expect(plan).not.toHaveBeenCalled();
    expect(organize).toHaveBeenCalled();
  });

  it("fails closed on an unsupported required phase rather than invoking interpretation", () => {
    const plan = vi.fn(() => ({ calls: [call("open_loop_create", { title: "Must not run" })] }));
    const next = knowledgePuppet({ plan });
    expect(
      next(ctx, [
        frontier([{ ...source, completionRequirements: { requiredPhases: ["unknown-phase"] } }]),
      ]),
    ).toMatchObject({ kind: "final", text: expect.stringContaining("validation") });
    expect(plan).not.toHaveBeenCalled();
  });
});

it("honors explicitly required interpretation even for an original cohort member", () => {
  const plan = vi.fn(() => ({
    calls: [call("open_loop_create", { title: "Fictional required interpretation" })],
  }));
  const targets = vi.fn(() => ["required-owner"]);
  const next = knowledgePuppet({ plan, targets });
  const offered: ToolStep = {
    name: "knowledge_next_frontier",
    args: {},
    result: {
      kind: "structured",
      data: {
        batchId: "joint",
        done: false,
        items: [{ ...source, completionRequirements: { requiredPhases: ["interpretation"] } }],
        organization: {
          id: "joint",
          inputFingerprint: "joint-fp",
          sourceIds: ["doc"],
          readyToComplete: false,
        },
      },
    },
  };
  expect(next(ctx, [offered])).toMatchObject({ name: "open_loop_create" });
  expect(plan).toHaveBeenCalledOnce();
  const created: ToolStep = {
    name: "open_loop_create",
    args: { title: "Fictional required interpretation" },
    result: { kind: "structured", data: { loop: { id: "required-owner" } } },
  };
  expect(next(ctx, [offered, created])).toMatchObject({
    name: "knowledge_discovery_complete",
    args: {
      id: source.id,
      inputFingerprint: source.inputFingerprint,
      targets: ["required-owner"],
      phases: ["interpretation"],
    },
  });
  expect(targets).toHaveBeenCalledOnce();
});

it("refreshes source review obligations when organization coverage changes after the offer", () => {
  const plan = vi.fn(() => ({
    calls: [call("observation_note", { summary: "Fictional confirmation" })],
  }));
  const next = knowledgePuppet({ maxRevisionConflictRetries: 2, plan });
  const db = new Database(":memory:");
  let requiredPhases: ReturnType<typeof requiredKnowledgeDiscoveryPhases>;
  let refusal: { kind: "error"; code: unknown; message: string } | undefined;
  try {
    db.exec(
      "CREATE TABLE knowledge_discovery_coverage(subject_id TEXT,input_revision TEXT,policy_version TEXT,phase TEXT,status TEXT,reconsider_at INTEGER,reviewed_at INTEGER)",
    );
    for (const phase of ["interpretation", "organization"])
      db.prepare("INSERT INTO knowledge_discovery_coverage VALUES(?,?,?,?,?,NULL,1)").run(
        "doc",
        "v1",
        KNOWLEDGE_DISCOVERY_POLICY,
        phase,
        "considered",
      );
    requiredPhases = requiredKnowledgeDiscoveryPhases(db, "doc", "v1", 100, 100);
    expect(requiredPhases).toEqual([]);
    // Publication rearms organization after the offer, before completion.
    db.exec("UPDATE knowledge_discovery_coverage SET reconsider_at=100 WHERE phase='organization'");
    try {
      assertKnowledgeDiscoveryComplete(db, "doc", "v1", [], 100, 100);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error)) throw error;
      refusal = { kind: "error", code: error.code, message: error.message };
    }
  } finally {
    db.close();
  }
  expect(refusal).toBeDefined();
  const offer = frontier([{ ...source, completionRequirements: { requiredPhases } }]);
  const completion = next(ctx, [offer]);
  expect(completion).toMatchObject({ name: "knowledge_discovery_complete", args: { phases: [] } });
  if (completion?.kind !== "tool") throw new Error("Expected source completion");
  // Search publication can rearm organization between the offer and commit.
  const refused: ToolStep = {
    name: completion.name,
    args: completion.args,
    result: refusal,
  };
  expect(next(ctx, [offer, refused])).toMatchObject({
    kind: "tool",
    name: "knowledge_next_frontier",
  });
  const refreshed = frontier([
    { ...source, completionRequirements: { requiredPhases: ["organization"] } },
  ]);
  expect(next(ctx, [offer, refused, refreshed])).toMatchObject({
    name: "knowledge_discovery_complete",
    args: { phases: ["organization"], targets: [] },
  });
  expect(plan).not.toHaveBeenCalled();
});

it("bounds changed-coverage recovery and preserves explicit refusals and unreviewed interpretation", () => {
  const offer = frontier([{ ...source, completionRequirements: { requiredPhases: [] } }]);
  const refused: ToolStep = {
    name: "knowledge_discovery_complete",
    args: { id: source.id, inputFingerprint: source.inputFingerprint, phases: [] },
    result: {
      kind: "error",
      code: "claim_invalid",
      message:
        "Source discovery is incomplete: organization still requires review. Complete the missing phases and include them in knowledge_discovery_complete; do not report a phase you have not reviewed.",
    },
  };
  const next = knowledgePuppet({ maxRevisionConflictRetries: 1, plan: () => ({ calls: [] }) });
  expect(next(ctx, [offer, refused])).toMatchObject({ name: "knowledge_next_frontier" });
  expect(next(ctx, [offer, refused, offer, refused])).toMatchObject({
    kind: "final",
    text: expect.stringContaining("retry budget exhausted"),
  });
  const negative = knowledgePuppet({
    maxRevisionConflictRetries: 2,
    plan: () => ({ calls: [] }),
    expectedRefusals: () => [{ tool: "knowledge_discovery_complete", code: "claim_invalid" }],
  });
  expect(negative(ctx, [offer, refused])).toMatchObject({ kind: "final" });
  const interpretation = frontier([
    { ...source, completionRequirements: { requiredPhases: ["interpretation"] } },
  ]);
  expect(next(ctx, [interpretation, refused])).toMatchObject({ kind: "final" });
  expect(
    next(ctx, [
      offer,
      { ...refused, args: { ...refused.args, inputFingerprint: "other-frontier" } },
    ]),
  ).toMatchObject({ kind: "final" });
  expect(
    next(ctx, [
      offer,
      {
        ...refused,
        result: { kind: "error", code: "claim_invalid", message: "A deliberate source refusal" },
      },
    ]),
  ).toMatchObject({ kind: "final" });
});
