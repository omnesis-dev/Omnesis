// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ATTACHMENT_PART_CHARS, type OcrFn, type AudioTranscribeFn } from "@omnesis/core";
import { redactSecrets } from "@omnesis/provider-web/redact-secrets";
import { evidenceText } from "../share-links/evidence.js";
import { describeSharedLink } from "../share-links/identity.js";
import type { Result, StoredItem } from "./storage.js";
import type { enrichShareLink } from "../share-links/index.js";

export interface ExtractionDeps {
  cacheDir: string;
  ocr?: OcrFn;
  transcribe?: (
    data: Uint8Array,
    mime: string,
    signal: AbortSignal,
  ) => ReturnType<AudioTranscribeFn>;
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
  signal: AbortSignal,
  transcribe = false,
): Promise<Result> {
  signal.throwIfAborted();
  if (["text/vcard", "text/x-vcard"].includes(mimeType)) return card(data);
  const speech = mimeType.startsWith("audio/");
  if (speech && (!transcribe || !deps.transcribe)) return { status: "unavailable", text: "" };
  const { createAttachmentExtractor } = await import("@omnesis/attachments");
  signal.throwIfAborted();
  const { ocr, transcribe: speechToText } = deps;
  const extract = createAttachmentExtractor({
    // A native PDF pass can finish after the owner deletes the note.
    ocr: ocr
      ? (...args) => {
          signal.throwIfAborted();
          return ocr(...args);
        }
      : undefined,
    pageReferences: true,
    scheduleOnly: true,
    transcribe:
      transcribe && speechToText
        ? (bytes, mime) => {
            signal.throwIfAborted();
            return speechToText(bytes, mime, signal);
          }
        : undefined,
  });
  const result = await extract(data, mimeType, {
    maxTextLength: ATTACHMENT_PART_CHARS,
    reportUnconfigured: true,
  });
  if (!result || result.noExtractor) return { status: "unavailable", text: "" };
  const status = result.noText
    ? "no-text"
    : result.truncated || result.extra?.ocrIncomplete
      ? "partial"
      : "ready";
  // Exported calendar descriptions commonly contain dial-in credentials.
  // Restrict invitations and Wallet passes to the visible scheduling fields.
  const calendar = mimeType === "text/calendar";
  const pass = ["application/vnd.apple.pkpasses", "application/vnd.apple.pkpass"].includes(
    mimeType,
  );
  if (calendar || pass) {
    const text = result.text
      .split("\n")
      .filter(
        (line) =>
          !/(?:https?:|www\.|tel:|passcode|password|meeting id|booking (?:code|reference))/i.test(
            line,
          ),
      )
      .join("\n");
    return { status: text ? status : "no-text", text: redactSecrets(text) };
  }
  return { status, text: redactSecrets(result.text), pages: result.pages, extra: result.extra };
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
    return extractFile(deps, bytes, row.mimeType, signal, item.transcribe);
  }
  const offset = item.offsetSeconds;
  const marker =
    offset === undefined
      ? ""
      : "Time marker " + Math.floor(offset / 60) + ":" + String(offset % 60).padStart(2, "0");
  const supplied = [item.title, item.url, marker, describeSharedLink(item.url, offset)]
    .filter(Boolean)
    .join("\n");
  if (item.enrich === "off") return { status: "ready", text: supplied, title: item.title };
  const enrich = deps.enrich ?? (await import("../share-links/index.js")).enrichShareLink;
  signal.throwIfAborted();
  const response = await enrich(item.url, {
    mode: item.enrich,
    signal,
    cacheDir: deps.cacheDir,
    ocr: deps.ocr,
  });
  signal.throwIfAborted();
  if (response.status !== "ok")
    return {
      status: response.status === "blocked" ? "blocked" : "unavailable",
      text: supplied,
      title: item.title,
    };
  const file = response.file
    ? await extractFile(deps, response.file.bytes, response.file.mimeType, signal)
    : undefined;
  const title = response.title || item.title;
  const suppliedHeading = item.title?.trim().toLowerCase();
  const newHeading = suppliedHeading === title?.trim().toLowerCase() ? undefined : title;
  const evidence = evidenceText(response.text, title);
  return {
    status: file?.status ?? "ready",
    text: [supplied, newHeading, evidence, file?.text].filter(Boolean).join("\n\n"),
    title,
    fetchedAt: new Date().toISOString(),
    pages: file?.pages,
    extra: file?.extra,
  };
}
