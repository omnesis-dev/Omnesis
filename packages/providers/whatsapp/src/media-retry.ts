// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { WASocket, WAMessage } from "@whiskeysockets/baileys";
import type { Logger } from "pino";

/**
 * The re-upload retry context passed as `downloadMediaMessage`'s 4th argument.
 * Mirrors Baileys' `DownloadMediaMessageContext`.
 */
export interface MediaRetryContext {
  reuploadRequest: (message: WAMessage) => Promise<WAMessage>;
  logger: Logger;
}

/**
 * Build the media re-upload retry context for `downloadMediaMessage`.
 *
 * When WhatsApp's CDN returns 404/410 for a media payload — common for a voice
 * note the user sent from another device (their phone) or media whose location
 * the companion learned across a reconnect — Baileys, given this context,
 * re-requests the upload via `sock.updateMediaMessage` and retries the download.
 * Without it the download throws on 404/410 and the voice note is silently
 * dropped (no transcript, not even a placeholder).
 *
 * Returns `undefined` when the socket can't re-request uploads — a not-yet-
 * connected socket or a test stub without `updateMediaMessage` — so callers pass
 * the result straight through as the optional 4th arg and the download behaves
 * exactly as before.
 */
export function buildMediaRetryContext(
  sock: Partial<WASocket> | null | undefined,
  logger: Logger,
): MediaRetryContext | undefined {
  const reupload = sock?.updateMediaMessage;
  if (typeof reupload !== "function") return undefined;
  return {
    reuploadRequest: reupload.bind(sock) as MediaRetryContext["reuploadRequest"],
    logger,
  };
}

/**
 * HTTP-ish status codes that mean a media download will never succeed on retry:
 * `404`/`410` (the blob is gone from the CDN and the phone reported it gone via
 * a `NOT_FOUND` media-retry — whatsmeow calls this "media no longer available on
 * phone") and `412` (`DECRYPTION_ERROR` — the key can't decrypt the re-uploaded
 * blob, which won't change). Baileys derives these from
 * `getStatusCodeForMediaRetry` and surfaces them as the thrown error's status.
 */
const TERMINAL_MEDIA_STATUS = new Set([404, 410, 412]);

/**
 * The status WhatsApp's CDN answers for an address whose signature has expired.
 * The file itself may still be on the phone, which uploads it again when asked.
 * Baileys asks only after a 404 or 410.
 */
const EXPIRED_ADDRESS_STATUS = 403;

/** How long the phone has to answer. One that is on and connected does within seconds. */
const PHONE_ANSWER_TIMEOUT_MS = 20_000;

/** The phone was asked to upload a file again and did not answer in time. */
export class PhoneSilentError extends Error {
  constructor() {
    super("the phone did not answer");
  }
}

/**
 * Run `download`, and when the address of `message` has expired, ask the phone
 * to upload the file again and run it once more on the message it answers with.
 */
export async function downloadAskingPhone<T>(
  message: WAMessage,
  ctx: MediaRetryContext | undefined,
  download: (message: WAMessage) => Promise<T>,
): Promise<T> {
  try {
    return await download(message);
  } catch (error) {
    if (!ctx || mediaErrorStatus(error) !== EXPIRED_ADDRESS_STATUS) throw error;
    return await download(await answerOfPhone(ctx.reuploadRequest(message)));
  }
}

async function answerOfPhone<T>(answer: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const silence = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PhoneSilentError()), PHONE_ANSWER_TIMEOUT_MS);
  });
  try {
    return await Promise.race([answer, silence]);
  } finally {
    clearTimeout(timer);
  }
}

function mediaErrorStatus(err: unknown): number | undefined {
  if (err && typeof err === "object") {
    const e = err as { output?: { statusCode?: number }; statusCode?: number };
    return e.output?.statusCode ?? e.statusCode;
  }
  return undefined;
}

/**
 * Classify a failed media download as `terminal` (the media is gone /
 * undecryptable — stop retrying) or `transient` (CDN momentarily evicted, phone
 * offline so no device has re-uploaded yet, a reconnect, or a timeout — retry on
 * a backoff). Defaults to `transient`: a misclassified transient just retries a
 * few more times, whereas a misclassified terminal would hammer a dead blob.
 * `GENERAL_ERROR` (418) is treated as transient for the same reason.
 */
export function classifyMediaDownloadError(err: unknown): "transient" | "terminal" {
  const status = mediaErrorStatus(err);
  if (status !== undefined && TERMINAL_MEDIA_STATUS.has(status)) return "terminal";
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (
    msg.includes("not_found") ||
    msg.includes("no longer available") ||
    msg.includes("decryption_error")
  ) {
    return "terminal";
  }
  return "transient";
}
