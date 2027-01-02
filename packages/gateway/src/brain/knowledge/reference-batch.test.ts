// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { expect, it, vi } from "vitest";
import { serializeToolResultForModel } from "@omnesis/agent";
import { KnowledgeStorageError } from "./types.js";
import { readKnowledgeReferenceBatch, KNOWLEDGE_REFERENCE_BATCH_BYTES } from "./reference-batch.js";
import { KnowledgeReadPages } from "./node-read-pages.js";
const view = (ref: string, text = "Full evidence") => ({
  ref,
  text,
  revision: "v1",
  stale: false,
  verified: true,
});
it("deduplicates reads and isolates expected reference failures", () => {
  const read = vi.fn((ref: string) => {
    if (ref === "source:missing")
      throw new KnowledgeStorageError("reference_invalid", "hidden detail");
    return view(ref);
  });
  const result = readKnowledgeReferenceBatch(
    ["source:a", "source:missing", "source:a", "source:b"],
    read,
  );
  expect(read).toHaveBeenCalledTimes(3);
  expect(result.items.map((item) => item.ok)).toEqual([true, false, true]);
  expect(JSON.stringify(result)).not.toContain("hidden detail");
  expect(result.deferredRefs).toEqual([]);
});
it("defers complete views without truncating and directs oversized views to a single read", () => {
  const result = readKnowledgeReferenceBatch(["source:a", "source:b", "source:c"], (ref) =>
    view(ref, "x".repeat(35_000)),
  );
  expect(result.items).toHaveLength(1);
  expect(result.deferredRefs).toEqual(["source:b", "source:c"]);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(
    KNOWLEDGE_REFERENCE_BATCH_BYTES,
  );
  const huge = readKnowledgeReferenceBatch(["source:huge", "source:small"], (ref) =>
    view(ref, ref.endsWith("huge") ? "x".repeat(70_000) : "okay"),
  );
  expect(huge.items[0]).toMatchObject({ ok: false, code: "reference_too_large" });
  expect(huge.items[1]).toMatchObject({ ok: true });
});
it("does not swallow unexpected implementation errors", () => {
  expect(() =>
    readKnowledgeReferenceBatch(["source:a"], () => {
      throw new Error("database failure");
    }),
  ).toThrow("database failure");
});

it("fits complete entries and the deferred list after timestamp expansion in the host's budget", () => {
  const stamp = "2028-03-06T05:00:00Z ";
  const options = { maxCharacters: 12_000, timeZone: "America/Chicago" };
  const read = (ref: string) => view(ref, stamp.repeat(145));
  const refs = ["source:a", "source:b", "source:c"];
  const size = (data: object) =>
    serializeToolResultForModel(
      { kind: "structured", resultType: "knowledge_reference", data },
      options,
    ).length;
  const raw = readKnowledgeReferenceBatch(refs, read);
  expect(JSON.stringify(raw).length).toBeLessThan(12_000);
  expect(size(raw)).toBeGreaterThan(12_000);
  const fitted = readKnowledgeReferenceBatch(refs, read, options);
  expect(fitted.items.length).toBeGreaterThan(0);
  expect(fitted.items).toEqual(raw.items.slice(0, fitted.items.length));
  expect(fitted.deferredRefs).toEqual(refs.slice(fitted.items.length));
  expect(size(fitted)).toBeLessThanOrEqual(12_000);
});

it("rejects a list that cannot return even one result without cutting deferred references", () => {
  const refs = Array.from({ length: 15 }, (_, i) => `source:${i}-${"k".repeat(920)}`);
  const read = vi.fn((ref: string) => view(ref));
  expect(() => readKnowledgeReferenceBatch(refs, read, { maxCharacters: 12_000 })).toThrow(
    /smaller batch/u,
  );
  expect(read).not.toHaveBeenCalled();
});

it.each(["source", "annotation"] as const)("fits a long %s in two complete parts", (kind) => {
  const pages = new KnowledgeReadPages();
  const value =
    kind === "source"
      ? view("source:catalog", "a".repeat(22_000))
      : {
          ...view("annotation:exhibit#claim:labels", "Labels are ready."),
          revision: 4,
          interpretationContext: {
            pageTitle: "Catalogue",
            sectionPaths: [],
            enclosingClaims: [],
            enclosingSemantics: [],
            annotation: {
              text: "Labels are ready." + "2028-04-11T13:00:00Z ".repeat(650),
              selectedSpan: { start: 0, end: 17 },
            },
          },
        };
  const remember = vi.fn();
  const delivery = { maxCharacters: 12_000, stage: (_: object, commit: () => void) => commit() };
  let cursor: string | undefined;
  let wire = "";
  const timeZone = "America/Chicago";
  for (let i = 0; i < 2; i++) {
    expect(remember).not.toHaveBeenCalled();
    const data = pages.read(value, false, cursor, delivery, () => "t", remember, timeZone);
    const message = { kind: "structured" as const, resultType: "knowledge_reference", data };
    const text = serializeToolResultForModel(message, { timeZone });
    expect(text.length).toBeLessThanOrEqual(delivery.maxCharacters);
    const part = JSON.parse(text).data;
    expect(part.offset ?? part.contentRange?.offset).toBe(wire.length);
    wire += kind === "source" ? part.text : part.jsonPart;
    cursor = part.nextCursor;
  }
  expect(cursor).toBeNull();
  expect(wire).toBe(kind === "source" ? value.text : JSON.stringify(value));
  expect(remember).toHaveBeenCalledOnce();
});
