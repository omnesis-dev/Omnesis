// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * A thin, read-only client for the Beeper Client API: the local HTTP API that
 * Beeper Desktop and Beeper Server serve on the machine they run on, Desktop by
 * default on port 23373.
 *
 * The API can also send, edit and delete messages, react, archive chats and
 * log bridges in and out. This client cannot: {@link BeeperClient.get} is its
 * only way to the network, it issues `GET` and nothing else, and it refuses a
 * path outside {@link READ_PATHS} whatever the caller asks. That is the whole
 * guarantee. Beeper Desktop is asked for the `read` scope alone, but its
 * approval page lets the user allow sensitive actions as well (which grants
 * `read write`), and Beeper Server's only token always reads and writes, so
 * nothing here relies on the token being unable to write.
 */

import { readBoundedResponseBytes } from "@omnesis/source-sdk";
import { SyncError } from "@omnesis/types";
import {
  accountSchema,
  DEFAULT_TUNING,
  listEnvelopeSchema,
  parseChat,
  parseMessage,
  parseMessageHit,
  serverInfoSchema,
} from "./types.js";
import type { SyncRemediation } from "@omnesis/types";
import type {
  BeeperAccount,
  BeeperChat,
  BeeperMessage,
  BeeperMessageHit,
  BeeperServerInfo,
  ListPage,
} from "./types.js";

/** Where Beeper Desktop serves the API unless the user changed the port. */
export const DEFAULT_BASE_URL = "http://localhost:23373";

/**
 * The only paths the client will request, each with `GET`. Anything else,
 * including other read-only endpoints, is refused, so a new use of Beeper is
 * a deliberate change to this list.
 */
export const READ_PATHS: readonly RegExp[] = [
  /^\/v1\/info$/,
  /^\/v1\/accounts$/,
  /^\/v1\/chats$/,
  /^\/v1\/chats\/[^/]+$/,
  /^\/v1\/chats\/[^/]+\/messages$/,
  /^\/v1\/chats\/[^/]+\/messages\/[^/]+$/,
  /^\/v1\/messages\/search$/,
  /^\/v1\/assets\/serve$/,
];

/**
 * What asking for one file came to.
 *
 * - `gone`      — Beeper has no such file, or cannot make sense of its address.
 * - `refused`   — this sign-in may not read files.
 * - `slow-down` — Beeper is rate limiting.
 * - `timed-out` — the file did not arrive within the time allowed.
 * - `failed`    — anything else, worth another try.
 */
export type FileDownload =
  | { kind: "data"; data: Uint8Array }
  | { kind: "gone" }
  | { kind: "too-large" }
  | { kind: "refused" }
  | { kind: "slow-down"; retryAfterMs: number }
  | { kind: "timed-out" }
  | { kind: "failed"; error: string };

/** A token and the server it belongs to. */
export interface BeeperCredential {
  token: string;
  /** Where that server answers; the client's own address when left out. */
  baseUrl?: string;
}

/** Where the bearer token comes from: a stored grant, or one held in memory during sign-in. */
export interface TokenSource {
  /**
   * Read on every request. The address comes with the token because a new
   * sign-in can move an account from one Beeper to another, and a token must
   * never go to a server it was not issued by.
   */
  credential(): Promise<BeeperCredential>;
  /**
   * Called when Beeper answered 401 to this token. Beeper issues no refresh
   * token, so there is nothing to renew: the source records the refusal so the
   * account reads as needing a new sign-in without another request.
   */
  rejected(token: string): Promise<void>;
}

export interface BeeperClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
}

export const OPEN_BEEPER_REMEDIATION: SyncRemediation = {
  summary: "Open Beeper Desktop, or start Beeper Server",
  steps: [
    "Beeper answers only while Beeper Desktop or Beeper Server is running on the collector's machine. Start it and leave it running.",
    "In Beeper Desktop, check that the API is on under Settings, Integrations. For Beeper Server, `beeper targets status` says whether it is reachable.",
    "The next sync continues where this one stopped.",
  ],
  restartRequired: false,
};

export const REAUTH_REMEDIATION: SyncRemediation = {
  summary: "Sign in to Beeper again",
  steps: [
    "Run `omnesis sources reauth beeper:<account>` on the collector, or choose Reconnect on the Sources page.",
    "With Beeper Desktop, approve the request in the app. With Beeper Server, paste the token it uses now.",
  ],
  restartRequired: false,
};

/** The failure every caller sees when nothing answers at Beeper's address. */
export function beeperNotRunningError(baseUrl: string, cause?: unknown): SyncError {
  return new SyncError(
    "transient",
    `Beeper is not answering at ${baseUrl}. Check that Beeper Desktop or Beeper Server is running.`,
    { remediation: OPEN_BEEPER_REMEDIATION, cause },
  );
}

export class BeeperClient {
  readonly baseUrl: string;
  private readonly tokens: TokenSource | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;

  /** `tokens` may be omitted for a client that only reads `/v1/info`. */
  constructor(tokens: TokenSource | undefined, opts: BeeperClientOptions = {}) {
    this.tokens = tokens;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_TUNING.requestTimeoutMs;
  }

  /** Server metadata. Needs no token, so it also answers "is Beeper running". */
  async readInfo(signal?: AbortSignal): Promise<BeeperServerInfo> {
    const parsed = serverInfoSchema.safeParse(
      await this.get("/v1/info", {}, signal, { anonymous: true }),
    );
    if (!parsed.success) {
      throw new SyncError("transient", "Beeper sent server info this build cannot read.");
    }
    return parsed.data;
  }

  /** Every chat account connected in Beeper, with its network and connection state. */
  async listAccounts(
    signal?: AbortSignal,
  ): Promise<{ accounts: BeeperAccount[]; skipped: number }> {
    const body = await this.get("/v1/accounts", {}, signal);
    if (!Array.isArray(body)) {
      throw new SyncError("transient", "Beeper sent an account list this build cannot read.");
    }
    const accounts: BeeperAccount[] = [];
    let skipped = 0;
    for (const row of body) {
      const parsed = accountSchema.safeParse(row);
      if (parsed.success) accounts.push(parsed.data);
      else skipped++;
    }
    return { accounts, skipped };
  }

  /** One page of chats, newest activity first: every account's, or one account's. */
  async listChats(
    params: { limit: number; cursor?: string; accountId?: string },
    signal?: AbortSignal,
  ): Promise<ListPage<BeeperChat>> {
    const query: Record<string, string> = { limit: String(params.limit) };
    if (params.accountId) query.accountIDs = params.accountId;
    if (params.cursor) {
      query.cursor = params.cursor;
      query.direction = "before";
    }
    return this.page(await this.get("/v1/chats", query, signal), parseChat, "chat list");
  }

  /**
   * One chat with as many participants as `maxParticipants` allows; `null`
   * when Beeper no longer has the chat or sent one this build cannot read.
   */
  async getChat(
    chatId: string,
    maxParticipants: number,
    signal?: AbortSignal,
  ): Promise<BeeperChat | null> {
    const body = await this.get(
      `/v1/chats/${encodeURIComponent(chatId)}`,
      { maxParticipantCount: String(maxParticipants) },
      signal,
      { missingIsUndefined: true },
    );
    return body === undefined ? null : parseChat(body);
  }

  /** One page of a chat's messages: the newest, or the page older than `cursor`. */
  async listMessages(
    chatId: string,
    params: { cursor?: string },
    signal?: AbortSignal,
  ): Promise<ListPage<BeeperMessage>> {
    const query: Record<string, string> = {};
    if (params.cursor) {
      query.cursor = params.cursor;
      query.direction = "before";
    }
    const body = await this.get(`/v1/chats/${encodeURIComponent(chatId)}/messages`, query, signal, {
      missingIsUndefined: true,
    });
    if (body === undefined) return { items: [], skipped: 0, hasMore: false };
    return this.page(body, parseMessage, "message list");
  }

  /**
   * One message of a chat by its id; `null` when Beeper no longer has it or
   * sent one this build cannot read.
   */
  async getMessage(
    chatId: string,
    messageId: string,
    signal?: AbortSignal,
  ): Promise<BeeperMessage | null> {
    const body = await this.get(
      `/v1/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`,
      {},
      signal,
      { missingIsUndefined: true },
    );
    return body === undefined ? null : parseMessage(body);
  }

  /**
   * One page of an account's messages sent after `after` (epoch ms), newest
   * first, or the page older than `cursor`. Searched with no words, in every
   * chat of the account, muted and low-priority ones included, and thread
   * replies with them.
   */
  async searchMessages(
    params: { accountId: string; after: number; cursor?: string },
    signal?: AbortSignal,
  ): Promise<ListPage<BeeperMessageHit>> {
    const query: Record<string, string> = {
      accountIDs: params.accountId,
      dateAfter: new Date(params.after).toISOString(),
      limit: "20",
      includeMuted: "true",
      excludeLowPriority: "false",
    };
    if (params.cursor) {
      query.cursor = params.cursor;
      query.direction = "before";
    }
    return this.page(
      await this.get("/v1/messages/search", query, signal),
      parseMessageHit,
      "message search",
    );
  }

  /**
   * One file sent in a chat, at the address Beeper gave for it. Beeper fetches
   * it from the network first when it has no copy. A failure concerns this
   * file alone and is returned; only a refused token and a cancelled sync throw.
   */
  async downloadFile(
    fileUrl: string,
    limits: { maxBytes: number; timeoutMs: number },
    signal?: AbortSignal,
  ): Promise<FileDownload> {
    const deadline = AbortSignal.timeout(limits.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      const { res, credential } = await this.request(
        "/v1/assets/serve",
        { url: fileUrl },
        combined,
        { accept: "application/octet-stream", ...(signal ? { callerSignal: signal } : {}) },
      );
      if (res.ok) {
        const data = await readBoundedResponseBytes(res, limits.maxBytes);
        return data ? { kind: "data", data } : { kind: "too-large" };
      }
      if (res.status === 401) throw await this.failure(res, credential);
      await res.body?.cancel().catch(() => undefined);
      switch (res.status) {
        case 400:
        case 404:
        case 410:
        case 422:
          return { kind: "gone" };
        case 403:
          return { kind: "refused" };
        case 429:
          return { kind: "slow-down", retryAfterMs: retryAfterMs(res) };
        default:
          return { kind: "failed", error: `HTTP ${res.status}` };
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof SyncError && err.kind === "auth") throw err;
      return deadline.aborted
        ? { kind: "timed-out" }
        : { kind: "failed", error: "download failed" };
    }
  }

  private page<T>(body: unknown, parse: (row: unknown) => T | null, what: string): ListPage<T> {
    const envelope = listEnvelopeSchema.safeParse(body);
    if (!envelope.success) {
      throw new SyncError("transient", `Beeper sent a ${what} this build cannot read.`);
    }
    const items: T[] = [];
    let skipped = 0;
    for (const row of envelope.data.items) {
      const parsed = parse(row);
      if (parsed) items.push(parsed);
      else skipped++;
    }
    return {
      items,
      skipped,
      hasMore: envelope.data.hasMore === true,
      oldestCursor: envelope.data.oldestCursor ?? undefined,
    };
  }

  /** A `GET` answered with JSON. */
  private async get(
    path: string,
    query: Record<string, string>,
    signal: AbortSignal | undefined,
    opts: { anonymous?: boolean; missingIsUndefined?: boolean } = {},
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(this.requestTimeoutMs);
    const { res, credential } = await this.request(
      path,
      query,
      signal ? AbortSignal.any([signal, timeout]) : timeout,
      { ...opts, accept: "application/json", callerSignal: signal },
    );
    if (res.status === 404 && opts.missingIsUndefined) {
      // A chat removed between being listed and being read is not a failure.
      await res.body?.cancel().catch(() => undefined);
      return undefined;
    }
    if (!res.ok) throw await this.failure(res, credential);
    try {
      return (await res.json()) as unknown;
    } catch (err) {
      if (signal?.aborted) throw err;
      // The parser's message quotes the start of the body, so it is not repeated here.
      throw new SyncError("transient", "Beeper sent an answer that is not JSON.", { cause: err });
    }
  }

  /** What a failed answer means; a refused token is recorded first. */
  private async failure(
    res: Response,
    credential: BeeperCredential | undefined,
  ): Promise<SyncError> {
    if (res.status === 401 && credential) {
      await this.tokens?.rejected(credential.token).catch(() => undefined);
    }
    return httpFailure(res);
  }

  /** The one request the client can make: a `GET` of an allowed path. */
  private async request(
    path: string,
    query: Record<string, string>,
    signal: AbortSignal,
    opts: { accept: string; anonymous?: boolean; callerSignal?: AbortSignal },
  ): Promise<{ res: Response; credential: BeeperCredential | undefined }> {
    let credential: BeeperCredential | undefined;
    if (!opts.anonymous) {
      if (!this.tokens) throw new Error("This Beeper client holds no token");
      credential = await this.tokens.credential();
    }
    const baseUrl = credential?.baseUrl ?? this.baseUrl;
    const url = new URL(baseUrl + path);
    // Checked on the path the request will really go to: URL parsing resolves
    // a `.` or `..` segment, and a chat id comes from the server.
    if (path !== url.pathname || !READ_PATHS.some((allowed) => allowed.test(url.pathname))) {
      throw new Error("Refusing a request to Beeper outside the read endpoints");
    }
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);

    const headers: Record<string, string> = { Accept: opts.accept };
    if (credential) headers.Authorization = `Bearer ${credential.token}`;

    try {
      const res = await this.fetchImpl(url.toString(), {
        method: "GET",
        headers,
        // A redirect would carry the request to a path this client never chose.
        redirect: "error",
        signal,
      });
      return { res, credential };
    } catch (err) {
      if (opts.callerSignal?.aborted) throw err;
      throw beeperNotRunningError(baseUrl, err);
    }
  }
}

async function httpFailure(res: Response): Promise<SyncError> {
  const detail = errorDetail(await res.text().catch(() => ""));
  if (res.status === 401) {
    return new SyncError("auth", `Beeper refused Omnesis's token (HTTP 401)${detail}`, {
      scope: "connection",
      remediation: REAUTH_REMEDIATION,
    });
  }
  if (res.status === 403) {
    return new SyncError("permission", `Beeper refused the request (HTTP 403)${detail}`, {
      remediation: REAUTH_REMEDIATION,
    });
  }
  if (res.status === 429) {
    return new SyncError("rate-limit", "Beeper is rate limiting requests (HTTP 429).", {
      retryAfterMs: retryAfterMs(res),
      quota: { kind: "account" },
    });
  }
  if (res.status >= 500) {
    return new SyncError("transient", `Beeper server error (HTTP ${res.status})${detail}`);
  }
  return new SyncError("unknown", `Beeper request failed (HTTP ${res.status})${detail}`);
}

/**
 * Only the machine-readable `code` of an error body. Its `message` and
 * `details` can echo request values, and a chat id names a person.
 */
function errorDetail(body: string): string {
  try {
    const parsed = JSON.parse(body) as { code?: unknown };
    if (typeof parsed.code === "string" && /^[\w.-]{1,60}$/.test(parsed.code)) {
      return `: ${parsed.code}`;
    }
  } catch {
    // not JSON
  }
  return ".";
}

function retryAfterMs(res: Response): number {
  return parseRetryAfterMs(res.headers.get("retry-after")) ?? 60_000;
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}
