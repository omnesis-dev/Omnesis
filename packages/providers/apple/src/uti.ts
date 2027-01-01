// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Uniform Type Identifier → MIME type, for the files Apple's apps store by UTI. */
const UTI_MIME_TYPES: Record<string, string> = {
  "com.apple.coreaudio-format": "audio/x-caf",
  "com.apple.m4a-audio": "audio/x-m4a",
  "public.mpeg-4-audio": "audio/mp4",
  "public.mp3": "audio/mpeg",
  "public.aac-audio": "audio/aac",
  "com.microsoft.waveform-audio": "audio/wav",
  "public.jpeg": "image/jpeg",
  "public.png": "image/png",
  "public.heic": "image/heic",
  "public.heif": "image/heif",
  "public.tiff": "image/tiff",
  "com.compuserve.gif": "image/gif",
  "org.webmproject.webp": "image/webp",
  "com.adobe.pdf": "application/pdf",
  "public.mpeg-4": "video/mp4",
  "com.apple.quicktime-movie": "video/quicktime",
};

/** The MIME type a UTI names; `""` for one not listed. */
export function mimeTypeForUti(uti: string | null | undefined): string {
  return uti && Object.hasOwn(UTI_MIME_TYPES, uti) ? UTI_MIME_TYPES[uti] : "";
}
