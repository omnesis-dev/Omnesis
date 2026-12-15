// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { DOCUMENT_CONTINUATION_MAX_PARTS, continuationExternalIds } from "@omnesis/types";
import {
  MULTIPART_TOO_LARGE,
  encodedJsonBytes,
  multipartDocumentIds,
  multipartOutcomeBytes,
  readMultipartRecord,
  readWithinBudget,
  settleMultipartOutcomes,
  type MultipartFileOutcome,
} from "./multipart-files.js";
import type { DocumentInput } from "@omnesis/types";

function doc(externalId: string, content = "body"): DocumentInput {
  return { externalId, content } as DocumentInput;
}

describe("a multipart record read from a cursor", () => {
  test("keeps counts from 2 to the part ceiling and the too-large marker, nothing else", () => {
    expect(
      readMultipartRecord({
        a: 2,
        b: DOCUMENT_CONTINUATION_MAX_PARTS,
        c: DOCUMENT_CONTINUATION_MAX_PARTS + 1,
        d: 1,
        e: 2.5,
        f: Number.MAX_SAFE_INTEGER + 2,
        g: Number.POSITIVE_INFINITY,
        h: "3",
        i: MULTIPART_TOO_LARGE,
        j: -2,
      }),
    ).toEqual({ a: 2, b: DOCUMENT_CONTINUATION_MAX_PARTS, i: MULTIPART_TOO_LARGE });
    expect(readMultipartRecord([2, 3])).toEqual({});
    expect(readMultipartRecord(null)).toEqual({});
  });

  test("names every document of a file, and the base alone for one it does not hold", () => {
    expect(multipartDocumentIds(["a", "b", "constructor"], { a: 3, b: 0 })).toEqual([
      "a",
      "a#part-2",
      "a#part-3",
      "b",
      "constructor",
    ]);
  });

  test("a part count past the ceiling or not a safe integer is refused before any list is built", () => {
    expect(() => continuationExternalIds("x", DOCUMENT_CONTINUATION_MAX_PARTS + 1)).toThrow();
    expect(() => continuationExternalIds("x", Number.MAX_SAFE_INTEGER + 2)).toThrow();
    expect(() => continuationExternalIds("x", 2.5)).toThrow();
    expect(() => continuationExternalIds("x", Number.NaN)).toThrow();
    expect(continuationExternalIds("x", 0)).toEqual(["x"]);
  });
});

describe("settling what a page's files came to", () => {
  const parts = (fileId: string, count: number): MultipartFileOutcome => ({
    kind: "documents",
    fileId,
    documents: continuationExternalIds(fileId, count).map((id) => doc(id)),
  });

  test("a file that shrinks names nothing: its documents carry the new count", () => {
    const record = { a: 3 };
    const settled = settleMultipartOutcomes([parts("a", 2)], record, 10);
    expect(settled.documents.map((d) => d.externalId)).toEqual(["a", "a#part-2"]);
    expect(settled.deletedExternalIds).toEqual([]);
    expect(record).toEqual({ a: 2 });
  });

  test("a file that becomes too large keeps its first document and names the rest", () => {
    const record: Record<string, number> = { a: 3 };
    const settled = settleMultipartOutcomes([{ kind: "too-large", fileId: "a" }], record, 10);
    expect(settled.deletedExternalIds).toEqual(["a#part-2", "a#part-3"]);
    expect(record).toEqual({ a: MULTIPART_TOO_LARGE });
  });

  test("too-large files past the recorded ceiling are not recorded, and their parts still go", () => {
    const record: Record<string, number> = { a: 0, b: 2 };
    const settled = settleMultipartOutcomes([{ kind: "too-large", fileId: "b" }], record, 1);
    expect(settled.deletedExternalIds).toEqual(["b#part-2"]);
    expect(record).toEqual({ a: 0 });
  });

  test("a file read as nothing keeps the count of the documents still stored", () => {
    const record: Record<string, number> = { a: 2, b: 0 };
    settleMultipartOutcomes(
      [
        { kind: "none", fileId: "a" },
        { kind: "none", fileId: "b" },
      ],
      record,
      10,
    );
    expect(record).toEqual({ a: 2 });
  });
});

describe("the encoded size of a page", () => {
  test("counts what JSON escaping adds, as the request body will carry it", () => {
    // Quotes, backslashes and control characters each take more than one
    // character once escaped; a lone surrogate takes six.
    const content = `"\\\u0001\n\t\ud800é${"\u0000".repeat(50)}`;
    const document = doc("a", content);
    const body = JSON.stringify(document);
    expect(body.length).toBeGreaterThan(content.length * 4);
    expect(encodedJsonBytes(document)).toBe(Buffer.byteLength(body, "utf8"));
    expect(encodedJsonBytes(document)).toBeGreaterThanOrEqual(body.length);
    expect(
      multipartOutcomeBytes({ kind: "documents", fileId: "a", documents: [document, document] }),
    ).toBe(2 * (Buffer.byteLength(body, "utf8") + 1));
    expect(multipartOutcomeBytes({ kind: "too-large", fileId: "a" })).toBe(0);
  });
});

describe("reading a page within a byte budget", () => {
  test("keeps items in order until the next would not fit, and always keeps the first", async () => {
    const sizes = [6, 3, 2, 1, 1];
    const read = await readWithinBudget(
      sizes.map((size, index) => ({ size, index })),
      async (item) => item,
      (item) => item.size,
      { maxBytes: 10, concurrency: 2 },
    );
    expect(read.taken).toBe(2);
    expect(read.outcomes.map((o) => o.index)).toEqual([0, 1]);

    const oversized = await readWithinBudget(
      [50, 1],
      async (n) => n,
      (n) => n,
      {
        maxBytes: 10,
        concurrency: 4,
      },
    );
    expect(oversized.outcomes).toEqual([50]);
  });

  test("reads at most `concurrency` items ahead and never past what it keeps", async () => {
    let inFlight = 0;
    let most = 0;
    const started: number[] = [];
    const read = await readWithinBudget(
      Array.from({ length: 20 }, (_, i) => i),
      async (i) => {
        started.push(i);
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        return i;
      },
      () => 1,
      { maxBytes: 5, concurrency: 3 },
    );
    expect(read.taken).toBe(5);
    expect(most).toBeLessThanOrEqual(3);
    expect(Math.max(...started)).toBeLessThan(5 + 3);
  });

  test("a failed read fails the page when it is reached, and only then", async () => {
    const failing = (bad: number) => async (i: number) => {
      if (i === bad) throw new Error(`read ${i} failed`);
      return i;
    };
    await expect(
      readWithinBudget([0, 1, 2], failing(1), () => 1, { maxBytes: 10, concurrency: 3 }),
    ).rejects.toThrow("read 1 failed");
    // The page stops before the failing item, which is left for the next.
    const read = await readWithinBudget([0, 1, 2, 3], failing(3), () => 4, {
      maxBytes: 10,
      concurrency: 4,
    });
    expect(read.outcomes).toEqual([0, 1]);
  });
});
