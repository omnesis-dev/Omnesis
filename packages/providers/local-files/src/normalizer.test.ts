// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, test, expect } from "vitest";
import { computeContentHash } from "@omnesis/core";
import { ProviderId, SourceId, documentContinuationProblem } from "@omnesis/types";
import { normalizeFile, type NormalizedFile } from "./normalizer.js";
import { displayLocalFilePath } from "./paths.js";
import { FILE_PART_CHARS } from "./policy.js";
import type { DocumentInput } from "@omnesis/types";
import type { LocalFileEntry } from "./types.js";

const providerId = ProviderId("local-files:host");
const sourceId = SourceId("local-files:host");

function entry(overrides: Partial<LocalFileEntry> = {}): LocalFileEntry {
  return {
    absolutePath: "/tmp/Docs/Insurance/quote.pdf",
    displayPath: "~/Docs/Insurance/quote.pdf",
    dirSegments: ["Docs", "Insurance"],
    mimeType: "application/pdf",
    via: "extract",
    mtime: 1_700_000_000_000,
    ctime: 1_700_000_000_000,
    size: 1024,
    inode: 42,
    device: 7,
    ...overrides,
  };
}

/** Normalize a file under the stable id `file:1`, expecting whatever it gives. */
function one(
  file: LocalFileEntry,
  text: string,
  extra: Record<string, unknown> | undefined,
): NormalizedFile {
  return normalizeFile(file, text, extra, providerId, sourceId, "file:1");
}

function bodyOf(doc: DocumentInput): string {
  return doc.content.slice(doc.content.indexOf("\n---\n\n") + "\n---\n\n".length);
}

describe("normalizeFile", () => {
  test("emits a file document with the cross-source join key", () => {
    const text = "Total due: 120 credits. See account summary attached.";
    const { docs, contentHash } = one(entry(), text, undefined);
    const doc = docs[0]!;
    expect(doc.externalId).toBe("file:1");
    expect(doc.continuation).toEqual({ of: "file:1", part: 1, parts: 1 });
    expect(doc.content).toBe(
      `# quote.pdf\n\n**Type:** PDF\n**Location:** ~/Docs/Insurance/quote.pdf\n\n---\n\n${text}`,
    );
    expect(doc.metadata.documentType).toBe("file");
    expect(doc.metadata.sourceUrl).toBeUndefined();
    expect(doc.extractedContentHash).toBe(computeContentHash(text));
    expect(doc.contentHash).toBe(contentHash);
    expect(doc.contentHash).not.toBe(doc.extractedContentHash);
    expect(doc.metadata.people).toEqual([{ role: "author", isSelf: true }]);
    expect(doc.metadata.tags).toEqual(["Docs", "Insurance"]);
    expect(doc.metadata.extra).toMatchObject({
      path: "~/Docs/Insurance/quote.pdf",
      directory: "Docs/Insurance",
      mimeType: "application/pdf",
      fileSize: 1024,
    });
    expect(doc.title).toBe("quote.pdf");
  });

  test("flags near-empty documents as low-signal", () => {
    const doc = one(entry(), "   \n  hi  ", undefined).docs[0]!;
    expect(doc.metadata.lowSignal).toBe(true);
  });

  test("carries extractor extras through", () => {
    const doc = one(entry(), "scanned text", { ocr: true }).docs[0]!;
    expect(doc.metadata.extra).toMatchObject({ ocr: true });
  });
});

test("Windows home-relative and other-drive paths render a file title rather than an absolute path", () => {
  for (const [absolutePath, expected] of [
    ["c:\\users\\Example\\Documents\\report.txt", "~/Documents/report.txt"],
    ["D:\\Documents\\report.txt", "D:/Documents/report.txt"],
  ]) {
    const displayPath = displayLocalFilePath(absolutePath!, {
      platform: "win32",
      home: "C:\\Users\\Example",
    });
    expect(displayPath).toBe(expected);
    const doc = one(
      entry({ absolutePath: absolutePath!, displayPath }),
      "Fictional report",
      undefined,
    ).docs[0]!;
    expect(doc.title).toBe("report.txt");
  }
});

test("POSIX display preserves a literal backslash filename", () => {
  const path = "/home/example/Documents/alpha\\beta.txt";
  const displayPath = displayLocalFilePath(path, { platform: "linux", home: "/home/example" });
  expect(displayPath).toBe("~/Documents/alpha\\beta.txt");
  const doc = one(entry({ absolutePath: path, displayPath }), "Fictional note", undefined).docs[0]!;
  expect(doc.title).toBe("alpha\\beta.txt");
});

describe("normalizeFile, a text longer than one document carries", () => {
  const txt = (): LocalFileEntry =>
    entry({
      absolutePath: "/tmp/Docs/log.txt",
      displayPath: "~/Docs/log.txt",
      dirSegments: ["Docs"],
      mimeType: "text/plain",
      via: "text",
    });
  const HEADER = "# log.txt\n\n**Type:** Text file\n**Location:** ~/Docs/log.txt\n\n---\n\n";

  test("exactly the document size is one document, byte for byte", () => {
    const text = "x".repeat(FILE_PART_CHARS);
    const { docs, contentHash } = one(txt(), text, undefined);
    expect(docs).toHaveLength(1);
    expect(docs[0]!.content).toBe(`${HEADER}${text}`);
    expect(docs[0]!.continuation).toEqual({ of: docs[0]!.externalId, part: 1, parts: 1 });
    expect(contentHash).toBe(computeContentHash(`${HEADER}${text}`));
  });

  test("an empty text is one document that is only its heading", () => {
    const { docs } = one(txt(), "", undefined);
    expect(docs).toHaveLength(1);
    expect(docs[0]!.content).toBe(HEADER);
  });

  test("one character over, with no line break anywhere, is two documents holding all of it", () => {
    const text = "x".repeat(FILE_PART_CHARS + 1);
    const { docs, contentHash } = one(txt(), text, { ocr: true });
    expect(docs.map((d) => d.externalId)).toEqual(["file:1", "file:1#part-2"]);
    expect(docs.map((d) => d.title)).toEqual(["log.txt", "log.txt (part 2 of 2)"]);
    expect(docs.map(bodyOf).join("")).toBe(text);
    expect(docs[1]!.content.startsWith("# log.txt (part 2 of 2)\n\n**Type:** Text file\n")).toBe(
      true,
    );
    for (const doc of docs) {
      expect(bodyOf(doc).length).toBeLessThanOrEqual(FILE_PART_CHARS);
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
      expect(doc.contentHash).toBe(computeContentHash(doc.content));
      expect(doc.metadata.tags).toEqual(["Docs"]);
      expect(doc.metadata.extra).toMatchObject({ ocr: true, path: "~/Docs/log.txt" });
    }
    expect(docs[0]!.metadata.lowSignal).toBeUndefined();
    // The whole text's hash sits on the first document only.
    expect(docs[0]!.extractedContentHash).toBe(computeContentHash(text));
    expect(docs[1]!.extractedContentHash).toBeUndefined();
    // The file's own hash covers every document.
    expect(contentHash).not.toBe(docs[0]!.contentHash);
    const edited = one(txt(), `${text.slice(0, -1)}y`, { ocr: true });
    expect(edited.docs[0]!.contentHash).toBe(docs[0]!.contentHash);
    expect(edited.contentHash).not.toBe(contentHash);
  });

  test("a text of lines is cut at a line end, and nothing but the break is left out", () => {
    const line = "2026-01-05 09:00:00 worker started and found nothing to do\n";
    const text = line.repeat(Math.ceil((FILE_PART_CHARS * 2.5) / line.length));
    const { docs } = one(txt(), text, undefined);
    expect(docs).toHaveLength(3);
    for (const doc of docs.slice(0, -1)) expect(bodyOf(doc).endsWith("nothing to do")).toBe(true);
    for (const doc of docs.slice(1)) expect(bodyOf(doc).startsWith("2026-01-05")).toBe(true);
    expect(docs.map(bodyOf).join("\n")).toBe(text);
  });

  test("a cut never lands inside a character outside the basic plane", () => {
    const text = `${"x".repeat(FILE_PART_CHARS - 1)}${"\u{1F600}".repeat(6)}`;
    const { docs } = one(txt(), text, undefined);
    expect(docs).toHaveLength(2);
    expect(docs.map(bodyOf).join("")).toBe(text);
    for (const doc of docs) {
      const body = bodyOf(doc);
      const first = body.charCodeAt(0);
      const last = body.charCodeAt(body.length - 1);
      expect(first >= 0xdc00 && first <= 0xdfff).toBe(false);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
  });

  test("a text whose OCR did not finish says it is only part of the file", () => {
    const state = (extra: Record<string, unknown> | undefined) =>
      one(txt(), "Floor plan, page 1", extra).docs[0]!.metadata.contentState;
    expect(state({ ocrIncomplete: true })).toBe("partial");
    expect(state({ ocr: true })).toBeUndefined();
  });

  test("a short tail of spaces is its own low-signal document only when it holds no text", () => {
    const { docs } = one(txt(), `${"x".repeat(FILE_PART_CHARS)} tail`, undefined);
    expect(docs).toHaveLength(2);
    expect(docs[0]!.metadata.lowSignal).toBeUndefined();
    expect(docs[1]!.metadata.lowSignal).toBe(true);
  });
});
