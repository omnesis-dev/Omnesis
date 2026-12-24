// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isUtf8 } from "node:buffer";
import { DEFAULT_ATTACHMENT_TYPES, STT_AUDIO_TYPES, resolveEffectiveMimeType } from "@omnesis/core";
import { BadRequestError } from "../http/errors.js";
import { sniffImageKind } from "../ocr/image-prep.js";

const video =
  /\.(?:mp4|m4v|mov|qt|mkv|webm|avi|mpg|mpeg|wmv|flv|3gpp?|3g2|mts|m2ts|ogv|vob|asf|divx|mxf|hevc|h26[45])$/i;
const raw =
  /\.(?:raw|dng|cr[23w]|nef|nrw|arw|srf|sr2|raf|rw2|rwl|orf|ori|pef|ptx|x3f|3fr|fff|mos|mrw|iiq|kdc|dcr|erf|mef|gpr|bay|r3d|cap|eip|mdc|rwz|dcs|drf|k25|srw)$/i;
const image = /\.(?:png|jpe?g|gif|webp|heic|heif|avif|bmp|tiff?|jpe|jfif|ico|svg)$/i;
const aliases = new Map([
  ["audio/x-wav", "audio/wav"],
  ["audio/wave", "audio/wav"],
  ["audio/mp3", "audio/mpeg"],
  ["audio/m4a", "audio/mp4"],
  ["audio/x-aac", "audio/aac"],
  ["audio/x-flac", "audio/flac"],
  ["application/ogg", "audio/ogg"],
  ["application/x-pdf", "application/pdf"],
  ["application/vcard", "text/vcard"],
  ["text/x-vcard", "text/vcard"],
  ["text/x-markdown", "text/markdown"],
  ["application/ics", "text/calendar"],
  ["application/csv", "text/csv"],
]);
const textFile =
  /\.(?:ts|tsx|jsx?|py|java|c|cc|cpp|h|rs|rb|go|kt|swift|yaml|yml|toml|sql|log|xml|sh|css|tex|srt|vtt|tsv)$/i;

export function isExcludedFileName(name: string): boolean {
  return (
    video.test(name.trim()) ||
    raw.test(name.trim()) ||
    /\.(?:zip|rar|7z|tar|gz|bz2|xz|exe|apk|dmg|iso|jar|msi|bin|msg)$/i.test(name.trim())
  );
}

function unsupported(): never {
  throw new BadRequestError("Unsupported or mismatched shared file");
}

// A DNG or camera RAW can start with the same TIFF signature as a scan.
// Check the first directory before allowing TIFF input to reach OCR.
export function isCameraRaw(bytes: Uint8Array): boolean {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const head = b.subarray(0, 32).toString("latin1");
  if (
    ["FUJIFILMCCD-RAW", "IIU\x00", "IIRO", "MMOR", "FOVb"].some((prefix) =>
      head.startsWith(prefix),
    ) ||
    (head.startsWith("II*\x00") && head.slice(8, 11) === "CR\x02") ||
    head.slice(4, 12) === "ftypcrx " ||
    head.slice(4, 12) === "HEAPCCDR"
  )
    return true;
  if (!(head.startsWith("II*\x00") || head.startsWith("MM\x00*")) || b.length < 8) return false;
  const little = b[0] === 73;
  const read16 = (at: number) => (little ? b.readUInt16LE(at) : b.readUInt16BE(at));
  const first = little ? b.readUInt32LE(4) : b.readUInt32BE(4);
  if (first + 2 > b.length) return true;
  const count = read16(first);
  if (first + 2 + count * 12 > b.length) return true;
  for (let i = 0; i < count; i++) {
    const offset = first + 2 + 12 * i;
    const tag = read16(offset);
    if (
      tag === 50706 ||
      tag === 50707 ||
      tag === 33421 ||
      tag === 33422 ||
      (tag === 262 && [32803, 34892].includes(read16(offset + 8)))
    )
      return true;
  }
  return false;
}

function audioMatches(b: Buffer, mime: string): boolean {
  const h = b.subarray(0, 16).toString("latin1");
  switch (mime) {
    case "audio/mp4":
    case "audio/x-m4a":
      return h.slice(4, 8) === "ftyp" && b.includes("soun") && !b.includes("vide");
    case "audio/ogg":
    case "audio/opus":
      return (
        h.startsWith("OggS") &&
        !b.includes("theora") &&
        (b.includes("OpusHead") || b.includes("vorbis") || b.includes("FLAC"))
      );
    case "audio/amr":
      return h.startsWith("#!AMR");
    case "audio/x-caf":
      return h.startsWith("caff");
    case "audio/wav":
      return h.startsWith("RIFF") && h.slice(8, 12) === "WAVE";
    case "audio/flac":
      return h.startsWith("fLaC");
    case "audio/aac":
    case "audio/mpeg":
      return h.startsWith("ID3") || (b[0] === 255 && ((b[1] ?? 0) & 224) === 224);
    default:
      return false;
  }
}

/** Enforce the same policy for direct requests, stale queues and generic file shares. */
export function classifyUpload(name: string, declared: string, bytes: Uint8Array): string {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const h = b.subarray(0, 16).toString("latin1");
  if (
    !b.length ||
    isExcludedFileName(name) ||
    declared.startsWith("video/") ||
    /raw|dng|x-(?:canon|nikon|sony|fuji|olympus|panasonic)/i.test(declared) ||
    isCameraRaw(b)
  )
    unsupported();
  const byName = resolveEffectiveMimeType(name, "");
  const kind = sniffImageKind(b);
  if (
    kind !== "unknown" &&
    kind !== "svg" &&
    (kind !== "bmp" || b[3] === 0 || b[4] === 0 || b[5] === 0)
  )
    return "image/" + kind;
  if (image.test(name) || declared.startsWith("image/")) unsupported();
  if (h.startsWith("%PDF-")) return "application/pdf";
  let mime = aliases.get(declared) ?? resolveEffectiveMimeType(name, declared);
  if (/\.vcf$/i.test(name) || /^BEGIN:VCARD/i.test(h)) mime = "text/vcard";
  else if (/\.ics$/i.test(name)) mime = "text/calendar";
  else if (/\.flac$/i.test(name)) mime = "audio/flac";
  else if (
    byName &&
    (declared === "text/plain" ||
      declared === "application/zip" ||
      declared === "application/octet-stream" ||
      !DEFAULT_ATTACHMENT_TYPES.includes(mime)) &&
    !declared.startsWith("audio/")
  )
    mime = byName;
  else if (textFile.test(name) || /^(?:text\/x-|application\/(?:javascript|xml|yaml))/.test(mime))
    mime = "text/plain";
  if (mime.startsWith("audio/")) {
    if ((!STT_AUDIO_TYPES.includes(mime) && mime !== "audio/flac") || !audioMatches(b, mime))
      unsupported();
    return mime;
  }
  if (!DEFAULT_ATTACHMENT_TYPES.includes(mime) && mime !== "text/vcard") unsupported();
  if (
    mime === "application/pdf" ||
    h.slice(4, 8) === "ftyp" ||
    h.startsWith("\x1aE\xdf\xa3") ||
    (h.startsWith("RIFF") && h.slice(8, 12) === "AVI ")
  )
    unsupported();
  if (/openxmlformats|opendocument|vnd\.apple\.pkpass/.test(mime)) {
    const marker = mime.includes("openxmlformats")
      ? "[Content_Types].xml"
      : mime.includes("opendocument")
        ? "content.xml"
        : mime.endsWith("pkpasses")
          ? ".pkpass"
          : "pass.json";
    if (!h.startsWith("PK\x03\x04") || !b.includes(marker)) unsupported();
  } else if (/msword|ms-excel|x-msexcel|ms-powerpoint/.test(mime)) {
    if (!h.startsWith("\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")) unsupported();
  } else {
    if (
      b.includes(0) ||
      !isUtf8(b) ||
      h.startsWith("PK\x03\x04") ||
      h.startsWith("MZ") ||
      h.startsWith("\x7fELF")
    )
      unsupported();
  }
  return mime;
}
