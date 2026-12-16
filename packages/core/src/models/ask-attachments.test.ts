// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  ASK_ATTACHMENT_MAX_BYTES_PER_FILE,
  ASK_ATTACHMENT_MAX_FILES,
  ASK_ATTACHMENT_MAX_TOTAL_BYTES,
  modalityForMimeType,
  openAiAudioFormatForMimeType,
  resolveAskAttachmentCapabilities,
  verifyAttachmentMagicBytes,
} from "./ask-attachments.js";

describe("resolveAskAttachmentCapabilities", () => {
  it("disables attachments when model has no non-text modalities", () => {
    expect(resolveAskAttachmentCapabilities(["text"], "anthropic").enabled).toBe(false);
    expect(resolveAskAttachmentCapabilities(undefined, "http-chat").enabled).toBe(false);
    expect(resolveAskAttachmentCapabilities([], "http-chat").modalities).toEqual([]);
  });

  it("intersects model modalities with verified image-only backend wire capabilities", () => {
    const anthropic = resolveAskAttachmentCapabilities(
      ["text", "image", "pdf", "audio", "video"],
      "anthropic",
    );
    expect(anthropic.enabled).toBe(true);
    expect(anthropic.modalities).toEqual(["image"]);
    expect(anthropic.maxFiles).toBe(ASK_ATTACHMENT_MAX_FILES);
    expect(anthropic.maxBytesPerFile).toBe(ASK_ATTACHMENT_MAX_BYTES_PER_FILE);
    expect(anthropic.maxTotalBytes).toBe(ASK_ATTACHMENT_MAX_TOTAL_BYTES);
    expect(anthropic.acceptMimeTypes).toContain("image/png");
    expect(anthropic.acceptMimeTypes).not.toContain("application/pdf");
    expect(anthropic.acceptMimeTypes).not.toContain("audio/mpeg");

    const httpChat = resolveAskAttachmentCapabilities(
      ["text", "image", "pdf", "audio", "video"],
      "http-chat",
    );
    const httpResponses = resolveAskAttachmentCapabilities(
      ["text", "image", "pdf", "audio", "video"],
      "http-responses",
    );
    expect(httpChat.modalities).toEqual(["image"]);
    expect(httpResponses.modalities).toEqual(["image"]);

    const codex = resolveAskAttachmentCapabilities(["text", "image", "pdf"], "codex");
    expect(codex.modalities).toEqual(["image"]);
  });

  it("returns disabled for unknown backends", () => {
    expect(resolveAskAttachmentCapabilities(["text", "image"], "local").enabled).toBe(false);
  });
});

describe("modalityForMimeType", () => {
  it("normalizes MIME parameters and casing", () => {
    expect(modalityForMimeType("Image/PNG; charset=binary")).toBe("image");
    expect(modalityForMimeType("application/pdf")).toBe("pdf");
    expect(modalityForMimeType("audio/wav")).toBe("audio");
    expect(modalityForMimeType("video/mp4")).toBe("video");
    expect(modalityForMimeType("application/octet-stream")).toBeNull();
  });
});

describe("verifyAttachmentMagicBytes", () => {
  it("accepts valid signatures and rejects mismatched payloads", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const pdf = new TextEncoder().encode("%PDF-1.7\n");
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]);
    const mp4 = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
    ]);
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01]);
    const wav = new TextEncoder().encode("RIFF\x24\x00\x00\x00WAVEfmt ");

    expect(verifyAttachmentMagicBytes(png, "image/png")).toBe(true);
    expect(verifyAttachmentMagicBytes(png, "application/pdf")).toBe(false);
    expect(verifyAttachmentMagicBytes(pdf, "application/pdf")).toBe(true);
    expect(verifyAttachmentMagicBytes(jpeg, "image/jpeg")).toBe(true);
    expect(verifyAttachmentMagicBytes(mp4, "video/mp4")).toBe(true);
    expect(verifyAttachmentMagicBytes(webm, "video/webm")).toBe(true);
    expect(verifyAttachmentMagicBytes(wav, "audio/wav")).toBe(true);
    expect(verifyAttachmentMagicBytes(new Uint8Array([0x01, 0x02]), "image/png")).toBe(false);
  });
});

describe("openAiAudioFormatForMimeType", () => {
  it("maps standard audio MIME types", () => {
    expect(openAiAudioFormatForMimeType("audio/mpeg")).toBe("mp3");
    expect(openAiAudioFormatForMimeType("audio/x-wav")).toBe("wav");
    expect(openAiAudioFormatForMimeType("audio/flac")).toBe("flac");
  });
});
