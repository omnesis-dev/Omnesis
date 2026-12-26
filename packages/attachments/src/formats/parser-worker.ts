// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Worker } from "node:worker_threads";
import { charsetOfContentType } from "@omnesis/core";
import type { ExtractionResult } from "./types.js";

// A collector can disappear before this module finishes loading. Its original
// PID is supplied at spawn rather than read from a possibly reparented process.
if (!process.connected) process.exit(0);
const ownerPid = Number(process.env.OMNESIS_ATTACHMENT_PARSER_OWNER_PID);
if (!Number.isSafeInteger(ownerPid) || ownerPid <= 1) process.exit(1);

// A parser can block its own event loop, including its IPC disconnect handler.
// The independent guard still retires it after its owning collector disappears.
const ownerGuard = new Worker(
  `
  const { workerData } = require("node:worker_threads");
  setInterval(() => {
    try { process.kill(workerData, 0); }
    catch (error) {
      if (error.code === "ESRCH") process.kill(process.pid, "SIGKILL");
    }
  }, 1000);
`,
  { eval: true, execArgv: [], workerData: ownerPid },
);
ownerGuard.unref();
ownerGuard.on("error", () => process.exit(1));

export interface AttachmentParseRequest {
  id: number;
  data: Uint8Array;
  mimeType: string;
  maxTextLength?: number;
  scheduleOnly?: boolean;
}

export type AttachmentParseReply =
  { id: number; ok: true; result: ExtractionResult | null } | { id: number; ok: false };

async function parse(request: AttachmentParseRequest): Promise<ExtractionResult | null> {
  const { data, mimeType, maxTextLength } = request;
  const opts = { maxTextLength, scheduleOnly: request.scheduleOnly };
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

process.on("message", (request: AttachmentParseRequest) => {
  void parse(request).then(
    (result) => process.send?.({ id: request.id, ok: true, result } satisfies AttachmentParseReply),
    () => process.send?.({ id: request.id, ok: false } satisfies AttachmentParseReply),
  );
});

// A collector that exits must not leave its parser running without an owner.
process.once("disconnect", () => process.exit(0));
