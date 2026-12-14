// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { computeContentHash, resolveAttachmentConfig } from "@omnesis/core";
import { documentContinuationProblem, ProviderId, SourceId } from "@omnesis/types";
import { emittedDocumentIds, MAX_BODY_CHARS, normalizeMessage } from "./normalizer.js";
import type { AttachmentExtractFn } from "@omnesis/core";
import type { DocumentInput } from "@omnesis/types";
import type { ParsedMessage } from "./message.js";
import type { MessagePlacement, NormalizeContext } from "./normalizer.js";

const KEY = "0123456789abcdef0123456789abcdef";

function parsed(overrides: Partial<ParsedMessage> = {}): ParsedMessage {
  return {
    subject: "Quarterly report",
    from: [{ name: "Jamie Lopez", address: "jamie.lopez@example.org" }],
    to: [{ name: "Maya Reeves", address: "maya.reeves@example.com" }],
    cc: [],
    bcc: [],
    messageId: "report@example.org",
    references: [],
    date: new Date("2026-03-02T09:30:00Z"),
    text: "The numbers are attached.",
    attachments: [],
    oversized: false,
    ...overrides,
  };
}

const placement: MessagePlacement = {
  key: KEY,
  folders: ["INBOX"],
  sent: false,
  flagged: false,
  answered: false,
  dateMs: Date.parse("2026-03-02T09:30:00Z"),
};

const extract: AttachmentExtractFn = (data) =>
  Promise.resolve({ text: new TextDecoder().decode(data), truncated: false });

function context(extractAttachment?: AttachmentExtractFn): NormalizeContext {
  return {
    sourceId: SourceId("maildir:fixture"),
    providerId: ProviderId("maildir:fixture"),
    attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
    extractAttachment,
  };
}

const HEADER =
  "**From:** Jamie Lopez <jamie.lopez@example.org>\n" +
  "**To:** Maya Reeves <maya.reeves@example.com>\n" +
  "**Date:** 2026-03-02T09:30:00.000Z\n\n---\n\n";

/** The body text a part's content carries, after its heading. */
function bodyOf(doc: DocumentInput): string {
  const at = doc.content.indexOf("\n---\n\n");
  expect(at).toBeGreaterThan(0);
  return doc.content.slice(at + "\n---\n\n".length);
}

function emails(documents: DocumentInput[]): DocumentInput[] {
  return documents.filter((doc) => doc.metadata.documentType === "email");
}

describe("a message whose body fits one document", () => {
  test("is one document, exactly as rendered before bodies could continue", async () => {
    const out = await normalizeMessage(parsed(), placement, context());
    expect(out.parts).toBe(1);
    expect(out.documents).toHaveLength(1);
    const [doc] = out.documents as [DocumentInput];
    expect(doc.externalId).toBe(KEY);
    expect(doc.title).toBe("Quarterly report");
    expect(doc.content).toBe(`# Quarterly report\n\n${HEADER}The numbers are attached.`);
    expect(doc.contentHash).toBe(computeContentHash(doc.content));
    expect("continuation" in doc).toBe(false);
    expect(doc.metadata.extra?.truncated).toBe(false);
  });

  test("a body of exactly the limit stays one document", async () => {
    const text = "x".repeat(MAX_BODY_CHARS);
    const out = await normalizeMessage(parsed({ text }), placement, context());
    expect(out.parts).toBe(1);
    expect(out.documents).toHaveLength(1);
    expect(out.documents[0]!.content).toBe(`# Quarterly report\n\n${HEADER}${text}`);
    expect(out.documents[0]!.continuation).toBeUndefined();
  });

  test("a body one character under the limit stays one document", async () => {
    const text = "x".repeat(MAX_BODY_CHARS - 1);
    const out = await normalizeMessage(parsed({ text }), placement, context());
    expect(out.documents).toHaveLength(1);
    expect(bodyOf(out.documents[0]!)).toBe(text);
  });
});

describe("a message whose body is longer than one document carries", () => {
  test("one character over the limit continues in a second document", async () => {
    const text = "x".repeat(MAX_BODY_CHARS + 1);
    const out = await normalizeMessage(parsed({ text }), placement, context());
    expect(out.parts).toBe(2);
    const [first, second] = out.documents as [DocumentInput, DocumentInput];
    expect(first.externalId).toBe(KEY);
    expect(first.title).toBe("Quarterly report");
    expect(first.continuation).toEqual({ of: KEY, part: 1, parts: 2 });
    expect(bodyOf(first)).toBe("x".repeat(MAX_BODY_CHARS));
    expect(second.externalId).toBe(`${KEY}#part-2`);
    expect(second.title).toBe("Quarterly report (part 2 of 2)");
    expect(second.content).toBe(`# Quarterly report (part 2 of 2)\n\n${HEADER}x`);
    expect(second.continuation).toEqual({ of: KEY, part: 2, parts: 2 });
  });

  test("a three-megabyte body is indexed whole, across complete documents", async () => {
    const line = "Line of the report with figures 1234567890 and words.";
    const lines = Math.ceil((3 * 1024 * 1024) / (line.length + 1));
    const text = Array.from({ length: lines }, () => line).join("\n");
    const out = await normalizeMessage(parsed({ text }), placement, context());
    const docs = out.documents;
    expect(out.parts).toBe(docs.length);
    expect(docs.length).toBe(Math.ceil(text.length / MAX_BODY_CHARS));
    expect(docs.map((doc) => bodyOf(doc)).join("\n")).toBe(text);
    docs.forEach((doc, index) => {
      const part = index + 1;
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
      expect(doc.continuation).toEqual({ of: KEY, part, parts: docs.length });
      expect(doc.contentHash).toBe(computeContentHash(doc.content));
      expect(bodyOf(doc).length).toBeLessThanOrEqual(MAX_BODY_CHARS);
      // Cut at a line end, never inside a line.
      expect(bodyOf(doc).endsWith("words.")).toBe(true);
      expect(doc.title).toBe(
        part === 1 ? "Quarterly report" : `Quarterly report (part ${part} of ${docs.length})`,
      );
      expect(doc.content.startsWith(`# ${doc.title}\n\n${HEADER}`)).toBe(true);
      expect(doc.metadata.documentType).toBe("email");
      expect(doc.metadata.tags).toEqual(["INBOX"]);
      expect(doc.metadata.people).toEqual(docs[0]!.metadata.people);
      expect(doc.metadata.extra?.threadId).toBe("report@example.org");
      expect(doc.metadata.extra?.truncated).toBe(false);
      expect(doc.sourceCreatedAt).toBe("2026-03-02T09:30:00.000Z");
    });
    expect(new Set(docs.map((doc) => doc.externalId)).size).toBe(docs.length);
    expect(new Set(docs.map((doc) => doc.contentHash)).size).toBe(docs.length);
  });

  test("a body without a single line break or space loses nothing", async () => {
    const text = "0123456789".repeat((MAX_BODY_CHARS * 2.5) / 10);
    const out = await normalizeMessage(parsed({ text }), placement, context());
    expect(out.parts).toBe(3);
    expect(out.documents.map((doc) => bodyOf(doc)).join("")).toBe(text);
  });

  test("never cuts an astral character in half, wherever the limit falls on it", async () => {
    for (let lead = 0; lead < 4; lead += 1) {
      const text = `${"a".repeat(MAX_BODY_CHARS - 3 + lead)}${"😀".repeat(8)}${"b".repeat(20)}`;
      const out = await normalizeMessage(parsed({ text }), placement, context());
      const bodies = out.documents.map((doc) => bodyOf(doc));
      expect(bodies).toHaveLength(2);
      expect(bodies.join("")).toBe(text);
      for (const body of bodies) {
        expect(/[\ud800-\udbff]$/.test(body)).toBe(false);
        expect(/^[\udc00-\udfff]/.test(body)).toBe(false);
      }
    }
  });

  test("an HTML-only body continues the same way", async () => {
    const paragraph = `<p>${"Paragraph of the newsletter. ".repeat(20)}</p>`;
    const html = `<html><body>${paragraph.repeat(1_500)}</body></html>`;
    const out = await normalizeMessage(parsed({ text: undefined, html }), placement, context());
    expect(out.parts).toBeGreaterThan(1);
    const sentences = out.documents
      .map((doc) => bodyOf(doc))
      .join("\n\n")
      .match(/Paragraph of the newsletter\./g);
    expect(sentences).toHaveLength(1_500 * 20);
  });

  test("attachments belong to the first part only, and children hang off it", async () => {
    const text = "y".repeat(MAX_BODY_CHARS * 2 + 10);
    const attachment = {
      filename: "figures.txt",
      mimeType: "text/plain",
      size: 7,
      content: new TextEncoder().encode("Figures"),
    };
    const out = await normalizeMessage(
      parsed({ text, attachments: [attachment] }),
      placement,
      context(extract),
    );
    expect(out.parts).toBe(3);
    const parts = emails(out.documents);
    expect(parts).toHaveLength(3);
    expect(parts[0]!.content).toContain("figures.txt");
    expect(parts[0]!.metadata.extra?.attachments).toHaveLength(1);
    for (const later of parts.slice(1)) {
      expect(later.content).not.toContain("figures.txt");
      expect(later.metadata.extra?.attachments).toBeUndefined();
    }
    const children = out.documents.filter((doc) => doc.metadata.documentType === "attachment");
    expect(children).toHaveLength(1);
    expect(children[0]!.metadata.extra?.parentExternalId).toBe(KEY);
    expect(children[0]!.externalId.startsWith(`${KEY}/att/`)).toBe(true);
    expect(children[0]!.continuation).toBeUndefined();
    // Every document the message made, and nothing else, is what the snapshot names.
    expect(emittedDocumentIds(KEY, out).sort()).toEqual(
      out.documents.map((doc) => doc.externalId).sort(),
    );
  });

  test("people named anywhere in the body are found, past the first document too", async () => {
    const text = `${"filler line\n".repeat(MAX_BODY_CHARS / 10)}Ask david.lin@example.io about it.`;
    const out = await normalizeMessage(parsed({ text }), placement, context());
    expect(out.parts).toBeGreaterThan(1);
    for (const doc of out.documents) {
      expect(doc.metadata.people).toContainEqual({
        role: "mentioned",
        emails: ["david.lin@example.io"],
      });
    }
  });

  test("the part count follows the body as it grows and shrinks", async () => {
    const ids = async (length: number): Promise<string[]> => {
      const out = await normalizeMessage(
        parsed({ text: "z".repeat(length) }),
        placement,
        context(),
      );
      expect(emittedDocumentIds(KEY, out)).toEqual(out.documents.map((doc) => doc.externalId));
      return out.documents.map((doc) => doc.externalId);
    };
    expect(await ids(MAX_BODY_CHARS * 2 + 1)).toEqual([KEY, `${KEY}#part-2`, `${KEY}#part-3`]);
    expect(await ids(MAX_BODY_CHARS + 1)).toEqual([KEY, `${KEY}#part-2`]);
    expect(await ids(MAX_BODY_CHARS)).toEqual([KEY]);
  });
});

describe("a file larger than the parse reads", () => {
  test("is marked, and its text still continues instead of being cut", async () => {
    const text = "w".repeat(MAX_BODY_CHARS + 5);
    const out = await normalizeMessage(parsed({ text, oversized: true }), placement, context());
    expect(out.oversized).toBe(true);
    expect(out.parts).toBe(2);
    expect(out.documents.map((doc) => doc.metadata.extra?.truncated)).toEqual([true, true]);
    expect(out.documents.map((doc) => bodyOf(doc)).join("")).toBe(text);
  });
});

describe("emittedDocumentIds", () => {
  test("names one id for a message recorded before bodies could continue", () => {
    expect(emittedDocumentIds(KEY, { attachments: [] })).toEqual([KEY]);
  });

  test("names every part, then every extracted attachment", () => {
    expect(
      emittedDocumentIds(KEY, {
        parts: 3,
        attachments: [
          {
            stableId: "aaa",
            info: { filename: "a.txt", mimeType: "text/plain", size: 1, extracted: true },
          },
          {
            stableId: "bbb",
            info: {
              filename: "b.bin",
              mimeType: "application/octet-stream",
              size: 1,
              extracted: false,
              reason: "type-excluded",
            },
          },
        ],
      }),
    ).toEqual([KEY, `${KEY}#part-2`, `${KEY}#part-3`, `${KEY}/att/aaa`]);
  });
});
