// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { FrontierEditingReceipts, FrontierReceiptMissing } from "./frontier-editing-receipts.js";
import { KnowledgeStorageError } from "./types.js";
import type { KnowledgeEditingSnapshot, KnowledgeReceiptProposal } from "./dependency-receipts.js";

const snapshot: KnowledgeEditingSnapshot = {
  node: {
    id: "atlas",
    kind: "wiki",
    ownerId: null,
    title: "Atlas",
    markdown: "",
    plainText: "",
    revision: 2,
    meaningRevision: 1,
    validity: "current",
    metadata: {},
    canonicalFields: {},
    createdAt: 1,
    updatedAt: 2,
    claims: [],
  },
  dependencies: [],
};
const proposal = {
  id: "atlas",
  kind: "wiki" as const,
  title: "Atlas",
  markdown: "",
  expectedRevision: 2,
};
const offer = {
  id: "atlas",
  inputFingerprint: "exact-offer",
  pendingClaimIds: [],
  inputVersions: {},
  depth: 0,
};

it("only remembers delivered page offers within the same privacy generation", () => {
  let generation = 0;
  const receipts = new FrontierEditingReceipts(() => generation);
  let deliver = () => {};
  receipts.offered([offer], (commit) => {
    deliver = commit;
  });
  expect(receipts.offerToken(offer.id)).toBeUndefined();
  deliver();
  const initial = receipts.offerToken(offer.id);
  expect(initial).toBeDefined();
  receipts.offered([offer]);
  expect(receipts.offerToken(offer.id)).toBe(initial);
  receipts.offered([{ ...offer, inputFingerprint: "changed" }]);
  receipts.offered([offer]);
  expect(receipts.offerToken(offer.id)).not.toBe(initial);
  generation++;
  expect(receipts.offerToken(offer.id)).toBeUndefined();
});

it("points to every unoffered explanation before consulting any source receipt", () => {
  let generation = 0;
  const receipts = new FrontierEditingReceipts(() => generation);
  const note = { sourceId: "press", claimId: "setting", reason: "different_scope" } as const;
  const read = vi.fn(() => "current");
  const ask = () =>
    receipts.routeReads(
      offer.id,
      offer.inputFingerprint,
      [note, { ...note, sourceId: "other-original" }, { ...note, claimId: "other-statement" }],
      read,
    );
  receipts.offered([{ ...offer, reconciliation: [{ ...note, reason: "open_question" }] }]);
  expect(ask).toThrowError(
    expect.objectContaining({
      code: "reconciliation_not_offered",
      message: expect.stringContaining("reconciliationReasons[1], reconciliationReasons[2]"),
    }),
  );
  expect(ask).toThrowError(
    expect.objectContaining({
      message: expect.not.stringMatching(
        /other-original|other-statement|press|setting|reconciliationReasons\[0\]/,
      ),
    }),
  );
  expect(read).not.toHaveBeenCalled();
  expect(() =>
    receipts.routeReads(offer.id, offer.inputFingerprint, [note, note, note], read),
  ).toThrowError(
    expect.objectContaining({
      code: "claim_invalid",
      message: expect.stringContaining("reconciliationReasons[1], reconciliationReasons[2]"),
    }),
  );
  expect(read).not.toHaveBeenCalled();
  receipts.offered([offer]);
  expect(ask).toThrow("Omit reconciliationReasons");
  generation++;
  expect(ask).toThrowError(expect.objectContaining({ code: "revision_conflict" }));
  expect(read).not.toHaveBeenCalled();
});

it("identifies all offered pairs missing a complete original and still checks their versions", () => {
  const receipts = new FrontierEditingReceipts(() => 0);
  const notes = ["loom", "press", "lathe"].map((sourceId) => ({
    sourceId,
    claimId: "setting",
    reason: "earlier_state" as const,
  }));
  receipts.offered([
    {
      ...offer,
      inputVersions: { "source:loom": "current" },
      reconciliation: notes.map((note) => ({ ...note, reason: "open_question" })),
    },
  ]);
  const resolve = (read: (sourceId: string) => string | undefined) =>
    receipts.routeReads(offer.id, offer.inputFingerprint, notes, read);
  expect(() => resolve((id) => (id === "press" ? "current" : undefined))).toThrowError(
    expect.objectContaining({
      code: "reconciliation_read_required",
      message: expect.stringContaining("reconciliationReasons[0], reconciliationReasons[2]"),
    }),
  );
  expect(() => resolve(() => "old")).toThrow("source changed");
  expect(resolve(() => "current")).toEqual(
    notes.map((note) => ({ ...note, sourceRevision: "current" })),
  );
});

it("requires a returned offer followed by a complete editing read; equivalent offers retain it", () => {
  const receipts = new FrontierEditingReceipts(() => 0);
  receipts.editing(snapshot, () => {});
  receipts.offered([offer]);
  expect(() => receipts.resolve(proposal, undefined)).toThrow(FrontierReceiptMissing);
  const check = vi.fn();
  receipts.editing(snapshot, check);
  expect(check).toHaveBeenCalledExactlyOnceWith("exact-offer");
  receipts.offered([offer]);
  expect(receipts.resolve(proposal, undefined)).toBe("exact-offer");
  expect(receipts.resolve(proposal, "explicit-typo")).toBe("explicit-typo");
  for (const blank of ["", " \n"]) expect(() => receipts.resolve(proposal, blank)).toThrow();
});

it.each(["revision", "kind", "owner", "offer", "privacy", "partial", "stale", "retired"])(
  "cannot infer authority after %s changes",
  (change) => {
    let generation = 0;
    const receipts = new FrontierEditingReceipts(() => generation);
    receipts.offered([offer]);
    receipts.editing(snapshot, () => {});
    let next: KnowledgeReceiptProposal = { ...proposal };
    if (change === "revision") next.expectedRevision++;
    if (change === "kind") next = { ...next, kind: "root" };
    if (change === "owner") Object.assign(next, { ownerId: "other" });
    if (change === "offer") receipts.offered([{ ...offer, inputFingerprint: "new" }]);
    if (change === "privacy") generation++;
    if (change === "partial")
      receipts.editing(
        { ...snapshot, node: Object.assign({}, snapshot.node, { contentTruncated: true }) },
        () => {},
      );
    if (change === "stale" || change === "retired")
      receipts.editing(snapshot, () => {
        throw new KnowledgeStorageError("revision_conflict", "No current offered authority");
      });
    expect(() => receipts.resolve(next, undefined)).toThrow();
  },
);

it("evicts bounded observations instead of recovering unseen authority", () => {
  const receipts = new FrontierEditingReceipts(() => 0);
  receipts.offered([offer]);
  receipts.editing(snapshot, () => {});
  receipts.offered(Array.from({ length: 64 }, (_, i) => ({ ...offer, id: `other-${i}` })));
  expect(() => receipts.resolve(proposal, undefined)).toThrow();
});
