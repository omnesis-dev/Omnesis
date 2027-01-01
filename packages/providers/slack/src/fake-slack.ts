// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

/** Fictional Slack server behind the HTTP transport seam, including real URL/body parsing. */
import type { SourceAnalyticsAccess, TableWrite } from "@omnesis/source-sdk";
import type { Conversation, Credential, Message, SlackFile, SlackUser } from "./types.js";
export const IDENTITY = {
  team_id: "TEXAMPLE",
  user_id: "USELF00",
  team: "Example Workshop",
  url: "https://example-workshop.slack.com/",
};
export const CREDENTIAL: Credential = { token: "fictional-token", identity: IDENTITY };
export const CHANNEL: Conversation = { id: "CEXAMPLE", name: "workshop", is_member: true };
export class FakeSlack {
  conversations: Conversation[] = [CHANNEL];
  messages: Message[] = [];
  users: SlackUser[] = [
    {
      id: "USELF00",
      name: "self",
      profile: { display_name: "Alex Example", email: "alex@example.com" },
    },
    {
      id: "UOTHER0",
      name: "river",
      profile: { display_name: "River Example", email: "river@example.com" },
    },
  ];
  calls: Array<{
    method: string;
    params: URLSearchParams;
    redirect: RequestRedirect | undefined;
    url: string;
  }> = [];
  forbidden = new Set<string>();
  failing = new Set<string>();
  authError = false;
  restrictedUser = false;
  rateLimit = false;
  rateLimitWhen?: (method: string, params: URLSearchParams) => boolean;
  outage = false;
  malformed = false;
  markers: Record<string, unknown>[] = [];
  /** Every file ever shared, by id, and what the file host serves for it. */
  files = new Map<string, { file: SlackFile; data: Uint8Array }>();
  /** Downloads asked of the file host. */
  downloads: Array<{ url: string; headers: Record<string, string> }> = [];
  /** Answers of the file host instead of the file, consumed first-in first-out. */
  downloadAnswers: Response[] = [];
  /** The token has no leave to read files. */
  filesDenied = false;
  /** How many of the next file lookups end in a server error. */
  failLookups = 0;

  /** A file to put on a message, which the file host then serves `content` for. */
  share(name: string, content: string, extra: Partial<SlackFile> = {}): SlackFile {
    const id = `F${String(this.files.size + 1).padStart(7, "0")}`;
    const data = new TextEncoder().encode(content);
    const file: SlackFile = {
      name,
      permalink: `${IDENTITY.url}files/UOTHER0/${id}/${name}`,
      id,
      mimetype: "image/png",
      size: data.byteLength,
      url_private: `https://files.slack.com/files-pri/TEXAMPLE-${id}/${name}`,
      ...extra,
    };
    this.files.set(id, { file, data });
    return file;
  }
  private serveFile(url: string, init: RequestInit | undefined): Response {
    this.downloads.push({
      url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    });
    const scripted = this.downloadAnswers.shift();
    if (scripted) return scripted;
    if (this.filesDenied)
      return new Response("", { status: 302, headers: { Location: IDENTITY.url } });
    const found = [...this.files.values()].find(({ file }) => file.url_private === url);
    return found ? new Response(found.data.slice()) : new Response("", { status: 404 });
  }
  fetch: typeof fetch = (input, init) => Promise.resolve(this.respond(String(input), init));
  private respond(url: string, init: RequestInit | undefined): Response {
    if (url.startsWith("https://files.slack.com/")) return this.serveFile(url, init);
    const method = url.split("/").at(-1)!;
    const params = new URLSearchParams(String(init?.body));
    this.calls.push({ method, params, redirect: init?.redirect, url });
    if (this.rateLimitWhen?.(method, params)) {
      this.rateLimitWhen = undefined;
      return new Response("", { status: 429, headers: { "Retry-After": "3" } });
    }
    if (this.rateLimit) {
      this.rateLimit = false;
      return new Response("", { status: 429, headers: { "Retry-After": "3" } });
    }
    if (this.outage) return new Response("", { status: 503 });
    const data: Record<string, unknown> = { ok: true };
    const channel = params.get("channel") ?? "";
    if (this.forbidden.has(channel) && method.startsWith("conversations."))
      return Response.json({ ok: false, error: "not_in_channel" });
    if (this.failing.has(channel) && /^conversations\.(history|replies)$/.test(method))
      return Response.json({ ok: false, error: "internal_error" });
    const page = (rows: unknown[]): unknown[] => {
      const offset = Number(params.get("cursor") || 0);
      data.response_metadata = { next_cursor: offset + 2 < rows.length ? String(offset + 2) : "" };
      return rows.slice(offset, offset + 2);
    };
    if (method === "auth.test")
      Object.assign(data, this.authError ? { ok: false, error: "invalid_auth" } : IDENTITY);
    if (method === "users.list") data.members = page(this.users);
    if (method === "usergroups.list") {
      if (this.restrictedUser) return Response.json({ ok: false, error: "user_is_restricted" });
      data.usergroups = [{ id: "SEXAMPLE", users: ["USELF00"] }];
    }
    if (method === "users.conversations") data.channels = page(this.conversations);
    if (method === "conversations.info")
      data.channel = {
        ...this.conversations.find((c) => c.id === channel),
        last_read: "0000000000.000000",
      };
    if (method === "files.info") {
      if (this.failLookups-- > 0) return new Response("", { status: 503 });
      if (this.filesDenied) return Response.json({ ok: false, error: "missing_scope" });
      const found = this.files.get(params.get("file") ?? "");
      if (!found) return Response.json({ ok: false, error: "file_not_found" });
      data.file = found.file;
    }
    if (method === "client.counts") data.channels = this.markers;
    if (method === "conversations.history" || method === "conversations.replies") {
      const oldest = Number(params.get("oldest")),
        latest = Number(params.get("latest"));
      const rows = this.messages.filter(
        (m) =>
          Number(m.ts) >= oldest &&
          Number(m.ts) <= latest &&
          (method === "conversations.replies"
            ? (m.thread_ts ?? m.ts) === params.get("ts")
            : !m.thread_ts || m.thread_ts === m.ts),
      );
      if (method === "conversations.history") rows.sort((a, b) => Number(b.ts) - Number(a.ts));
      data.messages = this.malformed ? [{ text: "invalid" }] : page(rows);
    }
    return Response.json(data);
  }
}
type Row = Record<string, unknown>;
const instant = (value: unknown): number => Date.parse(String(value));
/**
 * The row test a WHERE clause of the source's own dialect spells: equality
 * and bounds on quoted values, time bounds on `posted_at`, and "a thread's
 * root, or posted from an instant on" and "the stored message contains".
 */
function where(sql: string): (row: Row) => boolean {
  const tests: Array<(row: Row) => boolean> = [];
  const rootOrSince = /\(ts=thread_ts OR posted_at>=TIMESTAMPTZ '([^']*)'\)/.exec(sql);
  if (rootOrSince) {
    const since = instant(rootOrSince[1]);
    tests.push((r) => r.ts === r.thread_ts || instant(r.posted_at) >= since);
  }
  const holds = /contains\(CAST\(raw AS VARCHAR\), '([^']*)'\)/.exec(sql);
  if (holds) tests.push((r) => String(r.raw).includes(holds[1]));
  const rest = rootOrSince ? sql.replace(rootOrSince[0], "") : sql;
  for (const m of rest.matchAll(/(\w+)(>=|<|=)(TIMESTAMPTZ )?'((?:[^']|'')*)'/g)) {
    const [, key, op, timed] = m;
    const value = m[4].replaceAll("''", "'");
    if (timed) {
      const bound = instant(value);
      tests.push((r) => (op === ">=" ? instant(r[key]) >= bound : instant(r[key]) < bound));
    } else if (op === "=") tests.push((r) => r[key] === value);
    else tests.push((r) => (op === ">=" ? String(r[key]) >= value : String(r[key]) < value));
  }
  return (row) => tests.every((test) => test(row));
}
export class MemoryAnalytics implements SourceAnalyticsAccess {
  tables = new Map<string, Record<string, unknown>[]>();
  query(sql: string, opts?: { limit?: number }) {
    const limit = opts?.limit ?? 10_000;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10_000)
      return Promise.reject(new Error("limit must be between 1 and 10000"));
    const table = sql.match(/FROM (\w+)/)?.[1] ?? "";
    const all = this.tables.get(table) ?? [];
    // The one subquery the source writes: the threads some matching row belongs to.
    const nested = /thread_ts IN \(SELECT thread_ts FROM \w+ WHERE ([^()]*)\)/.exec(sql);
    const threads = nested
      ? new Set(all.filter(where(nested[1])).map((r) => r.thread_ts))
      : undefined;
    const matches = where(nested ? sql.replace(nested[0], "") : sql);
    const rows = all.filter((r) => matches(r) && (!threads || threads.has(r.thread_ts)));
    // SQL promises no order without ORDER BY; reversing insertion order makes a missing one visible.
    if (/ORDER BY ts$/.test(sql)) rows.sort((a, b) => Number(a.ts) - Number(b.ts));
    else rows.reverse();
    if (sql.includes("floor(CAST(ts AS DOUBLE)/86400) AS written"))
      for (const [i, r] of rows.entries())
        rows[i] = { ...r, written: Math.floor(Number(r.ts) / 86_400) };
    return Promise.resolve({ columns: [], rows: structuredClone(rows.slice(0, limit)) });
  }
  commit(writes: TableWrite | readonly TableWrite[] | undefined): void {
    for (const w of writes ? (Array.isArray(writes) ? writes : [writes as TableWrite]) : []) {
      let rows = this.tables.get(w.tableName) ?? [];
      for (const k of w.deletedKeys ?? [])
        rows = rows.filter((r) => !Object.entries(k).every(([key, v]) => r[key] === v));
      for (const row of w.records ?? []) {
        const keys = w.tableName.endsWith("_messages")
          ? ["source_account_id", "conversation_id", "day", "ts"]
          : w.tableName.endsWith("_days")
            ? ["source_account_id", "conversation_id", "day"]
            : w.tableName.endsWith("_usergroups")
              ? ["source_account_id", "group_id"]
              : ["source_account_id", "conversation_id"];
        rows = rows.filter((r) => !keys.every((k) => r[k] === row[k]));
        rows.push(structuredClone(row));
      }
      this.tables.set(w.tableName, rows);
    }
  }
}
