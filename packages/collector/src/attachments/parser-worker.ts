// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { parentPort } from "node:worker_threads";
import { charsetOfContentType } from "@omnesis/core";
import type { ExtractionResult } from "./types.js";

export interface AttachmentParseRequest {
  id: number;
  data: Uint8Array;
  mimeType: string;
  maxTextLength?: number;
}

export type AttachmentParseReply =
  { id: number; ok: true; result: ExtractionResult | null } | { id: number; ok: false };

async function parse(request: AttachmentParseRequest): Promise<ExtractionResult | null> {
  const { data, mimeType, maxTextLength } = request;
  const opts = { maxTextLength };
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? mimeType;
  switch (base) {
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    case "application/vnd.openxmlformats-officedocument.presentationml.presentation": {
      const { extractOfficeText } = await import("./extract-office.js");
      return extractOfficeText(data, base, opts);
    }
    case "application/msword":
    case "application/vnd.ms-excel":
    case "application/x-msexcel":
    case "application/vnd.ms-powerpoint": {
      const { extractLegacyOfficeText } = await import("./extract-legacy-office.js");
      return extractLegacyOfficeText(data, base, opts);
    }
    case "application/vnd.oasis.opendocument.text":
    case "application/vnd.oasis.opendocument.spreadsheet":
    case "application/vnd.oasis.opendocument.presentation": {
      const { extractOpenDocumentText } = await import("./extract-opendocument.js");
      return extractOpenDocumentText(data, base, opts);
    }
    case "application/rtf":
    case "text/rtf": {
      const { extractRtfText } = await import("./extract-rtf.js");
      return extractRtfText(data, opts);
    }
    case "text/html":
    case "text/calendar": {
      const { extractTextContent } = await import("./extract-text.js");
      return extractTextContent(data, base, opts, charsetOfContentType(mimeType));
    }
    case "message/rfc822": {
      const { extractEmlText } = await import("./extract-eml.js");
      return extractEmlText(data, opts);
    }
    case "application/vnd.apple.pkpass":
    case "application/vnd.apple.pkpasses": {
      const { extractPkpassText } = await import("./extract-pkpass.js");
      return extractPkpassText(data, base, opts);
    }
    default:
      return null;
  }
}

parentPort?.on("message", (request: AttachmentParseRequest) => {
  void parse(request).then(
    (result) =>
      parentPort?.postMessage({ id: request.id, ok: true, result } satisfies AttachmentParseReply),
    () => parentPort?.postMessage({ id: request.id, ok: false } satisfies AttachmentParseReply),
  );
});
