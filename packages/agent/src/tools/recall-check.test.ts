// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { modelResult } from "../cited-reply.js";
import { RecallCheck, requireOriginalSearch } from "./recall-check.js";
import type { ToolResult } from "@omnesis/core";

const empty = { kind: "search.results", query: "enamel", results: [], durationMs: 4 } as const;
const failure = { kind: "error", code: "unavailable", message: "Try again" } as const;
const success: ToolResult = { kind: "search.batch", items: [{ ...empty, results: [] }] };

it("distinguishes a recall survey from an independent search with no matches", () => {
  const check = new RecallCheck(["pages", "loops"]);
  expect(check.pending).toBe(false);
  check.observe(success, true);
  expect(check.pending).toBe(true);
  check.observe(failure, false);
  check.observe({ kind: "search.batch", items: [failure] }, false);
  check.observe({ kind: "search.batch", items: [] }, false);
  expect(check.pending).toBe(true);
  check.observe({ kind: "search.batch", items: [failure, { ...empty, results: [] }] }, false);
  expect(check.pending).toBe(false);
});

it("counts a search that completed before recall, only in this turn", () => {
  const first = new RecallCheck(["pages", "loops"]);
  first.observe(success, false);
  first.offered();
  first.observe({ kind: "document.batch", items: [] }, true);
  expect(first.pending).toBe(false);
  const second = new RecallCheck(["pages", "loops"]);
  second.offered();
  expect(second.pending).toBe(true);
});

it("requires an independent search if the only hits before recall were maintained pages or loops", () => {
  const check = new RecallCheck(["pages", "loops"]);
  const hits = (sourceId: string) => ({
    ...empty,
    results: [{ documentId: "tile", sourceType: "sample", sourceId }],
  });
  check.observe(
    { kind: "search.batch", items: [hits("pages"), hits("loops"), { ...empty, results: [] }] },
    false,
  );
  check.offered();
  expect(check.pending).toBe(true);
  check.observe({ kind: "search.batch", items: [hits("files")] }, false);
  expect(check.pending).toBe(false);
  const mixed = new RecallCheck(["pages", "loops"]);
  mixed.observe({ kind: "search.batch", items: [hits("pages"), hits("files")] }, false);
  mixed.offered();
  expect(mixed.pending).toBe(false);
});

it("recognizes maintained pages opened through ordinary fetches without treating every document as a hint", () => {
  const check = new RecallCheck(["pages", "loops"]);
  const page = {
    kind: "document" as const,
    ref: { documentId: "tile", sourceType: "sample", sourceId: "files" },
    document: { id: "tile" },
  };
  check.observe({ kind: "document.batch", items: [page] }, false);
  expect(check.pending).toBe(false);
  check.observe(
    {
      kind: "document.batch",
      items: [{ ...page, document: { ...page.document, knowledgeContext: { kind: "wiki" } } }],
    },
    false,
  );
  expect(check.pending).toBe(true);
  check.observe({ kind: "document.batch", items: [page] }, false);
  expect(check.pending).toBe(true);
});

it("steers rejected drafts back to search without repeating their content", () => {
  const raw = modelResult(requireOriginalSearch(), undefined, {
    annotations: [{ documentId: "tile", quote: "tentative shade" }],
    finalAnswer: "A premature value",
  });
  expect(JSON.parse(raw)).toMatchObject({
    code: "original_search_required",
    replyStatus: expect.stringContaining("Run search_many"),
  });
  expect(raw).not.toMatch(/premature value|tentative shade|Reply normally/);
});
