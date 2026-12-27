// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { DEFAULT_ATTACHMENT_TYPES, STT_AUDIO_TYPES } from "@omnesis/core";
import { classifyUpload, isCameraRaw } from "./file-policy.js";
const bytes = (s: string) => Buffer.from(s, "latin1");
const generic = "application/octet-stream";
const signatures: Record<string, string> = {
  "application/pdf": "%PDF-1.7",
  "application/msword": "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",
  "application/vnd.ms-excel": "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",
  "application/x-msexcel": "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",
  "application/vnd.ms-powerpoint": "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",
  "application/vnd.apple.pkpass": "PK\x03\x04pass.json",
  "application/vnd.apple.pkpasses": "PK\x03\x04one.pkpass",
  "audio/ogg": "OggS-vorbis",
  "audio/opus": "OggS-OpusHead",
  "audio/aac": "\xff\xf1",
  "audio/mp4": "0000ftypisom-soun",
  "audio/x-m4a": "0000ftypM4A -soun",
  "audio/mpeg": "ID3",
  "audio/amr": "#!AMR",
  "audio/x-caf": "caff",
  "audio/wav": "RIFF0000WAVE",
  "audio/flac": "fLaC",
};
test.each([...DEFAULT_ATTACHMENT_TYPES, ...STT_AUDIO_TYPES, "audio/flac", "text/vcard"])(
  "routes %s to its shared parser",
  (mime) => {
    const data =
      signatures[mime] ??
      (mime.includes("openxmlformats")
        ? "PK\x03\x04[Content_Types].xml"
        : mime.includes("opendocument")
          ? "PK\x03\x04content.xml"
          : "Example");
    expect(classifyUpload("attachment", mime, bytes(data))).toBe(mime);
  },
);
test.each([
  ["\x89PNG\r\n\x1a\n0000", "png"],
  ["\xff\xd8\xff\xe0ABCDEFGH", "jpeg"],
  ["GIF89a123456", "gif"],
  ["BM\x20\x00\x00\x00000000", "bmp"],
  ["II*\x00\x08\x00\x00\x00\x00\x00\x00\x00", "tiff"],
  ["RIFF0000WEBP", "webp"],
  ["0000ftypheic", "heic"],
  ["0000ftypmif1", "heic"],
])("image signatures take precedence over dishonest declarations (%s)", (header, kind) => {
  expect(classifyUpload("contract.pdf", "application/pdf", bytes(header))).toBe("image/" + kind);
});
test.each([
  "raw",
  "DNG",
  "CR2",
  "cr3",
  "nef",
  "ARW",
  "rw2",
  "RAF",
  "pef",
  "orf",
  "srw",
  "3fr",
  "avi",
  "MOV",
  "mp4",
  "m4v",
  "ogv",
  "mkv",
  "wmv",
  "webm",
  "mpeg",
  "3gp",
  "mxf",
])("refuses .%s even on generic file interfaces", (ext) => {
  expect(() => classifyUpload("unknown." + ext, "text/plain", bytes("text"))).toThrow();
});
test.each([
  ["m.txt", "video/quicktime", "data"],
  ["m.m4a", "audio/mp4", "0000ftypisom-soun-vide"],
  ["m.ogg", "audio/ogg", "OggS-theora-vorbis"],
  ["m.jpg", "image/x-adobe-dng", "data"],
  ["m.txt", "text/plain", "0000ftypqt  "],
  ["m.txt", "text/plain", "RIFF0000AVI "],
  ["m", "text/plain", "\x1aE\xdf\xa3webm"],
  ["m.docx", generic, "PK\x03\x04script.js"],
  ["m.zip", "application/zip", "PK\x03\x04"],
  ["m.exe", generic, "MZ"],
  ["m.pdf", "application/pdf", "wrong"],
  ["m.png", "image/png", "not an image"],
  ["m.jpg", "image/jpeg", "FUJIFILMCCD-RAW"],
  ["m.txt", "text/plain", "0000ftypcrx "],
  ["m.bin", generic, "\x00\x01"],
  ["m.svg", "image/svg+xml", "<svg viewBox='0 0 1 1'/>"],
])("refuses misleading or unsupported %s (%s)", (name, type, data) => {
  expect(() => classifyUpload(name, type, bytes(data))).toThrow();
});
test("distinguishes renamed DNGs and CR2 files from scanned TIFFs", () => {
  for (const little of [true, false]) {
    const dng = Buffer.alloc(22);
    dng.write(little ? "II" : "MM");
    const view = new DataView(dng.buffer, dng.byteOffset);
    view.setUint16(2, 42, little);
    view.setUint32(4, 8, little);
    view.setUint16(8, 1, little);
    view.setUint16(10, 50706, little);
    expect(isCameraRaw(dng)).toBe(true);
    expect(() => classifyUpload("scan.tif", "image/tiff", dng)).toThrow();
  }
  expect(isCameraRaw(bytes("II*\x00\x10\x00\x00\x00CR\x02\x00"))).toBe(true);
});
test.each([
  ["a.vcf", "text/vcard"],
  ["a.ics", "text/calendar"],
  ["a.ts", "text/plain"],
  ["a.md", "text/markdown"],
  ["a.csv", "text/csv"],
  ["a.eml", "message/rfc822"],
])("recovers %s from a generic file type", (name, mime) => {
  expect(classifyUpload(name, generic, bytes("sample"))).toBe(mime);
});
