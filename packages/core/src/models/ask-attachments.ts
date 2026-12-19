// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Ask conversation attachment modalities, MIME allowlists, magic-byte
 * verification, and backend capability intersection.
 *
 * Interactive Ask only offers attachment types that both the configured
 * `agent` model AND its serving backend wire protocol natively accept.
 */

export const ASK_ATTACHMENT_MODALITIES = ["image", "pdf", "audio", "video"] as const;
export type AskAttachmentModality = (typeof ASK_ATTACHMENT_MODALITIES)[number];

export type ModelInputModality = "text" | AskAttachmentModality;

/**
 * Operator-declared input modalities for a served model on an OpenAI-compatible
 * backend whose `/v1/models` response does not advertise modality metadata.
 */
export interface ModelModalityOverride {
  input: ModelInputModality[];
}

export interface AskAttachmentCapabilities {
  readonly enabled: boolean;
  readonly modalities: readonly AskAttachmentModality[];
  readonly maxFiles: number;
  readonly maxBytesPerFile: number;
  readonly maxTotalBytes: number;
  readonly acceptMimeTypes: readonly string[];
}

export const ASK_ATTACHMENT_MAX_FILES = 5;
export const ASK_ATTACHMENT_MAX_BYTES_PER_FILE = 20 * 1024 * 1024;
export const ASK_ATTACHMENT_MAX_TOTAL_BYTES = 20 * 1024 * 1024;

export const ASK_ATTACHMENT_MIME_BY_MODALITY: Readonly<
  Record<AskAttachmentModality, readonly string[]>
> = {
  image: ["image/png", "image/jpeg", "image/webp", "image/gif"],
  pdf: ["application/pdf"],
  audio: [
    "audio/mpeg",
    "audio/mp3",
    "audio/wav",
    "audio/x-wav",
    "audio/ogg",
    "audio/webm",
    "audio/mp4",
    "audio/m4a",
    "audio/flac",
  ],
  video: ["video/mp4", "video/webm", "video/quicktime"],
};

const MIME_TO_MODALITY: ReadonlyMap<string, AskAttachmentModality> = (() => {
  const map = new Map<string, AskAttachmentModality>();
  for (const modality of ASK_ATTACHMENT_MODALITIES) {
    for (const mime of ASK_ATTACHMENT_MIME_BY_MODALITY[modality]) {
      map.set(mime, modality);
    }
  }
  return map;
})();

/** Normalize a Content-Type header value (strip parameters, lowercase). */
export function normalizeAttachmentMimeType(raw: string): string {
  const semi = raw.indexOf(";");
  return (semi >= 0 ? raw.slice(0, semi) : raw).trim().toLowerCase();
}

export function modalityForMimeType(rawMimeType: string): AskAttachmentModality | null {
  return MIME_TO_MODALITY.get(normalizeAttachmentMimeType(rawMimeType)) ?? null;
}

export function mimeTypesForModalities(modalities: readonly AskAttachmentModality[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const modality of modalities) {
    for (const mime of ASK_ATTACHMENT_MIME_BY_MODALITY[modality] ?? []) {
      if (!seen.has(mime)) {
        seen.add(mime);
        out.push(mime);
      }
    }
  }
  return out;
}

export type AskAttachmentBackendKind =
  "anthropic" | "http-chat" | "http-responses" | "codex" | "claude-code" | "replay";

/**
 * Input modalities each agent wire protocol adapter can serialize natively.
 *
 * The initial release enables images only across verified adapters so that
 * every supported protocol (including HTTP Chat ↔ Responses fallback) carries
 * attached bytes natively without silently downgrading them to text labels.
 */
export function backendSupportedAttachmentModalities(
  backendKind: string,
): readonly AskAttachmentModality[] {
  switch (backendKind) {
    case "anthropic":
    case "http-chat":
    case "http-responses":
    case "codex":
    case "claude-code":
    case "replay":
      return ["image"];
    default:
      return [];
  }
}

export const DISABLED_ASK_ATTACHMENT_CAPABILITIES: AskAttachmentCapabilities = Object.freeze({
  enabled: false,
  modalities: Object.freeze([]),
  maxFiles: ASK_ATTACHMENT_MAX_FILES,
  maxBytesPerFile: ASK_ATTACHMENT_MAX_BYTES_PER_FILE,
  maxTotalBytes: ASK_ATTACHMENT_MAX_TOTAL_BYTES,
  acceptMimeTypes: Object.freeze([]),
});

/**
 * Compute effective Ask attachment capabilities by intersecting the model's
 * input modalities with what the active backend wire adapter can serialize.
 */
export function resolveAskAttachmentCapabilities(
  modelInputModalities: readonly string[] | undefined,
  backendKind: string,
): AskAttachmentCapabilities {
  if (!modelInputModalities || modelInputModalities.length === 0) {
    return DISABLED_ASK_ATTACHMENT_CAPABILITIES;
  }
  const modelSet = new Set(modelInputModalities.map((m) => m.toLowerCase()));
  const backendSet = new Set<string>(backendSupportedAttachmentModalities(backendKind));
  const modalities = ASK_ATTACHMENT_MODALITIES.filter(
    (modality) => modelSet.has(modality) && backendSet.has(modality),
  );
  if (modalities.length === 0) {
    return DISABLED_ASK_ATTACHMENT_CAPABILITIES;
  }
  return {
    enabled: true,
    modalities,
    maxFiles: ASK_ATTACHMENT_MAX_FILES,
    maxBytesPerFile: ASK_ATTACHMENT_MAX_BYTES_PER_FILE,
    maxTotalBytes: ASK_ATTACHMENT_MAX_TOTAL_BYTES,
    acceptMimeTypes: mimeTypesForModalities(modalities),
  };
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[offset + i] !== prefix[i]) return false;
  }
  return true;
}

function hasAsciiAt(bytes: Uint8Array, text: string, offset: number): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Verify that the leading bytes of an uploaded attachment match its declared
 * MIME type. Rejects spoofed or corrupted files before storage and inference.
 */
export function verifyAttachmentMagicBytes(bytes: Uint8Array, rawMimeType: string): boolean {
  if (bytes.length < 4) return false;
  const mime = normalizeAttachmentMimeType(rawMimeType);
  switch (mime) {
    case "image/png":
      return startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return startsWithBytes(bytes, [0xff, 0xd8, 0xff]);
    case "image/gif":
      return hasAsciiAt(bytes, "GIF87a", 0) || hasAsciiAt(bytes, "GIF89a", 0);
    case "image/webp":
      return hasAsciiAt(bytes, "RIFF", 0) && hasAsciiAt(bytes, "WEBP", 8);
    case "application/pdf":
      return hasAsciiAt(bytes, "%PDF-", 0);
    case "audio/wav":
    case "audio/x-wav":
      return hasAsciiAt(bytes, "RIFF", 0) && hasAsciiAt(bytes, "WAVE", 8);
    case "audio/ogg":
      return hasAsciiAt(bytes, "OggS", 0);
    case "audio/flac":
      return hasAsciiAt(bytes, "fLaC", 0);
    case "audio/mpeg":
    case "audio/mp3":
      return hasAsciiAt(bytes, "ID3", 0) || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0);
    case "audio/mp4":
    case "audio/m4a":
    case "video/mp4":
    case "video/quicktime":
      return hasAsciiAt(bytes, "ftyp", 4);
    case "audio/webm":
    case "video/webm":
      return startsWithBytes(bytes, [0x1a, 0x45, 0xdf, 0xa3]);
    default:
      return false;
  }
}

/**
 * Map an allowed audio MIME type to the short format token expected by
 * OpenAI Chat Completions `input_audio.format`.
 */
export function openAiAudioFormatForMimeType(rawMimeType: string): string {
  const mime = normalizeAttachmentMimeType(rawMimeType);
  switch (mime) {
    case "audio/mpeg":
    case "audio/mp3":
      return "mp3";
    case "audio/wav":
    case "audio/x-wav":
      return "wav";
    case "audio/ogg":
      return "ogg";
    case "audio/flac":
      return "flac";
    case "audio/mp4":
    case "audio/m4a":
      return "m4a";
    case "audio/webm":
      return "webm";
    default:
      return "mp3";
  }
}
