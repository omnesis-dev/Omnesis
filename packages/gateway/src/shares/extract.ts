// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ATTACHMENT_PART_CHARS, type OcrFn, type AudioTranscribeFn } from "@omnesis/core";
import { describeSharedLink } from "../share-links/identity.js";
import type { Result, StoredItem } from "./storage.js";
import type { enrichShareLink } from "../share-links/index.js";

export interface ExtractionDeps {
  cacheDir: string;
  ocr?: OcrFn;
  transcribe?: AudioTranscribeFn;
  enrich?: typeof enrichShareLink;
}
function card(bytes: Uint8Array): Result {
  // Do not index embedded photos, private notes or binary fields.
  const lines = new TextDecoder()
    .decode(bytes)
    .replace(/\r?\n[ \t]/g, "")
    .split(/\r?\n/);
  const text = lines
    .filter((line) => /^(?:FN|ORG|TITLE|EMAIL|TEL)(?:;[^:]*)?:/i.test(line))
    .map((line) => line.replace(/;[^:]*:/, ": "))
    .join("\n");
  return { status: text ? "ready" : "no-text", text };
}

async function extractFile(
  deps: ExtractionDeps,
  data: Uint8Array,
  mimeType: string,
  transcribe = false,
): Promise<Result> {
  if (["text/vcard", "text/x-vcard"].includes(mimeType)) return card(data);
  const speech = /^(audio|video)\//.test(mimeType);
  if (speech && (!transcribe || !deps.transcribe)) return { status: "unavailable", text: "" };
  const { createAttachmentExtractor } = await import("@omnesis/attachments");
  const extract = createAttachmentExtractor({
    ocr: deps.ocr,
    transcribe: transcribe ? deps.transcribe : undefined,
  });
  const result = await extract(data, mimeType.replace(/^video\//, "audio/"), {
    maxTextLength: ATTACHMENT_PART_CHARS,
    reportUnconfigured: true,
  });
  if (!result || result.noExtractor) return { status: "unavailable", text: "" };
  const status = result.noText
    ? "no-text"
    : result.truncated || result.extra?.ocrIncomplete
      ? "partial"
      : "ready";
  return { status, text: result.text, pages: result.pages, extra: result.extra };
}

export async function extractItem(
  deps: ExtractionDeps,
  row: StoredItem,
  load: () => Promise<Uint8Array>,
  signal: AbortSignal,
): Promise<Result> {
  const item = row.item;
  if (item.kind === "text") return { status: "ready", text: item.text };
  if (item.kind === "file") {
    const bytes = await load();
    if (item.videoOcr && row.mimeType.startsWith("video/")) {
      const { readFrames } = await import("./video.js");
      const frames = await readFrames(bytes, deps.ocr, signal);
      if (!item.transcribe) return frames;
      const speech = await extractFile(deps, bytes, row.mimeType, true);
      return {
        status: frames.status === "ready" && speech.status === "ready" ? "ready" : "partial",
        text: [speech.text, frames.text].filter(Boolean).join("\n\n"),
        extra: { ...frames.extra, ...speech.extra },
      };
    }
    return extractFile(deps, bytes, row.mimeType, item.transcribe);
  }
  const offset = item.offsetSeconds;
  const marker =
    offset === undefined
      ? ""
      : "Time marker " + Math.floor(offset / 60) + ":" + String(offset % 60).padStart(2, "0");
  const supplied = [item.title, item.url, marker, describeSharedLink(item.url)]
    .filter(Boolean)
    .join("\n");
  if (item.enrich === "off") return { status: "ready", text: supplied };
  const enrich = deps.enrich ?? (await import("../share-links/index.js")).enrichShareLink;
  const response = await enrich(item.url, { mode: item.enrich, signal, cacheDir: deps.cacheDir });
  signal.throwIfAborted();
  if (response.status !== "ok")
    return { status: response.status === "blocked" ? "blocked" : "unavailable", text: supplied };
  const file = response.file
    ? await extractFile(deps, response.file.bytes, response.file.mimeType)
    : undefined;
  return {
    status: file?.status ?? "ready",
    text: [supplied, response.title, response.text, file?.text].filter(Boolean).join("\n\n"),
    title: response.title,
    fetchedAt: new Date().toISOString(),
    pages: file?.pages,
    extra: file?.extra,
  };
}
