// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Downloads a file from Notion's own storage, and from nowhere else. */

import { readBoundedResponseBytes } from "@omnesis/source-sdk";
import { readRetryAfterMs } from "./client.js";

/** S3 addresses name their region: `s3.us-west-2.amazonaws.com`. */
const S3_REGION_HOST = /^s3\.[a-z]{2}(?:-[a-z]+)+-\d\.amazonaws\.com$/;
/** Notion's own storage buckets. A bucket name has one owner across all of S3. */
const NOTION_BUCKETS = ["secure.notion-static.com", "prod-files-secure"];
/** Domains Notion lists as its own. */
const NOTION_FILE_DOMAINS = ["secure.notion-static.com", "notionusercontent.com"];

/** Whether an address is one of Notion's own file stores, over https. */
export function isNotionFileUrl(raw: string): boolean {
  const url = URL.parse(raw);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return false;
  const { hostname, pathname } = url;
  if (NOTION_FILE_DOMAINS.some((d) => hostname === d || hostname.endsWith(`.${d}`))) return true;
  return NOTION_BUCKETS.some(
    (bucket) =>
      (S3_REGION_HOST.test(hostname) && pathname.startsWith(`/${bucket}/`)) ||
      (hostname.startsWith(`${bucket}.`) && S3_REGION_HOST.test(hostname.slice(bucket.length + 1))),
  );
}

/** How a download ended. A failure concerns that file alone. */
export type NotionFileDownload =
  | { kind: "data"; data: Uint8Array; mimeType: string }
  /** `accept` turned down the type the file is served with. */
  | { kind: "excluded"; mimeType: string }
  | { kind: "too-large" }
  /** The address is not one of Notion's; nothing was asked of it. */
  | { kind: "refused" }
  | { kind: "slow-down"; retryAfterMs: number }
  | { kind: "timed-out" }
  | { kind: "failed"; error: string };

/**
 * Download a file from its signed address. The address is the whole
 * credential: the workspace's token is not sent. Throws only when `signal`
 * aborts.
 */
export async function downloadNotionFile(
  url: string,
  limits: {
    maxBytes: number;
    timeoutMs: number;
    /** Settles the type of a file from the one it is served with, and whether to read it. */
    accept: (servedType: string) => { mimeType: string; read: boolean };
  },
  signal?: AbortSignal,
): Promise<NotionFileDownload> {
  if (!isNotionFileUrl(url)) return { kind: "refused" };
  signal?.throwIfAborted();
  const deadline = AbortSignal.timeout(limits.timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    const discard = () => res.body?.cancel().catch(() => undefined);
    if (!res.ok) {
      await discard();
      if (res.status === 429 || res.status === 503) {
        return { kind: "slow-down", retryAfterMs: readRetryAfterMs(res.headers) ?? 0 };
      }
      return { kind: "failed", error: `HTTP ${res.status}` };
    }
    const { mimeType, read } = limits.accept(res.headers.get("content-type") ?? "");
    if (!read) {
      await discard();
      return { kind: "excluded", mimeType };
    }
    if (Number(res.headers.get("content-length") ?? 0) > limits.maxBytes) {
      await discard();
      return { kind: "too-large" };
    }
    const data = await readBoundedResponseBytes(res, limits.maxBytes);
    return data ? { kind: "data", data, mimeType } : { kind: "too-large" };
  } catch (err) {
    if (signal?.aborted) throw err;
    // The error's message can quote the signed address, so it is not passed on.
    return deadline.aborted ? { kind: "timed-out" } : { kind: "failed", error: "download failed" };
  }
}
