// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * An in-memory Beeper Client API, shaped after the OpenAPI document the real
 * app serves at `/v1/spec`: server info, the OAuth endpoints, the account
 * list, the chat list ordered by last activity, a chat, a chat's messages
 * in pages from the newest back, one message, the message search and the files
 * sent in chats. It is handed to the client as `fetch`, so no
 * port is opened and nothing reaches a real Beeper.
 *
 * Every person, chat and message here is invented.
 */

import { createHash, randomUUID } from "node:crypto";

export const BASE_URL = "http://localhost:23373";

export interface FakeUser {
  id: string;
  fullName?: string;
  username?: string;
  phoneNumber?: string;
  email?: string;
  isSelf?: boolean;
  isNetworkBot?: boolean;
}

export interface FakeAccount {
  accountID: string;
  network?: string;
  bridgeType: string;
  user: FakeUser;
  status?: string;
}

export interface FakeMessage {
  id: string;
  senderID: string;
  senderName?: string;
  timestamp: string;
  text?: string;
  type?: string;
  isSender?: boolean;
  isDeleted?: boolean;
  isHidden?: boolean;
  editedTimestamp?: string;
  /** The id of the message this one replies to. */
  linkedMessageID?: string;
  /**
   * A reply posted only in a thread. As in Beeper Desktop, it leaves its
   * chat's last activity where it was.
   */
  inThread?: boolean;
  attachments?: unknown[];
  reactions?: unknown[];
  /** Anything else a test wants on the wire, merged last. */
  raw?: Record<string, unknown>;
}

export interface FakeChat {
  id: string;
  accountID: string;
  network?: string;
  title?: string;
  type?: "single" | "group";
  participants: FakeUser[];
  messages: FakeMessage[];
  isArchived?: boolean;
  isMuted?: boolean;
  labels?: string[];
  /** Member chat ids, for a merged chat. */
  merge?: string[];
  /** Overrides the activity derived from the newest message. */
  lastActivity?: string;
}

/** The owner of the invented inbox, as each network knows them. */
export const OWNER: FakeUser = {
  id: "@nova:beeper.example",
  fullName: "Nova",
  username: "@nova",
  isSelf: true,
};
export const MAYA: FakeUser = {
  id: "@linkedin_maya:beeper.example",
  fullName: "Maya",
  username: "maya-r",
};
export const JAMIE: FakeUser = {
  id: "@instagram_jamie:beeper.example",
  fullName: "Jamie",
  phoneNumber: "+1 202 555 0142",
};
export const DAVID: FakeUser = {
  id: "@whatsapp_david:beeper.example",
  fullName: "David",
  email: "David@Example.org",
};

export const MATRIX_ACCOUNT: FakeAccount = {
  accountID: "matrix",
  network: "Beeper",
  bridgeType: "matrix",
  user: OWNER,
};
export const LINKEDIN_ACCOUNT: FakeAccount = {
  accountID: "linkedin",
  network: "LinkedIn",
  bridgeType: "linkedin",
  user: { id: "@linkedin_nova:beeper.example", fullName: "Nova", isSelf: true },
};
export const INSTAGRAM_ACCOUNT: FakeAccount = {
  accountID: "instagramgo",
  network: "Instagram",
  bridgeType: "instagramgo",
  user: { id: "@instagram_nova:beeper.example", fullName: "Nova", isSelf: true },
};

let messageSeq = 0;

/** A message from `sender` (or from the owner, for `"self"`). */
export function msg(
  sender: FakeUser | "self",
  timestamp: string,
  text: string,
  extra: Partial<FakeMessage> = {},
): FakeMessage {
  const self = sender === "self";
  return {
    id: `m-${++messageSeq}`,
    senderID: self ? OWNER.id : sender.id,
    senderName: self ? OWNER.fullName : sender.fullName,
    timestamp,
    text,
    type: "TEXT",
    isSender: self,
    ...extra,
  };
}

export interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  /** The fetch redirect mode the caller asked for. */
  redirect: string;
}

export class FakeBeeper {
  accounts: FakeAccount[] = [MATRIX_ACCOUNT, LINKEDIN_ACCOUNT, INSTAGRAM_ACCOUNT];
  readonly chats = new Map<string, FakeChat>();
  readonly requests: RecordedRequest[] = [];
  /** Messages returned per page; the real API fixes this and documents no number. */
  messagePageSize = 20;
  /**
   * Order of the messages inside one page. The spec says only "sorted by
   * timestamp"; a real Beeper Desktop was seen to send newest first.
   */
  messageOrder: "ascending" | "descending" = "descending";
  /**
   * When set, only the newest `messages` of a chat are at hand. A request for
   * older ones is answered `emptyAnswers` times with an empty page that says
   * there is more, as Beeper Server does while it loads them, then normally.
   */
  loading: { messages: number; emptyAnswers: number } | undefined;
  /** The files Beeper can serve, by the address an attachment carries. */
  readonly files = new Map<string, Uint8Array>();
  /** Statuses to answer the requests for a file with, by its address. */
  readonly fileStatus = new Map<string, number>();
  /** Files whose download never answers. */
  readonly hanging = new Set<string>();
  /** Where this Beeper answers; a request to any other origin finds nothing. */
  origin = BASE_URL;
  /** When set, every request fails the way a closed Beeper does. */
  down = false;
  /** Statuses to answer the next API requests with, in order, before answering normally. */
  failNext: Array<{ status: number; headers?: Record<string, string>; body?: unknown }> = [];
  private readonly tokens = new Set<string>();
  private readonly clients = new Map<string, string[]>();
  private readonly codes = new Map<
    string,
    { clientId: string; challenge: string; scope: string; redirectUri: string }
  >();
  /** The scope a new token is granted, whatever was asked for; undefined grants what was asked. */
  grantScope: string | undefined;
  /** Seconds a new token is valid for; undefined leaves `expires_in` off, as Beeper may. */
  expiresIn: number | undefined;

  readonly fetch: typeof fetch = async (input, init) => {
    const request = new Request(input as RequestInfo, init);
    const url = new URL(request.url);
    const query = Object.fromEntries(url.searchParams);
    this.requests.push({
      method: request.method,
      path: url.pathname,
      query,
      redirect: request.redirect,
    });
    if (this.down) {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
      });
    }
    if (url.origin !== this.origin)
      return json(404, { code: "not_found", message: "no such host" });
    if (this.hanging.has(query.url ?? "")) {
      const signal = init?.signal;
      await new Promise((_resolve, reject) => {
        if (signal?.aborted) reject(signal.reason as Error);
        signal?.addEventListener("abort", () => reject(signal.reason as Error));
      });
    }
    return this.route(request, url, query);
  };

  addChat(chat: FakeChat): FakeChat {
    this.chats.set(chat.id, chat);
    return chat;
  }

  /** A token that works, without the OAuth round trip. */
  issueToken(): string {
    const token = `fake-token-${randomUUID()}`;
    this.tokens.add(token);
    return token;
  }

  revoke(token: string): void {
    this.tokens.delete(token);
  }

  revokeAll(): void {
    this.tokens.clear();
  }

  /**
   * What the user's click on Beeper's approval page does: checks the request
   * against the registered client and returns the redirect the browser would
   * be sent to.
   */
  approve(authorizeUrl: string): string {
    const url = new URL(authorizeUrl);
    const clientId = url.searchParams.get("client_id") ?? "";
    const redirectUri = url.searchParams.get("redirect_uri") ?? "";
    const registered = this.clients.get(clientId);
    if (!registered?.includes(redirectUri)) throw new Error("unregistered redirect");
    if (url.searchParams.get("code_challenge_method") !== "S256") throw new Error("PKCE needed");
    const code = `code-${randomUUID()}`;
    this.codes.set(code, {
      clientId,
      redirectUri,
      challenge: url.searchParams.get("code_challenge") ?? "",
      scope: url.searchParams.get("scope") ?? "read write",
    });
    const redirect = new URL(redirectUri);
    redirect.searchParams.set("code", code);
    const state = url.searchParams.get("state");
    if (state) redirect.searchParams.set("state", state);
    return redirect.toString();
  }

  /** Requests that were not a `GET`, other than the OAuth sign-in's own. */
  writes(): RecordedRequest[] {
    return this.requests.filter((r) => r.method !== "GET" && !r.path.startsWith("/oauth/"));
  }

  private async route(
    request: Request,
    url: URL,
    query: Record<string, string>,
  ): Promise<Response> {
    const path = url.pathname;
    if (path === "/v1/info") {
      return json(200, {
        app: { name: "Beeper", version: "4.3.326", bundle_id: "com.beeper.example" },
        platform: { os: "darwin", arch: "arm64" },
        server: {
          status: "running",
          base_url: BASE_URL,
          port: 23373,
          hostname: "localhost",
          remote_access: false,
          mcp_enabled: true,
        },
        endpoints: {
          oauth: {
            authorization_endpoint: `${BASE_URL}/oauth/authorize`,
            token_endpoint: `${BASE_URL}/oauth/token`,
            introspection_endpoint: `${BASE_URL}/oauth/introspect`,
            userinfo_endpoint: `${BASE_URL}/oauth/userinfo`,
            revocation_endpoint: `${BASE_URL}/oauth/revoke`,
            registration_endpoint: `${BASE_URL}/oauth/register`,
          },
          spec: `${BASE_URL}/v1/spec`,
          mcp: `${BASE_URL}/v0/mcp`,
          ws_events: "ws://localhost:23373/v1/ws",
        },
      });
    }
    if (path === "/oauth/register" && request.method === "POST") {
      const body = (await request.json()) as { redirect_uris?: string[]; scope?: string };
      // Beeper registers loopback redirects only; any other is refused with a 400.
      const uris = body.redirect_uris ?? [];
      if (uris.some((uri) => !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(uri))) {
        return json(400, { error: "invalid_redirect_uri" });
      }
      const clientId = `client-${randomUUID()}`;
      this.clients.set(clientId, body.redirect_uris ?? []);
      return json(201, { client_id: clientId, scope: body.scope ?? "read write" });
    }
    if (path === "/oauth/token" && request.method === "POST") {
      const form = new URLSearchParams(await request.text());
      const grant = this.codes.get(form.get("code") ?? "");
      const verifier = form.get("code_verifier") ?? "";
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      if (
        form.get("grant_type") !== "authorization_code" ||
        !grant ||
        grant.challenge !== challenge ||
        grant.redirectUri !== form.get("redirect_uri")
      ) {
        return json(400, { error: "invalid_grant", error_description: "bad code" });
      }
      this.codes.delete(form.get("code") ?? "");
      return json(200, {
        access_token: this.issueToken(),
        token_type: "Bearer",
        scope: this.grantScope ?? grant.scope,
        ...(this.expiresIn !== undefined ? { expires_in: this.expiresIn } : {}),
      });
    }

    // Everything below is the authenticated API.
    const auth = request.headers.get("authorization") ?? "";
    if (!auth.startsWith("Bearer ") || !this.tokens.has(auth.slice(7))) {
      return json(401, { code: "unauthorized", message: "Access token is missing or invalid" });
    }
    const forced = this.failNext.shift();
    if (forced) {
      return json(
        forced.status,
        forced.body ?? { code: "forced", message: "forced" },
        forced.headers,
      );
    }
    if (request.method !== "GET") {
      return json(403, { code: "forbidden", message: "the token has no write scope" });
    }
    if (path === "/v1/accounts") {
      return json(
        200,
        this.accounts.map((a) => ({
          accountID: a.accountID,
          ...(a.network ? { network: a.network } : {}),
          bridge: { id: a.accountID, type: a.bridgeType, provider: "cloud" },
          user: a.user,
          status: a.status ?? "connected",
        })),
      );
    }
    if (path === "/v1/chats") return this.listChats(query);
    if (path === "/v1/assets/serve") {
      const status = this.fileStatus.get(query.url ?? "");
      if (status) return json(status, { code: "forced", message: "forced" });
      const bytes = this.files.get(query.url ?? "");
      if (!bytes) return json(404, { code: "not_found", message: "no such file" });
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { "Content-Type": "application/octet-stream" },
      });
    }
    if (path === "/v1/messages/search") return this.searchMessages(query);
    const one = /^\/v1\/chats\/([^/]+)\/messages\/([^/]+)$/.exec(path);
    if (one) return this.getMessage(decodeURIComponent(one[1]), decodeURIComponent(one[2]));
    const messages = /^\/v1\/chats\/([^/]+)\/messages$/.exec(path);
    if (messages) return this.listMessages(decodeURIComponent(messages[1]), query);
    const chat = /^\/v1\/chats\/([^/]+)$/.exec(path);
    if (chat) {
      const found = this.chats.get(decodeURIComponent(chat[1]));
      if (!found) return json(404, { code: "not_found", message: "no such chat" });
      const cap = Number(query.maxParticipantCount ?? 100);
      return json(200, this.chatJson(found, cap < 0 ? Infinity : cap));
    }
    return json(404, { code: "not_found", message: "no such route" });
  }

  private activity(chat: FakeChat): number {
    if (chat.lastActivity) return Date.parse(chat.lastActivity);
    const own = chat.messages.filter((m) => !m.inThread).map((m) => Date.parse(m.timestamp));
    const members = (chat.merge ?? []).map((id) => {
      const member = this.chats.get(id);
      return member ? this.activity(member) : -Infinity;
    });
    return Math.max(-Infinity, ...own, ...members);
  }

  private chatJson(chat: FakeChat, maxParticipants: number): Record<string, unknown> {
    const activity = this.activity(chat);
    return {
      id: chat.id,
      accountID: chat.accountID,
      network:
        chat.network ?? this.accounts.find((a) => a.accountID === chat.accountID)?.network ?? "",
      title: chat.title ?? chat.participants.find((p) => !p.isSelf)?.fullName ?? "Chat",
      type: chat.type ?? "single",
      participants: {
        items: chat.participants.slice(0, maxParticipants),
        hasMore: chat.participants.length > maxParticipants,
        total: chat.participants.length,
      },
      ...(Number.isFinite(activity) ? { lastActivity: new Date(activity).toISOString() } : {}),
      unreadCount: 0,
      isArchived: chat.isArchived ?? false,
      isMuted: chat.isMuted ?? false,
      isPinned: false,
      ...(chat.labels ? { labels: chat.labels.map((name) => ({ id: `l-${name}`, name })) } : {}),
      ...(chat.merge ? { merge: { chatIDs: chat.merge } } : {}),
    };
  }

  /** Newest activity first; the cursor is the number of rows already served. */
  private listChats(query: Record<string, string>): Response {
    const limit = Math.min(200, Math.max(1, Number(query.limit ?? 25)));
    const ordered = [...this.chats.values()]
      .filter((chat) => !query.accountIDs || chat.accountID === query.accountIDs)
      .sort((a, b) => this.activity(b) - this.activity(a));
    const offset = query.cursor ? Number(query.cursor.replace("chats:", "")) : 0;
    const slice = ordered.slice(offset, offset + limit);
    const end = offset + slice.length;
    return json(200, {
      // The list endpoint returns at most 20 participants per chat.
      items: slice.map((chat) => this.chatJson(chat, 20)),
      hasMore: end < ordered.length,
      oldestCursor: slice.length > 0 ? `chats:${end}` : null,
      newestCursor: slice.length > 0 ? `chats:${offset}` : null,
    });
  }

  private messageJson(
    chat: FakeChat,
    message: FakeMessage,
    sortKey: string,
  ): Record<string, unknown> & { timestamp: string } {
    const { raw, inThread: _thread, ...wire } = message;
    return { chatID: chat.id, accountID: chat.accountID, sortKey, ...wire, ...raw };
  }

  private getMessage(chatId: string, messageId: string): Response {
    const chat = this.chats.get(chatId);
    const message = chat?.messages.find((m) => m.id === messageId);
    if (!chat || !message) return json(404, { code: "NOT_FOUND", message: "Message not found" });
    return json(200, this.messageJson(chat, message, "000000000"));
  }

  /**
   * Messages after `dateAfter` in the chats of `accountIDs`, newest first, at
   * most 20 a page; deleted and hidden messages are left out, as Beeper does.
   * Only the parameters the source sends are honoured.
   */
  private searchMessages(query: Record<string, string>): Response {
    const after = query.dateAfter ? Date.parse(query.dateAfter) : -Infinity;
    const limit = Math.min(20, Math.max(1, Number(query.limit ?? 20)));
    const hits = [...this.chats.values()]
      .filter((chat) => !chat.merge && (!query.accountIDs || chat.accountID === query.accountIDs))
      .flatMap((chat) =>
        chat.messages
          .filter((m) => !m.isDeleted && !m.isHidden && Date.parse(m.timestamp) > after)
          .map((message) => ({ chat, message })),
      )
      .sort((a, b) => Date.parse(b.message.timestamp) - Date.parse(a.message.timestamp));
    const offset = query.cursor ? Number(query.cursor.replace("search:", "")) : 0;
    const slice = hits.slice(offset, offset + limit);
    const end = offset + slice.length;
    return json(200, {
      items: slice.map(({ chat, message }) => this.messageJson(chat, message, "000000000")),
      chats: {},
      hasMore: end < hits.length,
      oldestCursor: slice.length > 0 ? `search:${end}` : null,
      newestCursor: slice.length > 0 ? `search:${offset}` : null,
    });
  }

  /** The newest page first; `cursor` with `direction=before` continues toward older ones. */
  private listMessages(chatId: string, query: Record<string, string>): Response {
    const chat = this.chats.get(chatId);
    if (!chat) return json(404, { code: "not_found", message: "no such chat" });
    const ordered = [...chat.messages].sort(
      (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
    );
    const offset = query.cursor ? Number(query.cursor.replace("messages:", "")) : 0;
    let limit = offset + this.messagePageSize;
    if (this.loading) {
      if (offset < this.loading.messages) {
        limit = Math.min(limit, this.loading.messages);
      } else if (offset < ordered.length && this.loading.emptyAnswers > 0) {
        this.loading.emptyAnswers--;
        return json(200, { items: [], hasMore: true, oldestCursor: null, newestCursor: null });
      }
    }
    const slice = ordered.slice(offset, limit);
    const end = offset + slice.length;
    return json(200, {
      items: slice
        .map((message, i) =>
          this.messageJson(chat, message, String(1_000_000 - offset - i).padStart(9, "0")),
        )
        .sort((a, b) =>
          this.messageOrder === "ascending"
            ? Date.parse(a.timestamp) - Date.parse(b.timestamp)
            : Date.parse(b.timestamp) - Date.parse(a.timestamp),
        ),
      hasMore: end < ordered.length,
      oldestCursor: slice.length > 0 ? `messages:${end}` : null,
      newestCursor: slice.length > 0 ? `messages:${offset}` : null,
    });
  }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}
