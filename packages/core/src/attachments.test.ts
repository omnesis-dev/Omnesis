// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, test, expect } from "vitest";
import { documentContinuationProblem } from "@omnesis/types";
import {
  resolveAttachmentConfig,
  shouldExtractAttachment,
  resolveEffectiveMimeType,
  formatAttachmentMarkers,
  deriveAttachmentStableId,
  assignAttachmentSeqs,
  attachmentDocumentIds,
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  describeChatPicture,
  describeMessagePicture,
  isDecorativePicture,
  isPictureMimeType,
  isRepeatableDecoration,
  isInlineDecorationImage,
  isShownInline,
  isTrivialExtraction,
  ATTACHMENT_PART_CHARS,
  DEFAULT_MAX_SIZE_BYTES,
  DEFAULT_ATTACHMENT_TYPES,
  STT_AUDIO_TYPES,
  DEFAULT_MAX_TEXT_LENGTH,
} from "./attachments.js";
import { computeContentHash } from "./utils.js";
import { ProviderId, SourceId } from "./ids.js";
import type { DocumentInput } from "./document.js";

/** The one document of an attachment whose text fits one. */
function buildAttachmentDocument(
  ...args: Parameters<typeof buildAttachmentDocuments>
): DocumentInput {
  const documents = buildAttachmentDocuments(...args);
  expect(documents).toHaveLength(1);
  expect(documents[0]!.continuation).toEqual({ of: documents[0]!.externalId, part: 1, parts: 1 });
  return documents[0]!;
}

describe("resolveEffectiveMimeType", () => {
  const PKPASS = "application/vnd.apple.pkpass";

  test("recovers a .pkpass delivered as application/octet-stream", () => {
    expect(resolveEffectiveMimeType("ticket.pkpass", "application/octet-stream")).toBe(PKPASS);
  });

  test("recovers a .pkpasses bundle delivered as octet-stream", () => {
    expect(resolveEffectiveMimeType("trip.pkpasses", "application/octet-stream")).toBe(
      "application/vnd.apple.pkpasses",
    );
  });

  test("recovers audio delivered without a type", () => {
    expect(resolveEffectiveMimeType("voice-note.caf", "")).toBe("audio/x-caf");
    expect(resolveEffectiveMimeType("memo.m4a", "application/octet-stream")).toBe("audio/x-m4a");
  });

  test("gives a recording the usual name of its type", () => {
    for (const [reported, usual] of [
      ["audio/x-wav", "audio/wav"],
      ["Audio/X-WAV; name=voicemail.wav", "audio/wav"],
      ["audio/mp3", "audio/mpeg"],
      ["audio/m4a", "audio/mp4"],
      ["audio/x-flac", "audio/flac"],
      ["application/ogg", "audio/ogg"],
    ]) {
      const resolved = resolveEffectiveMimeType("voicemail", reported);
      expect(resolved).toBe(usual);
      expect(STT_AUDIO_TYPES).toContain(resolved);
    }
    expect(resolveEffectiveMimeType("take.flac", "")).toBe("audio/flac");
    // Nothing is lost of a type already under its usual name.
    expect(resolveEffectiveMimeType("note.ogg", "audio/ogg; codecs=opus")).toBe(
      "audio/ogg; codecs=opus",
    );
  });

  test("recovers PDF / Office delivered as octet-stream", () => {
    expect(resolveEffectiveMimeType("report.pdf", "application/octet-stream")).toBe(
      "application/pdf",
    );
    expect(resolveEffectiveMimeType("q3.docx", "application/octet-stream")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
  });

  test("recovers legacy Office / OpenDocument / RTF delivered as octet-stream", () => {
    expect(resolveEffectiveMimeType("memo.doc", "application/octet-stream")).toBe(
      "application/msword",
    );
    expect(resolveEffectiveMimeType("ledger.xls", "application/octet-stream")).toBe(
      "application/vnd.ms-excel",
    );
    expect(resolveEffectiveMimeType("slides.ppt", "application/octet-stream")).toBe(
      "application/vnd.ms-powerpoint",
    );
    expect(resolveEffectiveMimeType("brief.odt", "application/octet-stream")).toBe(
      "application/vnd.oasis.opendocument.text",
    );
    expect(resolveEffectiveMimeType("budget.ods", "application/octet-stream")).toBe(
      "application/vnd.oasis.opendocument.spreadsheet",
    );
    expect(resolveEffectiveMimeType("deck.odp", "application/octet-stream")).toBe(
      "application/vnd.oasis.opendocument.presentation",
    );
    expect(resolveEffectiveMimeType("notice.rtf", "application/octet-stream")).toBe(
      "application/rtf",
    );
  });

  test("recovers from an empty / missing reported type", () => {
    expect(resolveEffectiveMimeType("ticket.pkpass", "")).toBe(PKPASS);
    expect(resolveEffectiveMimeType("ticket.pkpass", undefined)).toBe(PKPASS);
    expect(resolveEffectiveMimeType("ticket.pkpass", null)).toBe(PKPASS);
  });

  test("treats application/zip variants as generic (pkpass is a zip)", () => {
    expect(resolveEffectiveMimeType("ticket.pkpass", "application/zip")).toBe(PKPASS);
    expect(resolveEffectiveMimeType("ticket.pkpass", "application/x-zip-compressed")).toBe(PKPASS);
  });

  test("strips MIME parameters before the generic check", () => {
    expect(resolveEffectiveMimeType("ticket.pkpass", "application/octet-stream; name=ticket")).toBe(
      PKPASS,
    );
  });

  test("is case-insensitive on the extension", () => {
    expect(resolveEffectiveMimeType("TICKET.PKPASS", "application/octet-stream")).toBe(PKPASS);
  });

  test("uses the last extension of a multi-dot filename", () => {
    expect(resolveEffectiveMimeType("my.boarding.pass.pkpass", "application/octet-stream")).toBe(
      PKPASS,
    );
  });

  test("trusts a specific reported type over the extension", () => {
    // A real PDF that merely has a misleading name keeps its declared type.
    expect(resolveEffectiveMimeType("weird.pkpass", "application/pdf")).toBe("application/pdf");
  });

  test("leaves an unknown extension as the reported generic type", () => {
    expect(resolveEffectiveMimeType("archive.xyz", "application/octet-stream")).toBe(
      "application/octet-stream",
    );
  });

  test("an adversarial prototype-chain 'extension' does not leak a non-string", () => {
    // A plain object lookup for these inherited keys returns the Object
    // constructor / prototype / a method — all truthy non-strings. The helper
    // must ignore them and keep returning the reported string type.
    for (const ext of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
      const result = resolveEffectiveMimeType(`evil.${ext}`, "application/octet-stream");
      expect(typeof result).toBe("string");
      expect(result).toBe("application/octet-stream");
    }
  });

  test("leaves a generic type with no extension untouched", () => {
    expect(resolveEffectiveMimeType("noextension", "application/octet-stream")).toBe(
      "application/octet-stream",
    );
    expect(resolveEffectiveMimeType(undefined, "application/octet-stream")).toBe(
      "application/octet-stream",
    );
    expect(resolveEffectiveMimeType(null, "application/octet-stream")).toBe(
      "application/octet-stream",
    );
  });

  test("recovers an octet-stream image (routes to OCR)", () => {
    expect(resolveEffectiveMimeType("scan.jpg", "application/octet-stream")).toBe("image/jpeg");
  });

  test("the recovered type is in the default allow-list (so the gate accepts it)", () => {
    const config = {
      enabled: true,
      maxSizeBytes: DEFAULT_MAX_SIZE_BYTES,
      allowedTypes: DEFAULT_ATTACHMENT_TYPES,
      maxTextLength: DEFAULT_MAX_TEXT_LENGTH,
    };
    // The end-to-end contract: octet-stream .pkpass → recovered → gate extracts.
    const effective = resolveEffectiveMimeType("ticket.pkpass", "application/octet-stream");
    expect(shouldExtractAttachment(effective, 31_270, config)).toEqual({ extract: true });
    // …whereas the raw octet-stream would have been excluded (the bug we fixed).
    expect(shouldExtractAttachment("application/octet-stream", 31_270, config)).toEqual({
      extract: false,
      reason: "type-excluded",
    });
  });
});

describe("resolveAttachmentConfig", () => {
  test("default is disabled when no sourceConfig and no defaults", () => {
    expect(resolveAttachmentConfig().enabled).toBe(false);
    expect(resolveAttachmentConfig({}).enabled).toBe(false);
  });

  test("defaults.defaultEnabled flips the default to true when sourceConfig leaves it unset", () => {
    expect(resolveAttachmentConfig(undefined, { defaultEnabled: true }).enabled).toBe(true);
    expect(resolveAttachmentConfig({}, { defaultEnabled: true }).enabled).toBe(true);
  });

  test("explicit extractAttachments wins over defaultEnabled (opt-out works)", () => {
    expect(
      resolveAttachmentConfig({ extractAttachments: false }, { defaultEnabled: true }).enabled,
    ).toBe(false);
  });

  test("explicit extractAttachments: true is preserved when no defaults are passed", () => {
    expect(resolveAttachmentConfig({ extractAttachments: true }).enabled).toBe(true);
  });

  describe("OCR image types", () => {
    test("image types are included in the default allow-list", () => {
      const types = resolveAttachmentConfig().allowedTypes;
      expect(types).toContain("image/png");
      expect(types).toContain("image/jpeg");
      expect(types).toContain("image/heic");
      // The original document types are still present.
      expect(types).toContain("application/pdf");
    });

    test("an explicit per-source attachmentTypes always wins over the image defaults", () => {
      const types = resolveAttachmentConfig({ attachmentTypes: ["application/pdf"] }).allowedTypes;
      expect(types).toEqual(["application/pdf"]);
    });
  });

  describe("STT audio-type gating", () => {
    test("audio types are excluded by default (includeAudioTypes unset)", () => {
      const types = resolveAttachmentConfig(undefined, { defaultEnabled: true }).allowedTypes;
      for (const audio of STT_AUDIO_TYPES) expect(types).not.toContain(audio);
    });

    test("audio types join the allow-list when includeAudioTypes is set", () => {
      const types = resolveAttachmentConfig(undefined, {
        defaultEnabled: true,
        includeAudioTypes: true,
      }).allowedTypes;
      expect(types).toContain("audio/mpeg");
      expect(types).toContain("audio/mp4");
      expect(types).toContain("audio/wav");
      // The original document types are still present.
      expect(types).toContain("application/pdf");
    });

    test("audio types compose with the image defaults when includeAudioTypes is set", () => {
      const types = resolveAttachmentConfig(undefined, { includeAudioTypes: true }).allowedTypes;
      expect(types).toContain("audio/ogg");
      expect(types).toContain("image/png");
      expect(types).toContain("application/pdf");
    });

    test("an explicit per-source attachmentTypes always wins, even with includeAudioTypes", () => {
      const types = resolveAttachmentConfig(
        { attachmentTypes: ["application/pdf"] },
        { includeAudioTypes: true },
      ).allowedTypes;
      expect(types).toEqual(["application/pdf"]);
    });
  });
});

describe("shouldExtractAttachment", () => {
  const config = {
    enabled: true,
    maxSizeBytes: DEFAULT_MAX_SIZE_BYTES,
    allowedTypes: DEFAULT_ATTACHMENT_TYPES,
    maxTextLength: DEFAULT_MAX_TEXT_LENGTH,
  };

  test("extracts a normal in-bounds PDF", () => {
    expect(shouldExtractAttachment("application/pdf", 12_345, config)).toEqual({ extract: true });
  });

  test("matches allowed types after stripping MIME parameters", () => {
    expect(shouldExtractAttachment("text/rtf; charset=us-ascii", 12_345, config)).toEqual({
      extract: true,
    });
    expect(shouldExtractAttachment("APPLICATION/MSWORD; name=brief.doc", 12_345, config)).toEqual({
      extract: true,
    });
  });

  test("type-excluded wins over size-unknown when both apply", () => {
    expect(shouldExtractAttachment("video/mp4", null, config)).toEqual({
      extract: false,
      reason: "type-excluded",
    });
  });

  test("size === null returns size-unknown (does NOT silently bypass max-size guard)", () => {
    expect(shouldExtractAttachment("application/pdf", null, config)).toEqual({
      extract: false,
      reason: "size-unknown",
    });
  });

  test("size === 0 is treated as a real (zero-byte) attachment, not unknown", () => {
    expect(shouldExtractAttachment("application/pdf", 0, config)).toEqual({ extract: true });
  });

  test("size > maxSizeBytes is too-large", () => {
    expect(shouldExtractAttachment("application/pdf", DEFAULT_MAX_SIZE_BYTES + 1, config)).toEqual({
      extract: false,
      reason: "too-large",
    });
  });

  test("Apple Wallet pass types are in the default allow-list (get downloaded)", () => {
    expect(DEFAULT_ATTACHMENT_TYPES).toContain("application/vnd.apple.pkpass");
    expect(DEFAULT_ATTACHMENT_TYPES).toContain("application/vnd.apple.pkpasses");
    expect(shouldExtractAttachment("application/vnd.apple.pkpass", 4_096, config)).toEqual({
      extract: true,
    });
    expect(shouldExtractAttachment("application/vnd.apple.pkpasses", 8_192, config)).toEqual({
      extract: true,
    });
  });

  test("legacy Office / OpenDocument / RTF types are in the default allow-list", () => {
    for (const type of [
      "application/msword",
      "application/vnd.ms-excel",
      "application/x-msexcel",
      "application/vnd.ms-powerpoint",
      "application/vnd.oasis.opendocument.text",
      "application/vnd.oasis.opendocument.spreadsheet",
      "application/vnd.oasis.opendocument.presentation",
      "application/rtf",
      "text/rtf",
    ]) {
      expect(DEFAULT_ATTACHMENT_TYPES).toContain(type);
      expect(shouldExtractAttachment(type, 4_096, config)).toEqual({ extract: true });
    }
  });
});

describe("formatAttachmentMarkers", () => {
  test("renders 'unknown size' for null size", () => {
    const out = formatAttachmentMarkers([
      {
        filename: "report.pdf",
        mimeType: "application/pdf",
        size: null,
        extracted: false,
        reason: "size-unknown",
      },
    ]);
    expect(out).toContain("report.pdf");
    expect(out).toContain("unknown size");
  });

  test("renders human-readable byte counts when size is known", () => {
    const out = formatAttachmentMarkers([
      { filename: "tiny.txt", mimeType: "text/plain", size: 500, extracted: true },
      { filename: "huge.pdf", mimeType: "application/pdf", size: 5_242_880, extracted: true },
    ]);
    expect(out).toContain("500B");
    expect(out).toContain("5.0MB");
  });

  test("labels legacy Office / OpenDocument / RTF attachments without raw MIME strings", () => {
    const out = formatAttachmentMarkers([
      { filename: "memo.doc", mimeType: "application/msword", size: 1024, extracted: true },
      {
        filename: "sheet.ods",
        mimeType: "application/vnd.oasis.opendocument.spreadsheet",
        size: 2048,
        extracted: true,
      },
      { filename: "notice.rtf", mimeType: "application/rtf", size: 512, extracted: true },
    ]);

    expect(out).toContain("memo.doc (DOC, 1KB)");
    expect(out).toContain("sheet.ods (ODS, 2KB)");
    expect(out).toContain("notice.rtf (RTF, 512B)");
    expect(out).not.toContain("application/vnd.oasis");
  });
});

describe("deriveAttachmentStableId", () => {
  test("same inputs produce the same id (stability across re-syncs)", () => {
    const a = deriveAttachmentStableId("report.pdf", 12_345, "application/pdf");
    const b = deriveAttachmentStableId("report.pdf", 12_345, "application/pdf");
    expect(a).toBe(b);
  });

  test("id is independent of source-supplied attachmentId (the whole point of the stable id)", () => {
    // Old scheme used Gmail's attachmentId in the externalId. New scheme
    // doesn't take it as input at all — so two calls "from different sync
    // runs" return the same id even when the surrounding context changes.
    const id1 = deriveAttachmentStableId("statement.pdf", 100_000, "application/pdf");
    const id2 = deriveAttachmentStableId("statement.pdf", 100_000, "application/pdf");
    expect(id1).toBe(id2);
  });

  test("differs when filename differs", () => {
    const a = deriveAttachmentStableId("a.pdf", 1000, "application/pdf");
    const b = deriveAttachmentStableId("b.pdf", 1000, "application/pdf");
    expect(a).not.toBe(b);
  });

  test("differs when size differs", () => {
    const a = deriveAttachmentStableId("file.pdf", 1000, "application/pdf");
    const b = deriveAttachmentStableId("file.pdf", 1001, "application/pdf");
    expect(a).not.toBe(b);
  });

  test("differs when mimeType differs", () => {
    const a = deriveAttachmentStableId("report", 500, "application/pdf");
    const b = deriveAttachmentStableId("report", 500, "text/plain");
    expect(a).not.toBe(b);
  });

  test("seq=0 is the bare base id (no suffix)", () => {
    const id = deriveAttachmentStableId("a.pdf", 1, "application/pdf", 0);
    expect(id).not.toMatch(/:/);
  });

  test("seq>0 appends ':N' for collision disambiguation", () => {
    const base = deriveAttachmentStableId("a.pdf", 1, "application/pdf", 0);
    const dup1 = deriveAttachmentStableId("a.pdf", 1, "application/pdf", 1);
    const dup2 = deriveAttachmentStableId("a.pdf", 1, "application/pdf", 2);
    expect(dup1).toBe(`${base}:1`);
    expect(dup2).toBe(`${base}:2`);
  });

  test("null size is allowed and is distinct from a numeric size", () => {
    const withSize = deriveAttachmentStableId("a.pdf", 1000, "application/pdf");
    const withoutSize = deriveAttachmentStableId("a.pdf", null, "application/pdf");
    expect(withSize).not.toBe(withoutSize);
  });

  test("output is 16 hex chars (or 16 + ':N' for seq > 0)", () => {
    const base = deriveAttachmentStableId("a.pdf", 1, "application/pdf");
    expect(base).toMatch(/^[0-9a-f]{16}$/);
    const seq3 = deriveAttachmentStableId("a.pdf", 1, "application/pdf", 3);
    expect(seq3).toMatch(/^[0-9a-f]{16}:3$/);
  });
});

describe("assignAttachmentSeqs", () => {
  // Encodes the previously-implicit "deterministic enumeration" contract
  // on `seq` so a future refactor that changes a source's iteration
  // order can't quietly orphan attachment docs by minting new ids.
  const pick = (it: { f: string; s: number | null; m: string }) => ({
    filename: it.f,
    sizeBytes: it.s,
    mimeType: it.m,
  });

  test("identical input order produces identical ids regardless of source iteration order", () => {
    const items = [
      { f: "report.pdf", s: 1000, m: "application/pdf" },
      { f: "scan.pdf", s: 2000, m: "application/pdf" },
    ];
    const fwd = assignAttachmentSeqs(items, pick).map(({ item, seq }) =>
      deriveAttachmentStableId(item.f, item.s, item.m, seq),
    );
    const rev = assignAttachmentSeqs([...items].reverse(), pick).map(({ item, seq }) =>
      deriveAttachmentStableId(item.f, item.s, item.m, seq),
    );
    expect(new Set(fwd)).toEqual(new Set(rev));
  });

  test("ties get incrementing seqs within their group", () => {
    const items = [
      { f: "scan.pdf", s: 1000, m: "application/pdf" },
      { f: "scan.pdf", s: 1000, m: "application/pdf" },
      { f: "report.pdf", s: 500, m: "application/pdf" },
    ];
    const result = assignAttachmentSeqs(items, pick);
    const scans = result.filter((r) => r.item.f === "scan.pdf");
    expect(scans.map((s) => s.seq).sort()).toEqual([0, 1]);
    const reports = result.filter((r) => r.item.f === "report.pdf");
    expect(reports.map((r) => r.seq)).toEqual([0]);
  });

  test("tieBreaker disambiguates within a tie group", () => {
    const items = [
      { f: "scan.pdf", s: 1000, m: "application/pdf", id: "B" },
      { f: "scan.pdf", s: 1000, m: "application/pdf", id: "A" },
    ];
    const fwd = assignAttachmentSeqs(items, pick, (i) => i.id);
    const rev = assignAttachmentSeqs([...items].reverse(), pick, (i) => i.id);
    // Sorted by id → A comes first regardless of insertion order.
    expect(fwd[0].item.id).toBe("A");
    expect(rev[0].item.id).toBe("A");
  });
});

describe("isTrivialExtraction", () => {
  // The case this predicate exists for: a signature logo OCR'd down to a few
  // stray characters, arriving again with every message from a correspondent.
  test.each([
    ["", "empty"],
    ["   \n  ", "whitespace only"],
    ["Q", "one stray character"],
    ["Logo", "one word"],
    ["Stellar Sound", "a two-word wordmark"],
  ])("treats %j as trivial (%s)", (text) => {
    expect(isTrivialExtraction(text)).toBe(true);
  });

  // Anything carrying a number, an address, or a link is the whole reason
  // attachments are indexed — brevity must never override that.
  test.each([
    ["Invoice 4417 due 2026-08-30", "a short invoice line"],
    ["follow us on", "three bare words — given the benefit of the doubt"],
    ["Gate B12", "a boarding-pass fragment"],
    ["contact@example.com", "an email address"],
    ["https://example.com/terms", "a URL"],
    [
      "This agreement is entered into between the parties named below and takes effect on signature.",
      "a sentence of prose",
    ],
  ])("treats %j as content (%s)", (text) => {
    expect(isTrivialExtraction(text)).toBe(false);
  });

  test("a dense unspaced script counts as content despite tokenizing as one word", () => {
    // Scripts that do not space their words would otherwise read as a
    // single-token logo. The letter-count guard is what prevents that.
    expect(
      isTrivialExtraction(
        "\u3053\u308c\u306f\u5951\u7d04\u66f8\u3067\u3059\u3002\u7f72\u540d\u3057\u3066\u304f\u3060\u3055\u3044\u3002\u3053\u306e\u6587\u66f8\u306f\u91cd\u8981\u3067\u3059\u304b\u3089\u5fdd\u305a\u8aad\u3093\u3067\u304f\u3060\u3055\u3044",
      ),
    ).toBe(false);
  });

  test("thirty letters are content and twenty-nine in one word are not", () => {
    expect(isTrivialExtraction("q".repeat(29))).toBe(true);
    expect(isTrivialExtraction("q".repeat(30))).toBe(false);
    expect(isTrivialExtraction(`${"q".repeat(29)} !`)).toBe(true);
  });

  test("three words are content and two are not, however they are separated", () => {
    expect(isTrivialExtraction("logo - mark")).toBe(true);
    expect(isTrivialExtraction("logo - mark - here")).toBe(false);
    // Single letters are not words.
    expect(isTrivialExtraction("logo a b c d mark")).toBe(true);
  });

  test("a long run of letters is content and a long run of punctuation is not", () => {
    expect(isTrivialExtraction("y".repeat(ATTACHMENT_PART_CHARS))).toBe(false);
    expect(isTrivialExtraction(`${"-".repeat(ATTACHMENT_PART_CHARS)} logo mark`)).toBe(true);
  });
});

describe("buildAttachmentDocuments, a text that fits one document", () => {
  const parent: DocumentInput = {
    providerId: ProviderId("google:test@example.com"),
    sourceId: SourceId("gmail:test@example.com"),
    externalId: "msg-abc123",
    title: "Test email",
    content: "body",
    contentHash: "deadbeef",
    metadata: {
      sourceUrl: "https://mail.google.com/mail/#inbox/msg-abc123",
      appUrl: "googlegmail:///co?messageId=msg-abc123",
      documentType: "email",
      people: [{ role: "sender", name: "Alice", emails: ["alice@example.com"] }],
    },
    sourceCreatedAt: "2026-01-01T00:00:00Z",
    sourceUpdatedAt: "2026-01-01T00:00:00Z",
  };
  const result = { text: "extracted PDF text", truncated: false };

  test("a trivially-extracted attachment carries the lowSignal marker", () => {
    const doc = buildAttachmentDocument(
      parent,
      "image001.png",
      { text: "Logo", truncated: false },
      { mimeType: "image/png", sizeBytes: 900 },
    );
    expect(doc.metadata.lowSignal).toBe(true);
  });

  test("an attachment with real content omits the marker entirely", () => {
    // Omitted rather than `false` — the marker's stated contract.
    const doc = buildAttachmentDocument(parent, "report.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1234,
    });
    expect("lowSignal" in doc.metadata).toBe(false);
  });

  test("externalId follows <parent>/att/<stable-id> shape", () => {
    const doc = buildAttachmentDocument(parent, "report.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1234,
    });
    expect(doc.externalId).toMatch(/^msg-abc123\/att\/[0-9a-f]{16}$/);
  });

  test("re-sync (same attachment, same parent) produces the same externalId", () => {
    // Simulates what would happen when Gmail returns the same parent twice
    // with re-issued attachment IDs. The older scheme would create two
    // child docs; under the new scheme, the externalId is stable so the
    // gateway's ON CONFLICT (provider_id, source_id, external_id) upsert
    // collapses them.
    const doc1 = buildAttachmentDocument(parent, "report.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1234,
    });
    const doc2 = buildAttachmentDocument(parent, "report.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1234,
    });
    expect(doc1.externalId).toBe(doc2.externalId);
  });

  test("collision in same parent (seq) produces distinct externalIds", () => {
    const a = buildAttachmentDocument(parent, "scan.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1000,
      seq: 0,
    });
    const b = buildAttachmentDocument(parent, "scan.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1000,
      seq: 1,
    });
    expect(a.externalId).not.toBe(b.externalId);
    expect(b.externalId.endsWith(":1")).toBe(true);
  });

  test("inherits people and sourceUrl from parent", () => {
    const doc = buildAttachmentDocument(parent, "report.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1234,
    });
    expect(doc.metadata.people).toEqual(parent.metadata.people);
    expect(doc.metadata.sourceUrl).toBe(parent.metadata.sourceUrl);
    expect(doc.metadata.appUrl).toBe(parent.metadata.appUrl);
    expect(doc.metadata.documentType).toBe("attachment");
    expect(doc.metadata.extra?.parentExternalId).toBe(parent.externalId);
  });

  test("an address the parent names by kind is not re-added from the text", () => {
    // The inherited-identity set is what stops an attachment listing its
    // parent's own correspondents again as fresh `mentioned` entries. Read
    // through the older spelling alone it sees nothing to dedupe against, and
    // the sender arrives twice — once inherited, once extracted.
    const byKind: DocumentInput = {
      ...parent,
      metadata: {
        ...parent.metadata,
        people: [
          {
            role: "sender",
            name: "Alice",
            identifiers: [{ kind: "email", value: "alice@example.com" }],
          },
        ],
      },
    };

    const doc = buildAttachmentDocument(
      byKind,
      "report.pdf",
      { text: "write back to alice@example.com when ready", truncated: false },
      { mimeType: "application/pdf", sizeBytes: 1234 },
    );

    const mentioned = (doc.metadata.people ?? []).filter((p) => p.role === "mentioned");
    expect(mentioned).toEqual([]);
  });

  test("without occurredAt both timestamps come from the parent", () => {
    // The single-dated-parent case: one email, one send time, and its
    // attachments were sent with it.
    const doc = buildAttachmentDocument(parent, "report.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1234,
    });
    expect(doc.sourceCreatedAt).toBe(parent.sourceCreatedAt);
    expect(doc.sourceUpdatedAt).toBe(parent.sourceUpdatedAt);
  });

  test("occurredAt dates the attachment instead of the parent", () => {
    const dayParent: DocumentInput = {
      ...parent,
      // A chat day-document: its timestamps bound the day, they do not date
      // any one file sent during it.
      sourceCreatedAt: "2026-03-04T07:15:00.000Z",
      sourceUpdatedAt: "2026-03-04T22:40:00.000Z",
    };
    const doc = buildAttachmentDocument(dayParent, "booking.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1234,
      occurredAt: "2026-03-04T17:58:00.000Z",
    });
    expect(doc.sourceCreatedAt).toBe("2026-03-04T17:58:00.000Z");
    // Pinned to the same instant: a sent file is not edited afterwards, so a
    // later message extending the day must not rewrite this attachment.
    expect(doc.sourceUpdatedAt).toBe("2026-03-04T17:58:00.000Z");
  });

  test("two files sent on the same day keep their relative order", () => {
    // The regression this override exists for: without it both attachments
    // collapse onto the day's first-message time, and nothing downstream can
    // tell which piece of evidence superseded the other.
    const dayParent: DocumentInput = {
      ...parent,
      sourceCreatedAt: "2026-03-04T07:15:00.000Z",
      sourceUpdatedAt: "2026-03-04T22:40:00.000Z",
    };
    const morning = buildAttachmentDocument(dayParent, "first.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1234,
      occurredAt: "2026-03-04T09:02:00.000Z",
    });
    const evening = buildAttachmentDocument(dayParent, "second.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 4321,
      occurredAt: "2026-03-04T17:58:00.000Z",
    });
    expect(morning.sourceCreatedAt < evening.sourceCreatedAt).toBe(true);
    expect(morning.sourceCreatedAt).not.toBe(dayParent.sourceCreatedAt);
  });

  test("occurredAt does not affect the externalId", () => {
    // The stable id is derived from (filename, size, mimeType, seq) only, so
    // re-syncing a day whose bounds shifted still collapses onto one document.
    const a = buildAttachmentDocument(parent, "report.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1234,
    });
    const b = buildAttachmentDocument(parent, "report.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1234,
      occurredAt: "2026-03-04T17:58:00.000Z",
    });
    expect(a.externalId).toBe(b.externalId);
  });

  test("sourceUrl links the attachment instead of the parent", () => {
    const doc = buildAttachmentDocument(parent, "report.pdf", result, {
      mimeType: "application/pdf",
      sizeBytes: 1234,
      sourceUrl: "https://example.com/messages/42",
    });
    expect(doc.metadata.sourceUrl).toBe("https://example.com/messages/42");
    expect(doc.metadata.appUrl).toBe(parent.metadata.appUrl);
  });
});

test("only a small picture, or one shown in a body, may be a repeated signature", () => {
  expect(isRepeatableDecoration({ bytes: 100 * 1024 })).toBe(true);
  expect(isRepeatableDecoration({ bytes: 100 * 1024 + 1 })).toBe(false);
  expect(isRepeatableDecoration({ bytes: 2_000_000, inline: true })).toBe(true);
});

describe("buildMediaAttachmentDocument", () => {
  const parent: DocumentInput = {
    providerId: ProviderId("chat:maya@example.com"),
    sourceId: SourceId("chat:maya@example.com"),
    externalId: "+15550100142:2026-03-04",
    title: "Maya Reeves — 2026-03-04",
    content: "a day of chat",
    contentHash: "cafef00d",
    metadata: {
      sourceUrl: "https://example.com/messages/first",
      documentType: "conversation",
      people: [
        { role: "participant", name: "Maya Reeves", phones: ["+15550100142"] },
        { role: "mentioned", emails: ["jamie@example.com"] },
      ],
    },
    sourceCreatedAt: "2026-03-04T00:00:00.000Z",
    sourceUpdatedAt: "2026-03-04T22:40:00.000Z",
  };
  const meta = {
    mimeType: "image/heic",
    sizeBytes: 2_400_000,
    seq: 0,
    occurredAt: "2026-03-04T08:12:00.000Z",
    sourceUrl: "https://example.com/messages/42",
    description: "Photo sent by +15550100142 (Maya Reeves) on 2026-03-04 at 08:12",
  };

  test("holds its description, low-signal, with no extracted hash", () => {
    const doc = buildMediaAttachmentDocument(parent, "IMG_0001.HEIC", meta);
    expect(doc.content).toBe(meta.description);
    expect(doc.title).toBe("IMG_0001.HEIC");
    expect(doc.metadata.lowSignal).toBe(true);
    expect(doc.metadata.documentType).toBe("attachment");
    // No extracted hash, so two photos described alike never earn a
    // duplicate-content link.
    expect("extractedContentHash" in doc).toBe(false);
    expect(doc.metadata.extra).toEqual({
      parentExternalId: parent.externalId,
      originalFilename: "IMG_0001.HEIC",
      mimeType: "image/heic",
      sizeBytes: 2_400_000,
    });
  });

  test("links and dates the message that carried it", () => {
    const doc = buildMediaAttachmentDocument(parent, "IMG_0001.HEIC", meta);
    expect(doc.metadata.sourceUrl).toBe("https://example.com/messages/42");
    expect(doc.sourceCreatedAt).toBe("2026-03-04T08:12:00.000Z");
    expect(doc.sourceUpdatedAt).toBe("2026-03-04T08:12:00.000Z");
  });

  test("without a sourceUrl it falls back to the parent's link", () => {
    const { sourceUrl: _omitted, ...withoutUrl } = meta;
    const doc = buildMediaAttachmentDocument(parent, "IMG_0001.HEIC", withoutUrl);
    expect(doc.metadata.sourceUrl).toBe(parent.metadata.sourceUrl);
  });

  test("a chat's participants are mentioned, and its own mentions are left out", () => {
    const doc = buildMediaAttachmentDocument(parent, "IMG_0001.HEIC", meta);
    expect(doc.metadata.people).toEqual([
      { role: "mentioned", name: "Maya Reeves", phones: ["+15550100142"] },
    ]);
  });

  test("with keepRoles a chat's participants stay participants", () => {
    const doc = buildMediaAttachmentDocument(parent, "IMG_0001.HEIC", { ...meta, keepRoles: true });
    expect(doc.metadata.people).toEqual([parent.metadata.people![0]]);
  });

  test("whoever sent or wrote the message keeps that role, the rest are mentioned", () => {
    const people: DocumentInput["metadata"]["people"] = [
      { role: "sender", name: "Maya Reeves", emails: ["maya@example.com"] },
      { role: "recipient", emails: ["sarah@example.com"], isSelf: true },
      { role: "recipient", emails: ["lena@example.com"] },
      { role: "mentioned", emails: ["jamie@example.com"] },
    ];
    const mail = { ...parent, metadata: { ...parent.metadata, people } };
    expect(buildMediaAttachmentDocument(mail, "a.jpg", meta).metadata.people).toEqual([
      people[0],
      { ...people[1], role: "mentioned" },
      { ...people[2], role: "mentioned" },
    ]);
    // Text read from the file later gives everybody their role back.
    const read = buildAttachmentDocument(
      mail,
      "a.jpg",
      { text: "Platform 4", truncated: false },
      meta,
    );
    expect(read.metadata.people).toEqual(people.slice(0, 3));
  });

  test("shares its externalId with the text child, so extraction replaces it in place", () => {
    const media = buildMediaAttachmentDocument(parent, "scan.pdf", {
      ...meta,
      mimeType: "application/pdf",
      seq: 1,
    });
    const text = buildAttachmentDocument(
      parent,
      "scan.pdf",
      { text: "Invoice 4417 due 2026-08-30", truncated: false },
      { ...meta, mimeType: "application/pdf", seq: 1 },
    );
    expect(media.externalId).toBe(text.externalId);
    expect(media.externalId).toBe(
      `${parent.externalId}/att/${deriveAttachmentStableId("scan.pdf", 2_400_000, "application/pdf", 1)}`,
    );
    expect(text.metadata.lowSignal).toBeUndefined();
    expect(text.extractedContentHash).toBe(text.contentHash);
  });
});

describe("buildAttachmentDocuments, a text longer than one document carries", () => {
  const parent: DocumentInput = {
    providerId: ProviderId("google:test@example.com"),
    sourceId: SourceId("gmail:test@example.com"),
    externalId: "msg-abc123",
    partitionKey: "inbox",
    title: "Quarterly figures",
    content: "body",
    contentHash: "deadbeef",
    metadata: {
      sourceUrl: "https://mail.example.com/#inbox/msg-abc123",
      appUrl: "examplemail:///co?messageId=msg-abc123",
      documentType: "email",
      people: [
        { role: "sender", name: "Alice", emails: ["alice@example.com"] },
        { role: "mentioned", emails: ["bystander@example.com"] },
      ],
    },
    sourceCreatedAt: "2026-01-01T00:00:00Z",
    sourceUpdatedAt: "2026-01-02T00:00:00Z",
  };
  const meta = { mimeType: "text/plain", sizeBytes: 3_000_000 };
  const baseId = `msg-abc123/att/${deriveAttachmentStableId("export.txt", 3_000_000, "text/plain")}`;
  const build = (text: string, truncated = false): DocumentInput[] =>
    buildAttachmentDocuments(parent, "export.txt", { text, truncated }, meta);

  /** Every part is sound, names the whole, and the parts hold the whole text in order. */
  function expectSoundParts(documents: DocumentInput[], text: string): void {
    expect(documents.length).toBeGreaterThan(1);
    documents.forEach((doc, index) => {
      expect(doc.continuation).toEqual({ of: baseId, part: index + 1, parts: documents.length });
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
      expect(doc.content.length).toBeLessThanOrEqual(ATTACHMENT_PART_CHARS);
      expect(doc.content.length).toBeGreaterThan(0);
      expect(doc.contentHash).toBe(computeContentHash(doc.content));
      // No part begins or ends on half a character.
      expect(doc.content.isWellFormed()).toBe(true);
    });
    expect(documents.map((doc) => doc.externalId)).toEqual(
      attachmentDocumentIds("msg-abc123", baseId.slice("msg-abc123/att/".length), documents.length),
    );
    // Only blank space at a cut is dropped, so the words survive in order.
    expect(
      documents
        .map((doc) => doc.content)
        .join("")
        .replace(/\s/g, ""),
    ).toBe(text.replace(/\s/g, ""));
  }

  test("exactly the part size is one document, byte for byte", () => {
    const text = "x".repeat(ATTACHMENT_PART_CHARS);
    const [only, ...rest] = build(text);
    expect(rest).toEqual([]);
    expect(only!.content).toBe(text);
    expect(only!.externalId).toBe(baseId);
    expect(only!.title).toBe("export.txt");
    expect(only!.continuation).toEqual({ of: baseId, part: 1, parts: 1 });
    expect(only!.extractedContentHash).toBe(only!.contentHash);
  });

  test("one character under the part size is one document", () => {
    const text = "x".repeat(ATTACHMENT_PART_CHARS - 1);
    const documents = build(text);
    expect(documents).toHaveLength(1);
    expect(documents[0]!.content).toBe(text);
  });

  test("one character over the part size continues in a second document", () => {
    const text = "x".repeat(ATTACHMENT_PART_CHARS + 1);
    const documents = build(text);
    expect(documents).toHaveLength(2);
    expect(documents[0]!.content).toBe("x".repeat(ATTACHMENT_PART_CHARS));
    expect(documents[1]!.content).toBe("x");
    expectSoundParts(documents, text);
  });

  test("the first part keeps the child's id and title; later parts say which they are", () => {
    const documents = build("word ".repeat(250_000));
    expect(documents).toHaveLength(3);
    expect(documents.map((doc) => doc.externalId)).toEqual([
      baseId,
      `${baseId}#part-2`,
      `${baseId}#part-3`,
    ]);
    expect(documents.map((doc) => doc.title)).toEqual([
      "export.txt",
      "export.txt (part 2 of 3)",
      "export.txt (part 3 of 3)",
    ]);
  });

  test("a multi-megabyte text with paragraphs is cut at paragraph breaks", () => {
    const paragraph = `${"Row of figures, 1,204.50 and 88%. ".repeat(40)}\n\n`;
    const text = paragraph.repeat(2_500);
    expect(text.length).toBeGreaterThan(3_000_000);
    const documents = build(text);
    expectSoundParts(documents, text);
    for (const doc of documents.slice(0, -1)) {
      expect(doc.content.endsWith("88%.")).toBe(true);
    }
    for (const doc of documents) expect(doc.content.startsWith("Row of figures")).toBe(true);
  });

  test("a text with no line break and no space is cut at the size itself", () => {
    const text = "abcdefghij".repeat(200_000);
    const documents = build(text);
    expect(documents).toHaveLength(Math.ceil(text.length / ATTACHMENT_PART_CHARS));
    expectSoundParts(documents, text);
    expect(documents.map((doc) => doc.content).join("")).toBe(text);
  });

  test("a cut never separates the two halves of an astral character", () => {
    // Every character is two units, and the part size is even: shift by one so
    // the size falls inside a pair at every cut.
    const text = `a${"\u{1F600}".repeat(ATTACHMENT_PART_CHARS)}`;
    const documents = build(text);
    expectSoundParts(documents, text);
    expect(documents.map((doc) => doc.content).join("")).toBe(text);
    expect(documents[0]!.content.length).toBe(ATTACHMENT_PART_CHARS - 1);
  });

  test("right-to-left and CJK text is split without loss", () => {
    const text = `${"\u0645\u0631\u062d\u0628\u0627 ".repeat(60_000)}${"\u6f22\u5b57".repeat(300_000)}`;
    const documents = build(text);
    expectSoundParts(documents, text);
  });

  test("every part is a child of the message: link, file facts, dates, partition, people", () => {
    const text = "word ".repeat(250_000);
    const documents = buildAttachmentDocuments(
      parent,
      "export.txt",
      { text, truncated: false, pages: 12, extra: { ocr: true, parentExternalId: "spoofed" } },
      { ...meta, occurredAt: "2026-03-04T08:12:00.000Z", sourceUrl: "https://example.com/m/42" },
    );
    expect(documents).toHaveLength(3);
    for (const doc of documents) {
      expect(doc.providerId).toBe(parent.providerId);
      expect(doc.sourceId).toBe(parent.sourceId);
      expect(doc.partitionKey).toBe("inbox");
      expect(doc.metadata.documentType).toBe("attachment");
      expect(doc.metadata.sourceUrl).toBe("https://example.com/m/42");
      expect(doc.metadata.appUrl).toBe(parent.metadata.appUrl);
      expect(doc.metadata.lowSignal).toBeUndefined();
      expect(doc.metadata.extra).toEqual({
        ocr: true,
        parentExternalId: "msg-abc123",
        originalFilename: "export.txt",
        mimeType: "text/plain",
        sizeBytes: 3_000_000,
        pages: 12,
        truncated: false,
      });
      expect(doc.sourceCreatedAt).toBe("2026-03-04T08:12:00.000Z");
      expect(doc.sourceUpdatedAt).toBe("2026-03-04T08:12:00.000Z");
      // The sender came with the file; the message's own mentions did not.
      expect(doc.metadata.people).toEqual([parent.metadata.people![0]]);
    }
  });

  test("the whole text's hash sits on the first part only", () => {
    const text = "word ".repeat(250_000);
    const documents = build(text);
    expect(documents[0]!.extractedContentHash).toBe(computeContentHash(text));
    expect(documents[0]!.extractedContentHash).not.toBe(documents[0]!.contentHash);
    for (const doc of documents.slice(1)) expect(doc.extractedContentHash).toBeUndefined();
  });

  test("a mention belongs to the part whose text holds it", () => {
    const filler = "word ".repeat(120_000);
    const text = `${filler}ask early@example.com\n\n${filler}ask late@example.org\n\n${filler}`;
    const documents = build(text);
    expect(documents.length).toBeGreaterThan(2);
    const mentionsOf = (doc: DocumentInput): string[] =>
      (doc.metadata.people ?? [])
        .filter((person) => person.role === "mentioned")
        .flatMap((person) => person.emails ?? []);
    const holding = (address: string): DocumentInput[] =>
      documents.filter((doc) => doc.content.includes(address));
    expect(holding("early@example.com")).toHaveLength(1);
    expect(holding("late@example.org")).toHaveLength(1);
    for (const doc of documents) {
      const expected = ["early@example.com", "late@example.org"].filter((address) =>
        doc.content.includes(address),
      );
      expect(mentionsOf(doc)).toEqual(expected);
    }
  });

  test("a short last part with a few bare words is low signal on its own", () => {
    const text = `${"x".repeat(ATTACHMENT_PART_CHARS - 1)} the end`;
    const documents = build(text);
    expect(documents).toHaveLength(2);
    expect(documents[1]!.content).toBe("the end");
    expect(documents[0]!.metadata.lowSignal).toBeUndefined();
    expect(documents[1]!.metadata.lowSignal).toBe(true);
  });

  test("an extraction cut at the ceiling says so on every part", () => {
    const documents = build("word ".repeat(250_000), true);
    expect(documents).toHaveLength(3);
    for (const doc of documents) {
      expect((doc.metadata.extra as Record<string, unknown>).truncated).toBe(true);
    }
  });

  test("the part count follows the text as it grows and shrinks", () => {
    const sized = (chars: number): number => build("x".repeat(chars)).length;
    expect(sized(ATTACHMENT_PART_CHARS * 3)).toBe(3);
    expect(sized(ATTACHMENT_PART_CHARS * 3 + 1)).toBe(4);
    expect(sized(ATTACHMENT_PART_CHARS * 2)).toBe(2);
    expect(sized(ATTACHMENT_PART_CHARS)).toBe(1);
    expect(sized(1)).toBe(1);
  });

  test("a long text that is all blank space makes one blank document, not one per piece", () => {
    const documents = build(" \n".repeat(ATTACHMENT_PART_CHARS));
    expect(documents).toHaveLength(1);
    expect(documents[0]!.content.trim()).toBe("");
    expect(documents[0]!.externalId).toBe(baseId);
    expect(documents[0]!.continuation).toEqual({ of: baseId, part: 1, parts: 1 });
    expect(documents[0]!.metadata.lowSignal).toBe(true);
  });

  test("the default ceiling's worth of text splits into well under the part limit", () => {
    const text = "0123456789abcdef".repeat(DEFAULT_MAX_TEXT_LENGTH / 16);
    expect(text.length).toBe(DEFAULT_MAX_TEXT_LENGTH);
    const documents = build(text);
    expect(documents).toHaveLength(Math.ceil(DEFAULT_MAX_TEXT_LENGTH / ATTACHMENT_PART_CHARS));
    expect(documents.at(-1)!.continuation).toEqual({ of: baseId, part: 66, parts: 66 });
    expect(documents.reduce((total, doc) => total + doc.content.length, 0)).toBe(text.length);
  });

  test("a text past what a thousand parts can hold is cut there and marked", () => {
    // Half a part per piece is the least a cut leaves, so this is the most
    // that can never need more than a thousand parts.
    const ceiling = (ATTACHMENT_PART_CHARS / 2) * 1_000;
    // The last unit under the ceiling is the first half of a pair.
    const text = `${"y".repeat(ceiling - 1)}\u{1F600}tail`;
    const documents = build(text);
    expect(documents.length).toBeLessThanOrEqual(1_000);
    expect(documents).toHaveLength(ceiling / ATTACHMENT_PART_CHARS);
    const kept = documents.reduce((total, doc) => total + doc.content.length, 0);
    expect(kept).toBe(ceiling - 1);
    expect(documents.at(-1)!.content.isWellFormed()).toBe(true);
    for (const doc of [documents[0]!, documents.at(-1)!]) {
      expect((doc.metadata.extra as Record<string, unknown>).truncated).toBe(true);
    }
  });
});

describe("an attachment that carries its own id", () => {
  const parent: DocumentInput = {
    providerId: ProviderId("notes:tester@example.com"),
    sourceId: SourceId("notes:tester@example.com"),
    externalId: "note-1",
    title: "Kitchen",
    content: "",
    contentHash: "",
    metadata: {},
    sourceCreatedAt: "2026-01-05T00:00:00.000Z",
    sourceUpdatedAt: "2026-01-05T00:00:00.000Z",
  };
  const meta = { attachmentId: "file-7", mimeType: "application/pdf", sizeBytes: 10 };

  test("is stored under it, whatever its name or size, and described in the same place", () => {
    const read = buildAttachmentDocument(parent, "a.pdf", { text: "A", truncated: false }, meta);
    const renamed = { ...meta, sizeBytes: 20, description: "PDF" };
    expect(read.externalId).toBe("note-1/att/file-7");
    expect(buildMediaAttachmentDocument(parent, "b.pdf", renamed).externalId).toBe(read.externalId);
    expect(read.metadata.extra).not.toHaveProperty("attachmentId");
  });
});

describe("attachmentDocumentIds", () => {
  test("one document unless told the part count", () => {
    expect(attachmentDocumentIds("msg-1", "abcd")).toEqual(["msg-1/att/abcd"]);
    expect(attachmentDocumentIds("msg-1", "abcd", 1)).toEqual(["msg-1/att/abcd"]);
  });

  test("names every part, the tie-broken id included", () => {
    expect(attachmentDocumentIds("msg-1", "abcd:1", 3)).toEqual([
      "msg-1/att/abcd:1",
      "msg-1/att/abcd:1#part-2",
      "msg-1/att/abcd:1#part-3",
    ]);
  });
});

describe("isPictureMimeType", () => {
  test("is a picture made of pixels, whatever its parameters", () => {
    for (const type of ["image/jpeg", "image/heic", "IMAGE/PNG", "image/png; name=a.png"]) {
      expect(isPictureMimeType(type)).toBe(true);
    }
    for (const type of ["image/svg+xml", "application/pdf", "video/mp4", ""]) {
      expect(isPictureMimeType(type)).toBe(false);
    }
  });
});

describe("isDecorativePicture", () => {
  const photo = { bytes: 200_000, width: 1600, height: 1200 };

  test("a photo is not, inside a message's body or outside it", () => {
    expect(isDecorativePicture(photo)).toBe(false);
    expect(isDecorativePicture({ ...photo, inline: true })).toBe(false);
  });

  test.each([
    ["a tracking pixel", { bytes: 43, width: 1, height: 1 }],
    ["a file under five kilobytes, whatever its size", { ...photo, bytes: 5 * 1024 - 1 }],
    ["a picture with no side of 200 pixels", { bytes: 20_000, width: 199, height: 199 }],
    ["a banner under 100 pixels high", { bytes: 20_000, width: 1200, height: 99 }],
    ["anything that plays", { ...photo, animated: true }],
    ["a logo-sized file in a body", { ...photo, bytes: 64 * 1024, inline: true }],
    ["a logo-sized picture in a body", { bytes: 90_000, width: 399, height: 200, inline: true }],
  ])("%s is", (_name, picture) => {
    expect(isDecorativePicture(picture)).toBe(true);
  });

  test("the smallest kept picture, and one nothing could decode, are not", () => {
    expect(isDecorativePicture({ bytes: 5 * 1024, width: 200, height: 100 })).toBe(false);
    expect(isDecorativePicture({ bytes: 20_000 })).toBe(false);
  });
});

describe("isShownInline", () => {
  test("only when the body names the part", () => {
    const html = '<p>Hello</p><img src="cid:Logo01@example.com">';
    expect(isShownInline("<logo01@example.com>", html)).toBe(true);
    expect(isShownInline("photo02@example.com", html)).toBe(false);
    expect(isShownInline(undefined, html)).toBe(false);
    expect(isShownInline("logo01@example.com", undefined)).toBe(false);
  });
});

describe("isInlineDecorationImage", () => {
  const logo = { mimeType: "image/png", size: 4_000 };

  test("a small picture the body shows, by its id or on the service's word", () => {
    const html = '<img src="cid:logo01@example.com">';
    expect(isInlineDecorationImage({ ...logo, contentId: "logo01@example.com" }, html)).toBe(true);
    expect(isInlineDecorationImage({ ...logo, inline: true }, undefined)).toBe(true);
    expect(isInlineDecorationImage({ ...logo, inline: false }, html)).toBe(false);
  });

  test("never a large picture or another kind of file", () => {
    expect(isInlineDecorationImage({ ...logo, size: 900_000, inline: true }, undefined)).toBe(
      false,
    );
    expect(
      isInlineDecorationImage({ mimeType: "application/pdf", size: 10, inline: true }, undefined),
    ).toBe(false);
  });
});

describe("the line that stands for a picture", () => {
  const sent = { chat: "Marathon crew", date: "2026-03-10", time: "09:30" };

  test("in a chat says who sent it, where and when", () => {
    expect(describeChatPicture({ ...sent, isGroup: true, sender: "Maya Reeves" })).toBe(
      "Photo sent by Maya Reeves in Marathon crew on 2026-03-10 at 09:30",
    );
    expect(
      describeChatPicture({ ...sent, chat: "Maya Reeves", isGroup: false, sender: "Maya Reeves" }),
    ).toBe("Photo sent by Maya Reeves on 2026-03-10 at 09:30");
    expect(describeChatPicture({ ...sent, isGroup: true })).toBe(
      "Photo sent by you to Marathon crew on 2026-03-10 at 09:30",
    );
  });

  test("says what was sent when it is a video or a PDF", () => {
    const from = { ...sent, isGroup: false, sender: "Maya Reeves" };
    const line = (mimeType: string) => describeChatPicture({ ...from, mimeType });
    const when = "sent by Maya Reeves on 2026-03-10 at 09:30";
    expect(line("video/quicktime")).toBe(`Video ${when}`);
    expect(line("application/pdf")).toBe(`PDF ${when}`);
    expect(line("image/heic")).toBe(`Photo ${when}`);
  });

  test("videos pass a source's type filter only where stills are saved of them", () => {
    const types = (defaults: Parameters<typeof resolveAttachmentConfig>[1]) =>
      resolveAttachmentConfig(undefined, defaults).allowedTypes;
    expect(types({ defaultEnabled: true })).not.toContain("video/mp4");
    expect(types({ defaultEnabled: true, includeVideoTypes: true })).toContain("video/mp4");
    expect(
      resolveAttachmentConfig({ attachmentTypes: ["application/pdf"] }, { includeVideoTypes: true })
        .allowedTypes,
    ).toEqual(["application/pdf"]);
  });

  test("on a message names it, its people and its day, leaving out what is unknown", () => {
    const parent = (
      over: Pick<DocumentInput, "sourceCreatedAt" | "metadata"> = {
        sourceCreatedAt: "",
        metadata: {},
      },
    ): DocumentInput => ({
      providerId: ProviderId("acme:maya@example.com"),
      sourceId: SourceId("acme-mail:maya@example.com"),
      externalId: "msg-1",
      title: "Garden plans",
      sourceUpdatedAt: "2026-03-10T09:30:00.000Z",
      content: "See attached",
      contentHash: computeContentHash("See attached"),
      ...over,
    });
    expect(describeMessagePicture(parent())).toBe('Picture attached to "Garden plans"');
    expect(describeMessagePicture(parent(), "video/mp4")).toBe('Video attached to "Garden plans"');
    const recipient = (box: string) => ({
      identifiers: [{ kind: "email" as const, value: `${box}@example.org` }],
      role: "recipient" as const,
    });
    expect(
      describeMessagePicture(
        parent({
          sourceCreatedAt: "2026-03-10T09:30:00.000Z",
          metadata: {
            people: [
              { name: "Maya Reeves", role: "sender" },
              ...["a", "b", "c", "d", "e"].map(recipient),
            ],
          },
        }),
      ),
    ).toMatch(
      /^Picture attached to "Garden plans" sent by Maya Reeves to a@example\.org, b@example\.org, c@example\.org and 2 more on 2026-03-10$/u,
    );
  });
});
